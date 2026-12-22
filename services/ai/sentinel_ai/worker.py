"""One worker thread per camera: sample frames, run detectors, report events and map sightings."""

import logging
import threading
import time

import cv2

from .backend import BackendClient, Camera
from .config import Config
from .detectors import Detection, MotionDetector, PersonDetector
from .fusion import Fusion
from .geo import GroundProjector, LocalFrame
from .tracking import Observation

log = logging.getLogger(__name__)

SNAPSHOT_MAX_WIDTH = 1280


class CameraWorker(threading.Thread):
    def __init__(self, camera: Camera, config: Config, backend: BackendClient,
                 person_detector: PersonDetector | None, fusion: Fusion) -> None:
        super().__init__(name=f"camera-{camera.stream_path}", daemon=True)
        self.camera = camera
        self._config = config
        self._backend = backend
        self._person_detector = person_detector
        self._fusion = fusion
        self._motion = MotionDetector()
        self._stop_event = threading.Event()
        self._last_event_at: dict[str, float] = {}
        self._last_snapshot_at = 0.0
        self._projector: GroundProjector | None = None
        self._projector_frame: LocalFrame | None = None

    def stop(self) -> None:
        self._stop_event.set()

    def run(self) -> None:
        url = self._config.stream_url(self.camera.stream_path)
        while not self._stop_event.is_set():
            capture = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
            if not capture.isOpened():
                log.warning("cannot open stream for %s, retrying in 10s", self.camera.name)
                self._stop_event.wait(10)
                continue
            log.info("reading %s", self.camera.name)
            try:
                self._process(capture)
            finally:
                capture.release()

    def _process(self, capture: cv2.VideoCapture) -> None:
        next_sample = 0.0
        while not self._stop_event.is_set():
            # Keep grabbing so the decoder buffer doesn't fall behind; decode only on sample ticks.
            if not capture.grab():
                log.warning("stream ended for %s", self.camera.name)
                return
            now = time.monotonic()
            if now < next_sample:
                continue
            next_sample = now + self._config.detection_interval
            ok, frame = capture.retrieve()
            if not ok:
                continue
            self._analyse(frame, now)

    def _analyse(self, frame, now: float) -> None:
        for detection in self._motion.detect(frame):
            self._report(detection, now, frame)

        if self._person_detector is not None:
            people = self._person_detector.detect(frame)
            if people:
                self._report(max(people, key=lambda d: d.confidence), now, frame, boxes=people)
            self._submit_to_map(people)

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
