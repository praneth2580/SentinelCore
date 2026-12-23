"""Sends who each camera sees right now to the portal, which draws boxes over the live video.

Camera workers submit after every check and this thread sends it straight away (checks that
finish within a few milliseconds of each other go together). A camera with nobody in view is sent
once, then not again until someone appears. Nothing here is stored.
"""

import logging
import threading
from dataclasses import dataclass, field

from .backend import BackendClient
from .camera_tracking import CameraTrack

log = logging.getLogger(__name__)


@dataclass
class CameraView:
    camera_id: str
    people: int
    tracked: bool                 # boxes follow people (tracking on); otherwise only a count
    aspect: float                 # width / height of the camera's picture
    boxes: list[dict] = field(default_factory=list)
    # Seconds until the next check: the portal moves each box along its path for this long.
    interval: float = 0.5

    def as_dict(self) -> dict:
        return {"camera_id": self.camera_id, "people": self.people, "tracked": self.tracked,
                "aspect": round(self.aspect, 4), "boxes": self.boxes, "interval": round(self.interval, 2)}


def track_boxes(tracks: list[CameraTrack], now: float, max_unseen: float = 1.0) -> list[dict]:
    """Boxes for people seen in the last second, with their movement per second."""
    return [{"id": t.id, "box": [round(v, 4) for v in t.box], "vx": round(t.vx, 4), "vy": round(t.vy, 4)}
            for t in tracks if now - t.last_seen <= max_unseen]


class LiveBoxes(threading.Thread):
    def __init__(self, backend: BackendClient, gather_seconds: float = 0.02) -> None:
        super().__init__(name="live-boxes", daemon=True)
        self._backend = backend
        self._gather = gather_seconds
        self._ready = threading.Event()
        self._lock = threading.Lock()
        self._pending: dict[str, CameraView] = {}
        self._last_people: dict[str, int] = {}
        self._stop_event = threading.Event()

    def submit(self, view: CameraView) -> None:
        with self._lock:
            # Nobody in view, and the portal already knows: nothing to send.
            if view.people == 0 and self._last_people.get(view.camera_id, 0) == 0:
                return
            self._last_people[view.camera_id] = view.people
            self._pending[view.camera_id] = view
        self._ready.set()

    def clear(self, camera_id: str) -> None:
        """The camera stopped (stream ended, worker stopped): drop any boxes shown for it."""
        self.submit(CameraView(camera_id=camera_id, people=0, tracked=False, aspect=16 / 9))

    def take(self) -> list[CameraView]:
        with self._lock:
            views, self._pending = list(self._pending.values()), {}
        return views

    def stop(self) -> None:
        self._stop_event.set()
        self._ready.set()

    def run(self) -> None:
        while not self._stop_event.is_set():
            self._ready.wait()
            self._ready.clear()
            self._stop_event.wait(self._gather)
            views = self.take()
            if not views:
                continue
            try:
                self._backend.post_live([v.as_dict() for v in views])
            except Exception as exc:  # the portal is restarting; the next update replaces this one
                log.debug("live boxes not sent: %s", exc)
