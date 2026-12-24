"""One worker thread per camera: sample frames, run detectors, report events and map sightings."""

import base64
import logging
import queue
import threading
import time

import cv2

from .appearance import HeightMeter, SightingKeeper
from .backend import BackendClient, Camera
from .camera_tracking import CameraTracker, TrackUpdate
from .capacity import Planner
from .config import Config
from .describer import Request
from .detectors import Detection, MotionDetector, PersonDetector
from .frames import DecoderChoice, FrameSource
from .fusion import Fusion
from .live_boxes import CameraView, LiveBoxes, track_boxes
from .geo import GroundProjector, LocalFrame
from .tracking import Observation

log = logging.getLogger(__name__)

SNAPSHOT_MAX_WIDTH = 1280
# While following people, a "person" event means someone new appeared; at most one per camera
# this often, so a group arriving one by one doesn't become a burst of events.
NEW_PERSON_MIN_GAP = 10.0
# How often the processor time spent decoding a camera is measured, for the capacity planner.
DECODE_MEASURE_SECONDS = 10.0


class Outbox(threading.Thread):
    """Sends sightings in the background, so a slow upload never holds up looking at the camera."""

    def __init__(self, backend: BackendClient, size: int = 200) -> None:
        super().__init__(name="sightings", daemon=True)
        self._backend = backend
        self._queue: queue.Queue = queue.Queue(maxsize=size)
        self.enabled = True  # the Administrator can switch appearance memory off
        self.describer = None  # an AI model describing clothes, if one is set up

    def put(self, sighting: dict) -> None:
        if not self.enabled:
            return
        try:
            self._queue.put_nowait(sighting)
        except queue.Full:
            log.warning("too many sightings waiting to be sent; dropping one")

    def run(self) -> None:
        while True:
            sighting = self._queue.get()
            crop = sighting.pop("crop", None)
            describe = sighting.pop("describe", None)
            legs_visible = sighting.pop("legs_visible", True)
            if crop:
                sighting["crop_jpeg_base64"] = base64.b64encode(crop).decode()
            try:
                self._backend.post_sighting(sighting)
            except Exception as exc:
                log.warning("couldn't save a sighting: %s", exc)
                continue
            if describe and crop and self.describer is not None:
                self.describer.submit(Request(sighting["camera_id"], sighting["track_id"], sighting["first_seen"],
                                              crop, alert=describe == "alert", legs_visible=legs_visible))


class CameraWorker(threading.Thread):
    def __init__(self, camera: Camera, config: Config, backend: BackendClient,
                 person_detector: PersonDetector | None, fusion: Fusion, planner: Planner,
                 live: LiveBoxes | None = None, decoders: DecoderChoice | None = None,
                 outbox: Outbox | None = None) -> None:
        super().__init__(name=f"camera-{camera.stream_path}", daemon=True)
        self.camera = camera
        self._config = config
        self._backend = backend
        self._person_detector = person_detector
        self._fusion = fusion
        self._planner = planner
        self._live = live
        self._decoders = decoders or DecoderChoice(None, False)
        self._motion = MotionDetector()
        self._tracker = CameraTracker()
        self._sightings = SightingKeeper(camera.id, outbox.put if outbox else (lambda _s: None))
        self._pending_ids: set[str] = set()  # people who appeared and haven't been reported yet
        self._stop_event = threading.Event()
        self._last_event_at: dict[str, float] = {}
        self._last_snapshot_at = 0.0
        self._projector: GroundProjector | None = None
        self._projector_frame: LocalFrame | None = None
        self._meter: tuple[object, tuple[int, int], HeightMeter | None] | None = None
        self._face_finder = None  # found on first use; False when there's no face model

    def stop(self) -> None:
        self._stop_event.set()

    def run(self) -> None:
        # The camera's smaller stream if it has one: far less to decode, as good for finding people.
        url = self._config.stream_url(self.camera.analysis_path or self.camera.stream_path)
        # Frames are passed on at most as often as the engine would ever check.
        max_fps = 1.0 / self._config.detection_interval
        vaapi_ok = True
        while not self._stop_event.is_set():
            source = self._decoders.source(url, max_fps, vaapi_ok)
            if not source.open():
                log.warning("cannot open stream for %s, retrying in 10s", self.camera.name)
                self._stop_event.wait(10)
                continue
            log.info("reading %s%s", self.camera.name, " (decoding on the Intel graphics)" if source.vaapi else "")
            try:
                self._process(source)
            except Exception:
                # Never let one camera's problem stop it for good: start reading it again.
                log.exception("analysing %s failed; starting again", self.camera.name)
                self._stop_event.wait(5)
            finally:
                source.close()
                self._planner.forget_decode(self.camera.id)
                self._sightings.flush()
                if self._live:
                    self._live.clear(self.camera.id)
            if source.vaapi and source.failed_early:
                log.warning("the graphics couldn't decode %s; decoding it on the processor", self.camera.name)
                vaapi_ok = False
            self._stop_event.wait(2)

    def _process(self, source: FrameSource) -> None:
        measured_cpu, measured_at = source.cpu_seconds(), time.monotonic()
        while not self._stop_event.is_set():
            frame = source.latest(timeout=10)
            if frame is None:
                log.warning("stream ended for %s", self.camera.name)
                return
            if frame.image is None or frame.image.size == 0:
                continue  # a damaged frame: wait for the next one
            started = time.perf_counter()
            self._analyse(frame.image, frame.at)
            self._planner.record(time.perf_counter() - started)

            now = time.monotonic()
            if now - measured_at >= DECODE_MEASURE_SECONDS:
                cpu = source.cpu_seconds()
                if cpu is not None and measured_cpu is not None:
                    self._planner.record_decode(self.camera.id, (cpu - measured_cpu) / (now - measured_at))
                measured_cpu, measured_at = cpu, now
            # The planner sets how often this computer can check each camera without falling
            # behind; the next check takes the newest frame then.
            self._stop_event.wait(max(0.0, frame.at + self._planner.interval - time.monotonic()))

    def _analyse(self, frame, now: float) -> None:
        for detection in self._motion.detect(frame):
            self._report(detection, now, frame)

        if self._person_detector is not None:
            noting = self._planner.is_on("appearance")
            if noting and hasattr(self._person_detector, "detect_with_items"):
                people, items = self._person_detector.detect_with_items(frame)
            else:
                people, items = self._person_detector.detect(frame), []
            aspect = frame.shape[1] / frame.shape[0]
            if self._planner.is_on("tracking"):
                update = self._tracker.update(people, now, self._planner.interval)
                if noting:
                    self._sightings.observe(self._tracker.tracks, frame, now, items, self._height_meter(frame),
                                            self._find_faces())
                    self._sightings.update(update.confirmed, update.ended, now)
                self._report_new_people(update, now, frame, people)
                self._submit_to_map(people)
                if self._live:
                    boxes = track_boxes(update.confirmed, now)
                    self._live.submit(CameraView(self.camera.id, len(boxes), True, aspect, boxes,
                                                 interval=self._planner.interval))
            else:
                # Too slow to follow people here: an event whenever someone is seen, at most
                # once per cooldown, and a count (no boxes) for the live view.
                self._tracker.reset()
                self._sightings.flush()
                if people:
                    self._report(max(people, key=lambda d: d.confidence), now, frame, boxes=people)
                if self._live:
                    self._live.submit(CameraView(self.camera.id, len(people), False, aspect))

        if now - self._last_snapshot_at >= self._config.snapshot_interval:
            self._last_snapshot_at = now
            self._upload_snapshot(frame)

    def _ground_projector(self) -> GroundProjector | None:
        """Projector for the current site origin; rebuilt when the origin changes."""
        frame = self._fusion.frame
        if frame is None or not self.camera.image_points or not self.camera.map_points:
            return None
        if frame != self._projector_frame:
            self._projector_frame = frame
            try:
                self._projector = GroundProjector(self.camera.image_points, self.camera.map_points, frame)
                log.info("%s calibrated, average error %.2f m", self.camera.name, self._projector.error_metres)
            except ValueError as exc:
                self._projector = None
                log.warning("%s: unusable calibration: %s", self.camera.name, exc)
        return self._projector

    def _find_faces(self):
        """This camera's own face finder (the detector isn't thread-safe), if the model is here."""
        if self._face_finder is None:
            from .faces import FACE_MODEL, FaceFinder
            path = self._config.models_dir / FACE_MODEL
            try:
                self._face_finder = FaceFinder(path).find if path.is_file() else False
            except Exception:  # an OpenCV without the face detector
                log.warning("faces can't be found on %s; clothing is placed from the box", self.camera.name)
                self._face_finder = False
        return self._face_finder or None

    def _height_meter(self, frame) -> HeightMeter | None:
        """Measures heights on this camera, if it is placed on the map; rebuilt when that changes."""
        projector = self._ground_projector()
        size = (frame.shape[1], frame.shape[0])
        if projector is None:
            return None
        if self._meter is None or self._meter[0] is not projector or self._meter[1] != size:
            try:
                meter = HeightMeter(projector.homography, size)
                log.info("%s: heights measurable (camera about %.1f m up)", self.camera.name, meter.position[2])
            except ValueError as exc:
                meter = None
                log.info("%s: heights can't be measured: %s", self.camera.name, exc)
            self._meter = (projector, size, meter)
        return self._meter[2]

    def _submit_to_map(self, people: list[Detection]) -> None:
        projector = self._ground_projector()
        if projector is None:
            return
        observations = []
        for person in people:
            x1, _, x2, y2 = person.bbox
            # Where the person stands: the middle of the bottom edge of their box.
            point = projector.project((x1 + x2) / 2, y2)
            if point is not None:
                observations.append(Observation(x=point[0], y=point[1], camera_id=self.camera.id,
                                                confidence=person.confidence))
        self._fusion.submit(self.camera.id, observations)

    def _report_new_people(self, update: TrackUpdate, now: float, frame, people: list[Detection]) -> None:
        """One event when someone new appears, saying how many people are in view."""
        self._pending_ids |= {t.id for t in update.new}
        # Only people still in view count: someone who appeared and left, or a brief false
        # detection, is not worth an event on its own.
        self._pending_ids &= {t.id for t in update.confirmed}
        if not self._pending_ids or now - self._last_event_at.get("person", -1e9) < NEW_PERSON_MIN_GAP:
            return
        self._pending_ids = set()
        self._last_event_at["person"] = now
        count = len(update.confirmed)
        jpeg = encode_snapshot(frame, people)
        metadata = {"people": count, "track_ids": [t.id for t in update.confirmed]}
        # What they look like so far, for the alert's message ("dark blue top, backpack").
        appearance = self._sightings.describe(metadata["track_ids"])
        if appearance:
            metadata["appearance"] = appearance
        try:
            self._backend.post_event(self.camera.id, "person", "Person" if count == 1 else f"{count} people",
                                     max(t.confidence for t in update.confirmed), metadata, snapshot_jpeg=jpeg)
            log.info("%s: %d %s in view", self.camera.name, count, "person" if count == 1 else "people")
        except Exception:
            log.exception("failed to report event for %s", self.camera.name)

    def _upload_snapshot(self, frame) -> None:
        jpeg = encode_snapshot(frame)
        if jpeg is None:
            return
        try:
            self._backend.post_snapshot(self.camera.id, jpeg)
        except Exception as exc:
            log.warning("snapshot upload failed for %s: %s", self.camera.name, exc)

    def _report(self, detection: Detection, now: float, frame=None,
                boxes: list[Detection] | None = None) -> None:
        last = self._last_event_at.get(detection.type, 0.0)
        if now - last < self._config.event_cooldown:
            return
        self._last_event_at[detection.type] = now
        jpeg = encode_snapshot(frame, boxes) if frame is not None else None
        try:
            self._backend.post_event(self.camera.id, detection.type, detection.label,
                                     detection.confidence, detection.metadata, snapshot_jpeg=jpeg)
            log.info("%s: %s (%.2f)", self.camera.name, detection.label, detection.confidence)
        except Exception:
            log.exception("failed to report event for %s", self.camera.name)


# Amber (BGR) to match the portal's highlight colour.
BOX_COLOUR = (36, 165, 245)


def encode_snapshot(frame, boxes: list[Detection] | None = None) -> bytes | None:
    """A JPEG of the frame, at most SNAPSHOT_MAX_WIDTH wide, with detection boxes drawn on it."""
    height, width = frame.shape[:2]
    if width > SNAPSHOT_MAX_WIDTH:
        frame = cv2.resize(frame, (SNAPSHOT_MAX_WIDTH, int(height * SNAPSHOT_MAX_WIDTH / width)))
        height, width = frame.shape[:2]
    if boxes:
        frame = frame.copy()
        thickness = max(2, width // 400)
        for box in boxes:
            if box.bbox is None:
                continue
            x1, y1, x2, y2 = box.bbox
            cv2.rectangle(frame, (int(x1 * width), int(y1 * height)), (int(x2 * width), int(y2 * height)),
                          BOX_COLOUR, thickness)
    ok, jpeg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return jpeg.tobytes() if ok else None
