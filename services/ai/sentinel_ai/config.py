import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, urlsplit, urlunsplit

# MediaMTX asks the backend to authorize every read; this user plus INTERNAL_API_TOKEN is allowed.
INTERNAL_USER = "sentinel-internal"


def _required(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


@dataclass(frozen=True)
class Config:
    backend_url: str
    internal_api_token: str
    mediamtx_rtsp_url: str
    detection_interval: float
    event_cooldown: float
    camera_refresh_interval: float
    models_dir: Path
    person_model: str
    person_confidence: float
    onnx_threads: int
    snapshot_interval: float

    @classmethod
    def from_env(cls) -> "Config":
        return cls(
            backend_url=os.environ.get("BACKEND_URL", "http://localhost:4000").rstrip("/"),
            internal_api_token=_required("INTERNAL_API_TOKEN"),
            mediamtx_rtsp_url=os.environ.get("MEDIAMTX_RTSP_URL", "rtsp://localhost:8554").rstrip("/"),
            # Tracking people on the map needs at least ~2 frames per second per camera.
            detection_interval=float(os.environ.get("DETECTION_INTERVAL_SECONDS", "0.2")),
            event_cooldown=float(os.environ.get("EVENT_COOLDOWN_SECONDS", "30")),
            camera_refresh_interval=float(os.environ.get("CAMERA_REFRESH_SECONDS", "15")),
            models_dir=Path(os.environ.get("MODELS_DIR", "data/models")),
            person_model=os.environ.get("PERSON_MODEL", "yolox_tiny.onnx"),
            person_confidence=float(os.environ.get("PERSON_CONFIDENCE", "0.45")),
            onnx_threads=int(os.environ.get("ONNX_THREADS", "2")),
            snapshot_interval=float(os.environ.get("SNAPSHOT_INTERVAL_SECONDS", "30")),
        )

    def stream_url(self, stream_path: str) -> str:
        """RTSP URL for a camera on MediaMTX, with the internal credentials. Never log it."""
        parts = urlsplit(self.mediamtx_rtsp_url)
        host = parts.netloc.rsplit("@", 1)[-1]
        netloc = f"{quote(INTERNAL_USER, safe='')}:{quote(self.internal_api_token, safe='')}@{host}"
        return urlunsplit((parts.scheme, netloc, f"{parts.path.rstrip('/')}/{stream_path}", "", ""))
