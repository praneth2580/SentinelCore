import time
import unittest

from sentinel_ai.fusion import Fusion
from sentinel_ai.geo import LocalFrame
from sentinel_ai.tracking import Observation


class RecordingBackend:
    def __init__(self):
        self.posts = []

    def post_tracks(self, tracks):
        self.posts.append(tracks)


class FusionTest(unittest.TestCase):
    def test_posts_tracks_in_the_shape_the_backend_accepts(self):
        backend = RecordingBackend()
        fusion = Fusion(backend, rate_hz=50)
        frame = LocalFrame(12.9716, 77.5946)
        fusion.set_frame(frame)
        fusion.start()
        try:
            for step in range(12):
                fusion.submit("cam-a", [Observation(x=step * 0.05, y=3.0, camera_id="cam-a", confidence=0.9)])
                time.sleep(0.03)
        finally:
            fusion.stop()
            fusion.join(1)

        non_empty = [p for p in backend.posts if p]
        self.assertTrue(non_empty, "a confirmed track was posted")
        track = non_empty[-1][0]
        # Mirrors isTrack() in apps/server/src/routes/internal.ts.
        self.assertEqual(set(track), {"id", "lat", "lng", "speed", "heading", "camera_ids"})
        self.assertIsInstance(track["id"], str)
        self.assertLessEqual(len(track["id"]), 64)
        self.assertTrue(track["heading"] is None or isinstance(track["heading"], (int, float)))
        self.assertEqual(track["camera_ids"], ["cam-a"])
        x, y = frame.to_xy(track["lat"], track["lng"])
        self.assertAlmostEqual(y, 3.0, delta=0.3)

    def test_without_a_site_origin_nothing_is_posted(self):
        backend = RecordingBackend()
        fusion = Fusion(backend, rate_hz=50)
        fusion.start()
        try:
            for _ in range(5):
                fusion.submit("cam-a", [Observation(0, 0, "cam-a", 0.9)])
                time.sleep(0.03)
        finally:
            fusion.stop()
            fusion.join(1)
        self.assertEqual(backend.posts, [])


if __name__ == "__main__":
    unittest.main()
