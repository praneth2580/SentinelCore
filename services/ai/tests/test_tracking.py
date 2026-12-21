import unittest

from sentinel_ai.tracking import MapTracker, Observation

TICK = 0.2      # fusion rate: 5 Hz
SAMPLE = 0.5    # each camera: 2 frames per second


def simulate(tracker, people_at, seconds, cameras=("cam-a",), offsets=None, start=0.0):
    """people_at(t) -> list of (x, y). Each camera reports every SAMPLE seconds."""
    offsets = offsets or {}
    t, next_sample, confirmed = start, start, []
    while t <= start + seconds + 1e-9:
        observations = []
        if t >= next_sample - 1e-9:
            next_sample += SAMPLE
            for camera in cameras:
                dx, dy = offsets.get(camera, (0.0, 0.0))
                observations += [Observation(x + dx, y + dy, camera, 0.9) for x, y in people_at(t)]
        confirmed = tracker.update(observations, t)
        t += TICK
    return confirmed


class MapTrackerTest(unittest.TestCase):
    def test_follows_a_walking_person(self):
        tracker = MapTracker()
        tracks = simulate(tracker, lambda t: [(1.0 * t, 0.0)], seconds=6)
        self.assertEqual(len(tracks), 1)
        track = tracks[0]
        self.assertAlmostEqual(track.x, 6.0, delta=0.6)
        self.assertAlmostEqual(track.speed, 1.0, delta=0.3)
        self.assertAlmostEqual(track.heading, 90, delta=15)  # east

    def test_overlapping_cameras_give_one_track(self):
        tracker = MapTracker()
        tracks = simulate(tracker, lambda t: [(0.5 * t, 2.0)], seconds=5, cameras=("cam-a", "cam-b"),
                          offsets={"cam-b": (0.6, -0.4)})  # calibration disagreement between cameras
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0].camera_ids, {"cam-a", "cam-b"})

    def test_two_people_apart_give_two_tracks(self):
        tracker = MapTracker()
        tracks = simulate(tracker, lambda t: [(0.0, 0.5 * t), (5.0, 0.5 * t)], seconds=5)
        self.assertEqual(len(tracks), 2)
        self.assertEqual(len({t.id for t in tracks}), 2)

    def test_ids_stay_stable(self):
        tracker = MapTracker()
        first = simulate(tracker, lambda t: [(t, 0.0)], seconds=3)
        later = simulate(tracker, lambda t: [(t, 0.0)], seconds=3, start=3.2)
        self.assertEqual(first[0].id, later[0].id)

    def test_handoff_between_cameras_keeps_the_track(self):
        tracker = MapTracker()
        simulate(tracker, lambda t: [(t, 0.0)], seconds=3, cameras=("cam-a",))
        before = {t.id for t in tracker.tracks if t.confirmed}
        tracks = simulate(tracker, lambda t: [(t, 0.0)], seconds=3, cameras=("cam-b",), start=3.2)
        self.assertEqual({t.id for t in tracks}, before)
        self.assertEqual(tracks[0].camera_ids, {"cam-b"})

    def test_lost_person_is_dropped(self):
        tracker = MapTracker()
        simulate(tracker, lambda t: [(0.0, 0.0)], seconds=3)
        tracks = simulate(tracker, lambda t: [], seconds=3, start=3.2)
        self.assertEqual(tracks, [])
        self.assertEqual(tracker.tracks, [])

    def test_one_off_false_detection_is_never_shown(self):
        tracker = MapTracker()
        shown = tracker.update([Observation(3.0, 3.0, "cam-a", 0.6)], 0.0)
        for i in range(1, 15):
            shown += tracker.update([], i * TICK)
        self.assertEqual(shown, [])

    def test_merge_never_combines_one_cameras_own_sightings(self):
        merged = MapTracker.merge_cameras(
            [Observation(0, 0, "cam-a", 0.9), Observation(0.3, 0, "cam-a", 0.8)], radius=1.5)
        self.assertEqual(len(merged), 2)


if __name__ == "__main__":
    unittest.main()
