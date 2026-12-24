import logging
import signal
import threading
from dataclasses import replace

from .backend import BackendClient
from .capacity import Planner, benchmark, parallel_runs, probe_hardware
from .frames import DecoderChoice, ffmpeg_path, vaapi_works
from .config import Config
from .detectors import load_person_detector
from .describer import Describer, Settings as DescriberSettings
from .faces import FaceFinder, FaceJobs, face_model_path
from .fusion import Fusion
from .geo import LocalFrame
from .live_boxes import LiveBoxes
from .worker import CameraWorker, Outbox

log = logging.getLogger("sentinel_ai")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # a line per request every few seconds is noise
    config = Config.from_env()
    backend = BackendClient(config)
    ffmpeg = ffmpeg_path()
    decoders = DecoderChoice(ffmpeg, vaapi_works(ffmpeg) if ffmpeg else False)
    hardware = probe_hardware(decoder=decoders.name)
    person_detector = load_person_detector(config.models_dir / config.person_model,
                                           config.person_confidence, config.onnx_threads, hardware.providers)
    # Report an accelerator only when detection actually runs on it.
    if hardware.accelerator and (person_detector is None or person_detector.provider == "CPUExecutionProvider"):
        hardware = replace(hardware, accelerator=None, providers=("CPUExecutionProvider",))
    parallel = parallel_runs(hardware, config.onnx_threads)
    seconds = benchmark(person_detector.detect) if person_detector is not None else None
    log.info("%d processor cores, %s GB memory, detection on %s, video decoded on the %s; one detection takes %s",
             hardware.cpus, hardware.memory_gb, hardware.accelerator or "the processor", hardware.decoder,
             f"{seconds * 1000:.0f} ms" if seconds else "nothing (no model)")
    face_model = face_model_path(config.models_dir) if person_detector is not None else None
    planner = Planner(parallel=parallel, preferred_interval=config.detection_interval,
                      model_loaded=person_detector is not None, benchmark_seconds=seconds,
                      cpus=hardware.cpus, accelerated=hardware.accelerator is not None,
                      face_model_loaded=face_model is not None)
    fusion = Fusion(backend)
    fusion.start()
    live = LiveBoxes(backend)
    live.start()
    outbox = Outbox(backend)
    outbox.start()
    # Clothing descriptions by a vision AI model, once one is set up (local first).
    describer = Describer(backend, find_faces=FaceFinder(face_model).find if face_model is not None else None)
    describer.start()
    outbox.describer = describer
    workers: dict[str, CameraWorker] = {}
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    if face_model is not None:
        FaceJobs(backend, person_detector.detect, face_model, stop).start()

    log.info("AI engine started")
    while not stop.is_set():
        try:
            cameras = {c.id: c for c in backend.get_cameras()}
            origin = backend.get_map_origin()
            settings = backend.get_settings()
        except Exception as exc:
            log.warning("cannot reach backend: %s", exc)
            stop.wait(10)
            continue

        fusion.set_frame(LocalFrame(*origin) if origin else None)
        outbox.enabled = planner.appearance_enabled = bool(settings.get("appearance", True))
        describer.configure(DescriberSettings.from_dict(settings.get("describer")))
        describer.refresh()

        # Restart workers whose camera or calibration changed; stop removed ones; start new ones.
        for camera_id, worker in list(workers.items()):
            if not worker.is_alive():
                log.warning("analysis of %s had stopped", worker.camera.name)
                del workers[camera_id]
            elif camera_id not in cameras or cameras[camera_id] != worker.camera:
                worker.stop()
                del workers[camera_id]
        for camera_id, camera in cameras.items():
            if camera_id not in workers:
                workers[camera_id] = CameraWorker(camera, config, backend, person_detector, fusion, planner, live,
                                                  decoders, outbox)
                workers[camera_id].start()

        map_ready = origin is not None and any(c.image_points and c.map_points for c in cameras.values())
        plan, changed = planner.update(len(cameras), map_ready)
        if changed:
            log.info("checking each camera every %.1f s; %s", plan.interval,
                     ", ".join(f"{f.key} {f.status}" for f in plan.features))
        try:
            backend.post_status({
                "hardware": hardware.as_dict(),
                "model": config.person_model if person_detector is not None else None,
                "seconds_per_check": round(plan.seconds_per_check, 4) if plan.seconds_per_check else None,
                "decode_cores": round(planner.decode_cores, 2),
                "cameras": plan.cameras,
                "interval": plan.interval,
                "features": [f.as_dict() for f in plan.features] + [describer.feature()],
                "describer": {"local": describer.local_state, "seconds": describer.local_seconds,
                              "waiting": describer.waiting, "local_done": describer.counts["local"],
                              "external_done": describer.counts["external"], "failed": describer.counts["failed"],
                              "dropped": describer.counts["dropped"]},
            })
        except Exception as exc:
            log.warning("cannot report status: %s", exc)

        stop.wait(config.camera_refresh_interval)

    for worker in workers.values():
        worker.stop()
    fusion.stop()
    live.stop()
    describer.stop()
    log.info("AI engine stopped")


if __name__ == "__main__":
    main()
