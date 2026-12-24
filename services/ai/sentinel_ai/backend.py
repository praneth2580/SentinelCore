"""Client for the backend's internal API."""

import base64
import threading
from dataclasses import dataclass
from typing import Any

import httpx

from .config import Config

Points = tuple[tuple[float, float], ...]


@dataclass(frozen=True)
class Camera:
    id: str
    name: str
    stream_path: str
    # The MediaMTX path to look for people in: the camera's smaller stream, or stream_path.
    analysis_path: str | None = None
    # Map calibration: normalized image points and matching [lat, lng] points, or None.
    image_points: Points | None = None
    map_points: Points | None = None


def _points(value: Any) -> Points | None:
    return tuple((float(a), float(b)) for a, b in value) if value else None


class BackendClient:
    """Safe to share between threads: each thread gets its own HTTP connection pool."""

    def __init__(self, config: Config) -> None:
        self._config = config
        self._local = threading.local()

    @property
    def _client(self) -> httpx.Client:
        client = getattr(self._local, "client", None)
        if client is None:
            client = httpx.Client(
                base_url=self._config.backend_url,
                headers={"Authorization": f"Bearer {self._config.internal_api_token}"},
                timeout=10.0,
            )
            self._local.client = client
        return client

    def get_cameras(self) -> list[Camera]:
        response = self._client.get("/internal/cameras")
        response.raise_for_status()
        return [
            Camera(id=c["id"], name=c["name"], stream_path=c["stream_path"], analysis_path=c.get("analysis_path"),
                   image_points=_points(c.get("image_points")), map_points=_points(c.get("map_points")))
            for c in response.json()
        ]

    def get_map_origin(self) -> tuple[float, float] | None:
        response = self._client.get("/internal/map")
        response.raise_for_status()
        origin = response.json().get("origin")
        return (float(origin["lat"]), float(origin["lng"])) if origin else None

    def post_event(self, camera_id: str, type_: str, label: str | None = None,
                   confidence: float | None = None, metadata: dict[str, Any] | None = None,
                   snapshot_jpeg: bytes | None = None) -> None:
        body: dict[str, Any] = {
            "camera_id": camera_id,
            "type": type_,
            "label": label,
            "confidence": confidence,
            "metadata": metadata or {},
        }
        if snapshot_jpeg:
            # Sent with the event so alerts can include the picture straight away.
            body["snapshot_jpeg_base64"] = base64.b64encode(snapshot_jpeg).decode("ascii")
        response = self._client.post("/internal/events", json=body)
        response.raise_for_status()

    def post_snapshot(self, camera_id: str, jpeg: bytes) -> None:
        response = self._client.post(f"/internal/cameras/{camera_id}/snapshot", content=jpeg,
                                     headers={"Content-Type": "image/jpeg"})
        response.raise_for_status()

    def post_status(self, status: dict[str, Any]) -> None:
        """What this computer can do and which features are on; the portal shows it."""
        response = self._client.post("/internal/status", json=status, timeout=5.0)
        response.raise_for_status()

    def get_settings(self) -> dict[str, Any]:
        """The Administrator's switches that change what the engine does."""
        response = self._client.get("/internal/settings")
        response.raise_for_status()
        return response.json()

    def post_sighting(self, sighting: dict[str, Any]) -> None:
        response = self._client.post("/internal/sightings", json=sighting, timeout=10.0)
        response.raise_for_status()

    def post_description(self, description: dict[str, Any]) -> None:
        """An AI model's description of a sighting's clothes."""
        response = self._client.post("/internal/sightings/description", json=description, timeout=10.0)
        response.raise_for_status()

    def use_external_description(self) -> bool:
        """Counts one use of the external AI service; False once today's limit is reached."""
        response = self._client.post("/internal/describer/use-external", json={}, timeout=5.0)
        response.raise_for_status()
        return bool(response.json().get("allowed"))

    def next_face_job(self) -> dict[str, Any] | None:
        response = self._client.get("/internal/face-jobs/next")
        response.raise_for_status()
        return response.json() if response.status_code == 200 else None

    def face_job_clip(self, job_id: str, target) -> int:
        """Saves the job's recorded clip to an open file; returns the HTTP status."""
        with self._client.stream("GET", f"/internal/face-jobs/{job_id}/clip", timeout=120.0) as response:
            if response.status_code != 200:
                return response.status_code
            for chunk in response.iter_bytes(1 << 16):
                target.write(chunk)
        return 200

    def face_job_progress(self, job_id: str, stage: str, done: int, total: int) -> None:
        response = self._client.post(f"/internal/face-jobs/{job_id}/progress",
                                     json={"stage": stage, "done": done, "total": total}, timeout=5.0)
        response.raise_for_status()

    def face_job_result(self, job_id: str, result: dict[str, Any]) -> None:
        response = self._client.post(f"/internal/face-jobs/{job_id}/result", json=result, timeout=60.0)
        response.raise_for_status()

    def post_live(self, cameras: list[dict[str, Any]]) -> None:
        """Who each camera sees right now, for boxes over live video. Not stored."""
        response = self._client.post("/internal/live", json={"cameras": cameras}, timeout=2.0)
        response.raise_for_status()

    def post_tracks(self, tracks: list[dict[str, Any]]) -> None:
        response = self._client.post("/internal/tracks", json={"tracks": tracks}, timeout=2.0)
        response.raise_for_status()
