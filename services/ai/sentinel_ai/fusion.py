"""Collects people sightings from all cameras, tracks them on the map, and posts live positions."""

import logging
import threading
import time

from .backend import BackendClient
from .geo import LocalFrame
from .tracking import MapTracker, Observation

log = logging.getLogger(__name__)


class Fusion(threading.Thread):
    def __init__(self, backend: BackendClient, rate_hz: float = 5.0) -> None:
        super().__init__(name="fusion", daemon=True)
        self._backend = backend
        self._interval = 1.0 / rate_hz
        self._lock = threading.Lock()
        self._pending: dict[str, list[Observation]] = {}
        self._tracker = MapTracker()
        self._frame: LocalFrame | None = None
        self._stop_event = threading.Event()
        self._posted_empty = True

    @property
    def frame(self) -> LocalFrame | None:
        return self._frame

    def set_frame(self, frame: LocalFrame | None) -> None:
        """Site origin changed (or the map was set up): start tracking afresh."""
        with self._lock:
            if frame == self._frame:
                return
            self._frame = frame
            self._pending.clear()
            self._tracker = MapTracker()
        log.info("map origin %s", f"{frame.lat0:.6f},{frame.lng0:.6f}" if frame else "not set; map tracking off")

    def submit(self, camera_id: str, observations: list[Observation]) -> None:
        """Latest sightings from one camera frame; replaces any not yet processed."""
        with self._lock:
            self._pending[camera_id] = observations

    def stop(self) -> None:
        self._stop_event.set()

    def run(self) -> None:
        while not self._stop_event.wait(self._interval):
            with self._lock:
                frame, tracker = self._frame, self._tracker
                observations = [o for batch in self._pending.values() for o in batch]
                self._pending.clear()
            if frame is None:
                continue
            tracks = tracker.update(observations, time.monotonic())
            if not tracks and self._posted_empty:
                continue  # Nothing new to tell dashboards.
            payload = []
            for t in tracks:
                lat, lng = frame.to_latlng(t.x, t.y)
                payload.append({
                    "id": t.id, "lat": lat, "lng": lng,
                    "speed": round(t.speed, 2),
                    "heading": None if t.heading is None else round(t.heading),
                    "camera_ids": sorted(t.camera_ids),
                })
            try:
                self._backend.post_tracks(payload)
                self._posted_empty = not payload
            except Exception as exc:
                log.warning("could not post tracks: %s", exc)
