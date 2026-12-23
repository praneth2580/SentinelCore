import time
import unittest

from sentinel_ai.camera_tracking import CameraTrack
from sentinel_ai.live_boxes import CameraView, LiveBoxes, track_boxes
from tests.test_worker_people import FRAME, person, play, worker


class SentBackend:
    def __init__(self):
        self.posts = []

    def post_live(self, cameras):
        self.posts.append(cameras)


class LiveBoxesTest(unittest.TestCase):
    def test_nobody_in_view_is_sent_once(self):
        live = LiveBoxes(SentBackend())
        live.submit(CameraView("a", 0, True, 1.78))
        self.assertEqual(live.take(), [])  # the portal shows nobody already
        live.submit(CameraView("a", 1, True, 1.78, [{"id": "x"}]))
        live.submit(CameraView("a", 1, True, 1.78, [{"id": "x"}]))
        self.assertEqual(len(live.take()), 1)  # only the latest per camera
        live.submit(CameraView("a", 0, True, 1.78))
        self.assertEqual(live.take()[0].people, 0)
        live.submit(CameraView("a", 0, True, 1.78))
        self.assertEqual(live.take(), [])

    def test_clear_removes_boxes_shown(self):
        live = LiveBoxes(SentBackend())
        live.submit(CameraView("a", 2, True, 1.78, [{"id": "x"}, {"id": "y"}]))
        live.take()
        live.clear("a")
        self.assertEqual([v.people for v in live.take()], [0])

    def test_track_boxes_leave_out_people_not_seen_lately(self):
        seen = CameraTrack(id="a", box=(0.1, 0.2, 0.3, 0.8), confidence=0.9, first_seen=0, last_seen=9.6, vx=0.05)
        stale = CameraTrack(id="b", box=(0.5, 0.2, 0.6, 0.8), confidence=0.9, first_seen=0, last_seen=8.0)
        self.assertEqual(track_boxes([seen, stale], now=10.0), [{"id": "a", "box": [0.1, 0.2, 0.3, 0.8], "vx": 0.05, "vy": 0.0}])


class SendingTest(unittest.TestCase):
    def test_sent_right_after_a_check(self):
        backend = SentBackend()
        live = LiveBoxes(backend)
        live.start()
        try:
            live.submit(CameraView("a", 1, True, 1.78, [{"id": "x"}], interval=0.2))
            deadline = time.monotonic() + 1.0
            while not backend.posts and time.monotonic() < deadline:
                time.sleep(0.005)
            self.assertEqual(backend.posts[0][0]["interval"], 0.2)
        finally:
            live.stop()


class WorkerLiveTest(unittest.TestCase):
    def test_worker_sends_boxes_while_following_people(self):
        w, _, detector = worker()
        w._live = live = LiveBoxes(SentBackend())
        play(w, detector, [(3, [person(0.3), person(0.7)])], start=1000.0)
        view = live.take()[0]
        self.assertEqual((view.camera_id, view.people, view.tracked), ("cam", 2, True))
        self.assertAlmostEqual(view.aspect, 640 / 360)
        self.assertEqual(len(view.boxes), 2)
        play(w, detector, [(5, [])], start=1003.0)
        self.assertEqual(live.take()[0].people, 0)

    def test_slow_computer_sends_a_count_without_boxes(self):
        w, _, detector = worker(seconds_per_check=1.0, cameras=6)
        w._live = live = LiveBoxes(SentBackend())
        detector.people = [person(0.5)]
        w._analyse(FRAME, 1000.0)
        view = live.take()[0]
        self.assertEqual((view.people, view.tracked, view.boxes), (1, False, []))


if __name__ == "__main__":
    unittest.main()
