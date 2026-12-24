import unittest
from pathlib import Path

import numpy as np

from sentinel_ai.backend import Camera
from sentinel_ai.capacity import Planner
from sentinel_ai.config import Config
from sentinel_ai.detectors import Detection
from sentinel_ai.worker import CameraWorker

CONFIG = Config(backend_url="http://x", internal_api_token="t" * 32, mediamtx_rtsp_url="rtsp://x",
                detection_interval=0.5, event_cooldown=30, camera_refresh_interval=15, models_dir=Path("."),
                person_model="m.onnx", person_confidence=0.45, onnx_threads=2, snapshot_interval=1e9)
FRAME = np.zeros((360, 640, 3), dtype=np.uint8)  # still picture: no motion events


def person(cx, bottom=0.8, height=0.3):
    return Detection("person", "Person", 0.9, (cx - 0.06, bottom - height, cx + 0.06, bottom))


class FakeBackend:
    def __init__(self):
        self.events = []

    def post_event(self, camera_id, type_, label=None, confidence=None, metadata=None, snapshot_jpeg=None):
        self.events.append((type_, label, metadata, snapshot_jpeg is not None))


class ScriptedDetector:
    def __init__(self):
        self.people = []

    def detect(self, frame):
        return list(self.people)


class FakeFusion:
    frame = None

    def submit(self, camera_id, observations):
        pass


def worker(seconds_per_check=0.01, cameras=1):
    planner = Planner(parallel=1, preferred_interval=0.5, model_loaded=True, benchmark_seconds=seconds_per_check)
    planner.update(cameras, map_ready=False)
    backend, detector = FakeBackend(), ScriptedDetector()
    w = CameraWorker(Camera(id="cam", name="Gate", stream_path="gate"), CONFIG, backend, detector, FakeFusion(), planner)
    return w, backend, detector


def play(w, detector, script, start=0.0, interval=0.5):
    """script: list of (seconds, people) segments."""
    t = start
    for seconds, people in script:
        end = t + seconds
        while t < end - 1e-9:
            detector.people = people(t) if callable(people) else people
            w._analyse(FRAME, t)
            t += interval
    return t


class WorkerPeopleTest(unittest.TestCase):
    def test_someone_standing_for_minutes_is_one_event(self):
        w, backend, detector = worker()
        play(w, detector, [(180, [person(0.5)])])
        self.assertEqual([(e[0], e[1]) for e in backend.events], [("person", "Person")])
        self.assertEqual(backend.events[0][2]["people"], 1)
        self.assertTrue(backend.events[0][3])  # with a picture

    def test_a_second_person_arriving_is_a_new_event_saying_two(self):
        w, backend, detector = worker()
        play(w, detector, [(20, [person(0.3)]), (20, [person(0.3), person(0.7)])])
        self.assertEqual([e[1] for e in backend.events], ["Person", "2 people"])

    def test_arrivals_close_together_wait_for_the_gap(self):
        w, backend, detector = worker()
        play(w, detector, [(3, [person(0.3)]), (20, [person(0.3), person(0.7)])])
        # The second arrival came 3 s after the first: reported once the 10 s gap passed.
        self.assertEqual([e[1] for e in backend.events], ["Person", "2 people"])

    def test_someone_leaving_and_another_arriving_later(self):
        w, backend, detector = worker()
        play(w, detector, [(10, [person(0.5)]), (40, []), (10, [person(0.5)])])
        self.assertEqual(len(backend.events), 2)

    def test_someone_briefly_hidden_in_the_same_place_is_not_new(self):
        # Standing (or a chair the model mistakes for a person) and hidden by someone walking
        # past for 5 seconds.
        w, backend, detector = worker()
        play(w, detector, [(20, [person(0.3)]), (5, []), (20, [person(0.3)])])
        self.assertEqual(len(backend.events), 1)

    def test_a_brief_false_detection_is_not_an_event(self):
        w, backend, detector = worker()
        # Someone in view, then an extra box for 2 seconds while the 10 s gap is still running.
        play(w, detector, [(3, [person(0.3)]), (2, [person(0.3), person(0.8)]), (30, [person(0.3)])])
        self.assertEqual([e[1] for e in backend.events], ["Person"])

    def test_slow_computer_falls_back_to_one_event_per_cooldown(self):
        # 6 cameras at 1 s a check: tracking is off, so events follow the 30 s cooldown.
        w, backend, detector = worker(seconds_per_check=1.0, cameras=6)
        self.assertFalse(w._planner.is_on("tracking"))
        play(w, detector, [(90, [person(0.5)])], start=1000.0, interval=w._planner.interval)
        self.assertEqual(len(backend.events), 3)


if __name__ == "__main__":
    unittest.main()


class DamagedStreamTest(unittest.TestCase):
    """A stream that starts badly must not stop the camera's analysis for good."""

    def test_empty_frames_are_skipped(self):
        from sentinel_ai.frames import Frame

        class Source:
            def __init__(self):
                self.frames = [Frame(np.zeros((0, 0, 3), np.uint8), 0.0), Frame(FRAME, 0.1)]

            def latest(self, timeout):
                return self.frames.pop(0) if self.frames else None

            def cpu_seconds(self):
                return None

        w, _, _ = worker()
        w._process(Source())  # returns when the stream ends, without raising

    def test_the_camera_is_read_again_after_an_error(self):
        import threading

        opened = []

        class Source:
            vaapi = False
            failed_early = False

            def open(self):
                opened.append(1)
                return True

            def latest(self, timeout):
                if len(opened) >= 2:
                    w.stop()
                    return None
                raise RuntimeError("damaged picture")

            def cpu_seconds(self):
                return None

            def close(self):
                pass

        class Decoders:
            name = "processor"

            def source(self, url, fps, vaapi_ok=True):
                return Source()

        w, _, _ = worker()
        w._decoders = Decoders()
        w._stop_event.wait = lambda seconds=None: w._stop_event.is_set()  # no real waiting in the test
        thread = threading.Thread(target=w.run)
        thread.start()
        thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(len(opened), 2)
