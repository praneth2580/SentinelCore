import logging
import signal
import threading

from .backend import BackendClient
from .config import Config
from .detectors import load_person_detector
from .fusion import Fusion
from .geo import LocalFrame
from .worker import CameraWorker

log = logging.getLogger("sentinel_ai")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    config = Config.from_env()
    backend = BackendClient(config)
    person_detector = load_person_detector(config.models_dir / config.person_model,
                                           config.person_confidence, config.onnx_threads)
    fusion = Fusion(backend)
    fusion.start()
    workers: dict[str, CameraWorker] = {}
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())

    log.info("AI engine started")
    while not stop.is_set():
        try:
            cameras = {c.id: c for c in backend.get_cameras()}
            origin = backend.get_map_origin()
        except Exception as exc:
            log.warning("cannot reach backend: %s", exc)
            stop.wait(10)
            continue

        fusion.set_frame(LocalFrame(*origin) if origin else None)

        # Restart workers whose camera or calibration changed; stop removed ones; start new ones.
        for camera_id, worker in list(workers.items()):
            if camera_id not in cameras or cameras[camera_id] != worker.camera:
                worker.stop()
                del workers[camera_id]
        for camera_id, camera in cameras.items():
            if camera_id not in workers:
                workers[camera_id] = CameraWorker(camera, config, backend, person_detector, fusion)
                workers[camera_id].start()

        stop.wait(config.camera_refresh_interval)

    for worker in workers.values():
        worker.stop()
    fusion.stop()
    log.info("AI engine stopped")


if __name__ == "__main__":
    main()
