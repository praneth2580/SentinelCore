"""What this computer can do, and how often each camera can be checked without falling behind.

The engine runs on anything from a Raspberry Pi to a desktop with a graphics card. Instead of a
fixed frame rate it measures how long one analysis takes, picks the check rate the computer can
keep up with for the cameras it has, and turns features on, limited or off with a plain reason.
"""

import logging
import os
import threading
import time
from dataclasses import dataclass, field

import numpy as np

log = logging.getLogger(__name__)

# Execution providers worth using, best first, and how to describe them to a person.
ACCELERATORS = (
    ("TensorrtExecutionProvider", "NVIDIA graphics card"),
    ("CUDAExecutionProvider", "NVIDIA graphics card"),
    ("DmlExecutionProvider", "graphics card"),
    ("CoreMLExecutionProvider", "Apple Neural Engine"),
)
# OpenVINO is offered whenever its onnxruntime build is installed; it is only worth using when
# OpenVINO actually sees Intel graphics.
OPENVINO = "OpenVINOExecutionProvider"
OPENVINO_GPU_OPTIONS = {
    "device_type": "GPU",
    # Let the processor sleep while the graphics work, instead of waiting busily.
    "enable_opencl_throttling": "true",
    # Compiling the model for the graphics takes seconds; keep the result for the next start.
    "cache_dir": "/tmp/openvino-cache",
}

# Use at most this share of the measured capacity, so decoding video and the rest of the
# system keep some room.
HEADROOM = 0.7
# Never check a camera less often than this; slower than that a detection is mostly luck.
MAX_INTERVAL = 5.0
# Following people needs consecutive sightings close together: at 1 check a second someone
# walking moves about 1.4 m, inside the tracker's 2 m gate. Hysteresis stops flapping.
TRACKING_ON_RATE = 1.5     # checks per second per camera for "on"
TRACKING_MIN_RATE = 1.0    # below this, "off"
TRACKING_RESUME_RATE = 1.1 # once off, needs this much to come back
# Someone walking through a view is usually in it for several seconds; slower than a check
# every 3 seconds, a quick passer-by can be missed.
DETECTION_LIMITED_RATE = 1 / 3


Provider = str | tuple[str, dict]  # an onnxruntime provider, optionally with its options


def provider_name(provider: Provider) -> str:
    return provider if isinstance(provider, str) else provider[0]


@dataclass(frozen=True)
class Hardware:
    cpus: int
    memory_gb: float | None
    accelerator: str | None   # e.g. "NVIDIA graphics card", or None for the processor only
    providers: tuple[Provider, ...]  # onnxruntime providers to use, best first
    decoder: str = "processor"  # what decodes video: "processor" or "Intel graphics"

    def as_dict(self) -> dict:
        return {"cpus": self.cpus, "memory_gb": self.memory_gb, "accelerator": self.accelerator,
                "decoder": self.decoder}


def _cpu_count() -> int:
    try:
        return len(os.sched_getaffinity(0)) or 1
    except AttributeError:  # not Linux
        return os.cpu_count() or 1


def _memory_gb() -> float | None:
    try:
        pages, size = os.sysconf("SC_PHYS_PAGES"), os.sysconf("SC_PAGE_SIZE")
        return round(pages * size / 1024 ** 3, 1)
    except (ValueError, OSError, AttributeError):
        return None


def choose_providers(available: list[str] | tuple[str, ...],
                     openvino_devices: list[str] | tuple[str, ...] = ()) -> tuple[tuple[Provider, ...], str | None]:
    """The best accelerator onnxruntime offers here (with the processor as fallback) and its name."""
    for provider, name in ACCELERATORS:
        if provider in available:
            return (provider, "CPUExecutionProvider"), name
    if OPENVINO in available and any(d.startswith("GPU") for d in openvino_devices):
        return ((OPENVINO, dict(OPENVINO_GPU_OPTIONS)), "CPUExecutionProvider"), "Intel graphics"
    return ("CPUExecutionProvider",), None


def openvino_devices() -> list[str]:
    """Devices OpenVINO can use here (e.g. ["CPU", "GPU"]), or [] without its onnxruntime build."""
    try:
        from onnxruntime.capi import _pybind_state
        return list(_pybind_state.get_available_openvino_device_ids())
    except (ImportError, AttributeError, RuntimeError):
        return []


def probe_hardware(available_providers: list[str] | None = None, decoder: str = "processor") -> Hardware:
    if available_providers is None:
        try:
            import onnxruntime as ort
            available_providers = ort.get_available_providers()
        except ImportError:
            available_providers = []
    devices = openvino_devices() if OPENVINO in available_providers else []
    providers, accelerator = choose_providers(available_providers, devices)
    return Hardware(cpus=_cpu_count(), memory_gb=_memory_gb(), accelerator=accelerator, providers=providers,
                    decoder=decoder)


def parallel_runs(hardware: Hardware, onnx_threads: int) -> int:
    """How many analyses can usefully run at the same time."""
    if hardware.accelerator:
        return 1  # an accelerator works through requests one at a time, but quickly
    return max(1, hardware.cpus // max(1, onnx_threads))


def benchmark(detect, runs: int = 5, warmup: int = 2, size: tuple[int, int] = (720, 1280)) -> float:
    """Median seconds for one detection on a 720p frame of noise."""
    frame = np.random.default_rng(0).integers(0, 255, (*size, 3), dtype=np.uint8)
    for _ in range(warmup):
        detect(frame)
    times = []
    for _ in range(runs):
        start = time.perf_counter()
        detect(frame)
        times.append(time.perf_counter() - start)
    return float(np.median(times))


@dataclass(frozen=True)
class Feature:
    key: str
    status: str   # on | limited | off | setup
    reason: str

    def as_dict(self) -> dict:
        return {"key": self.key, "status": self.status, "reason": self.reason}


@dataclass(frozen=True)
class Plan:
    interval: float            # seconds between checks of one camera
    cameras: int
    seconds_per_check: float | None
    features: tuple[Feature, ...] = field(default=())

    @property
    def rate(self) -> float:
        return 1.0 / self.interval

    def feature(self, key: str) -> Feature | None:
        return next((f for f in self.features if f.key == key), None)

    def is_on(self, key: str) -> bool:
        feature = self.feature(key)
        return feature is not None and feature.status in ("on", "limited")


def _rate_text(rate: float) -> str:
    if rate >= 1:
        times = round(rate, 1)
        return f"{times:g} times a second" if times != 1 else "once a second"
    return f"every {round(1 / rate, 1):g} seconds"


# Frames one face image looks at (see faces.py), for the time estimate.
FACE_FRAMES = 160


def _duration_text(seconds: float) -> str:
    return f"{max(5, round(seconds / 5) * 5):.0f} seconds" if seconds < 90 else f"{round(seconds / 60):.0f} minutes"


def _cameras_text(cameras: int) -> str:
    return "1 camera" if cameras == 1 else f"{cameras} cameras"


def make_plan(*, cameras: int, seconds_per_check: float | None, parallel: float, preferred_interval: float,
              model_loaded: bool, map_ready: bool, previous: "Plan | None" = None,
              face_model_loaded: bool = False, appearance_enabled: bool = True) -> Plan:
    """Check rate and feature states for this many cameras at this speed. Pure: see test_capacity.py."""
    interval = preferred_interval
    if model_loaded and seconds_per_check and cameras > 0:
        total_rate = parallel / seconds_per_check * HEADROOM
        interval = max(preferred_interval, cameras / total_rate)
    interval = min(MAX_INTERVAL, round(interval, 1))
    # Small changes aren't worth acting on: keep the previous interval within 15%.
    if previous and abs(interval - previous.interval) <= previous.interval * 0.15:
        interval = previous.interval
    rate = 1.0 / interval
    many = _cameras_text(cameras)

    features = [Feature("motion", "on", "Movement is checked on every camera.")]

    if not model_loaded:
        features.append(Feature("person_detection", "off",
                                "No person-detection model is installed, so only movement is detected."))
        features.append(Feature("tracking", "off", "Needs person detection."))
    else:
        if rate < DETECTION_LIMITED_RATE:
            features.append(Feature("person_detection", "limited",
                                    f"Each camera is checked {_rate_text(rate)} with {many}, so someone passing "
                                    "quickly can be missed. Fewer cameras or a faster computer would help."))
        else:
            features.append(Feature("person_detection", "on", f"Each camera is checked {_rate_text(rate)}."))

        was_off = previous is not None and previous.feature("tracking") is not None \
            and previous.feature("tracking").status == "off"
        needed = TRACKING_RESUME_RATE if was_off else TRACKING_MIN_RATE
        if rate < needed:
            features.append(Feature("tracking", "off",
                                    f"Following people needs each camera checked at least once a second; this "
                                    f"computer manages {_rate_text(rate)} with {many}. Fewer cameras, a faster "
                                    "computer or a graphics card would turn it on."))
        elif rate < TRACKING_ON_RATE:
            features.append(Feature("tracking", "limited",
                                    f"Each camera is checked {_rate_text(rate)}, so someone running can be lost "
                                    "between checks."))
        else:
            features.append(Feature("tracking", "on", "People are followed as they move."))

    tracking = next(f for f in features if f.key == "tracking")
    if tracking.status == "off":
        features.append(Feature("live_map", "off", "Needs following people, which is off."))
    elif not map_ready:
        features.append(Feature("live_map", "setup",
                                "Set the site location and place at least one camera on the map."))
    else:
        features.append(Feature("live_map", tracking.status, "People seen by placed cameras appear on the map."))

    if not appearance_enabled:
        features.append(Feature("appearance", "off", "Switched off by the Administrator."))
    elif tracking.status == "off":
        features.append(Feature("appearance", "off", "Noting what people wore needs following people, which is off."))
    else:
        features.append(Feature("appearance", tracking.status,
                                "Clothing colours and carried bags are noted for each person; heights on cameras "
                                "placed on the map."))

    if not model_loaded:
        features.append(Feature("face_builder", "off", "Needs person detection."))
    elif not face_model_loaded:
        features.append(Feature("face_builder", "setup",
                                "The face model isn't installed: run scripts/download-models.sh face, then restart "
                                "the AI engine."))
    else:
        estimate = (seconds_per_check or 0.1) * FACE_FRAMES * 1.5 + 5
        features.append(Feature("face_builder", "on",
                                f"A face image takes about {_duration_text(estimate)} on this computer."))

    return Plan(interval=interval, cameras=cameras, seconds_per_check=seconds_per_check, features=tuple(features))


class Planner:
    """Keeps a running measure of how long checks take and the current plan. Thread-safe."""

    def __init__(self, *, parallel: int, preferred_interval: float, model_loaded: bool,
                 benchmark_seconds: float | None, cpus: int | None = None, accelerated: bool = False,
                 face_model_loaded: bool = False) -> None:
        self._lock = threading.Lock()
        self._parallel = parallel
        self._cpus = cpus
        self._accelerated = accelerated
        self._decode: dict[str, float] = {}  # processor cores each camera's decoding uses
        self._preferred = preferred_interval
        self._model_loaded = model_loaded
        self._face_model_loaded = face_model_loaded
        self.appearance_enabled = True
        self._seconds = benchmark_seconds
        self._plan = make_plan(cameras=0, seconds_per_check=benchmark_seconds, parallel=parallel,
                               preferred_interval=preferred_interval, model_loaded=model_loaded, map_ready=False)

    @property
    def plan(self) -> Plan:
        return self._plan

    @property
    def interval(self) -> float:
        return self._plan.interval

    def is_on(self, key: str) -> bool:
        return self._plan.is_on(key)

    def record(self, seconds: float) -> None:
        """How long one real check took (all its detectors). Slowly blended into the estimate."""
        with self._lock:
            self._seconds = seconds if self._seconds is None else self._seconds * 0.95 + seconds * 0.05

    def record_decode(self, camera_id: str, cores: float) -> None:
        """Processor cores one camera's video decoding used, measured over the last stretch."""
        with self._lock:
            self._decode[camera_id] = max(0.0, cores)

    def forget_decode(self, camera_id: str) -> None:
        with self._lock:
            self._decode.pop(camera_id, None)

    @property
    def decode_cores(self) -> float:
        with self._lock:
            return sum(self._decode.values())

    def effective_parallel(self) -> float:
        """Analyses that can run at once, after the processor time decoding video takes."""
        if self._accelerated or not self._cpus:
            return self._parallel
        cores_per_run = self._cpus / self._parallel
        free = max(cores_per_run / 2, self._cpus - self.decode_cores)
        return min(self._parallel, free / cores_per_run)

    def update(self, cameras: int, map_ready: bool) -> tuple[Plan, bool]:
        """Recomputes the plan; returns it and whether anything a person would notice changed."""
        with self._lock:
            seconds = self._seconds
        plan = make_plan(cameras=cameras, seconds_per_check=seconds, parallel=self.effective_parallel(),
                         preferred_interval=self._preferred, model_loaded=self._model_loaded,
                         map_ready=map_ready, previous=self._plan, face_model_loaded=self._face_model_loaded,
                         appearance_enabled=self.appearance_enabled)
        changed = (plan.interval != self._plan.interval
                   or [(f.key, f.status) for f in plan.features] != [(f.key, f.status) for f in self._plan.features])
        self._plan = plan
        return plan, changed
