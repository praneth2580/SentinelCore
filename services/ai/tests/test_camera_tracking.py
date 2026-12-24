import unittest

from sentinel_ai.camera_tracking import CameraTracker, iou
from sentinel_ai.detectors import Detection


def person(cx, bottom, height=0.3, width=None, confidence=0.9):
    width = width or height * 0.4
    return Detection(type="person", label="Person", confidence=confidence,
                     bbox=(cx - width / 2, bottom - height, cx + width / 2, bottom))


def run(tracker, people_at, seconds, interval=0.5, start=0.0, skip=()):
    """people_at(t) -> list of Detection. Returns every update, in order."""
    updates, t = [], start
    while t <= start + seconds + 1e-9:
        seen = [] if any(a <= t < b for a, b in skip) else people_at(t)
        updates.append(tracker.update(seen, t, interval))
        t += interval
    return updates


class CameraTrackerTest(unittest.TestCase):
    def test_one_person_walking_keeps_one_id(self):
        tracker = CameraTracker()
        # Crosses the picture in 8 seconds.
        updates = run(tracker, lambda t: [person(0.1 + 0.1 * t, 0.8)], seconds=8)
        ids = {track.id for u in updates for track in u.confirmed}
        self.assertEqual(len(ids), 1)
        self.assertEqual(sum(len(u.new) for u in updates), 1)
        track = updates[-1].confirmed[0]
        self.assertGreater(len(track.path), 10)
        self.assertAlmostEqual(track.vx, 0.1, delta=0.03)

    def test_a_single_false_detection_is_not_a_person(self):
        tracker = CameraTracker()
        updates = run(tracker, lambda t: [person(0.5, 0.8)] if t == 1.0 else [], seconds=4)
        self.assertEqual(sum(len(u.new) for u in updates), 0)

    def test_checking_often_does_not_confirm_brief_detections_sooner(self):
        tracker = CameraTracker()
        # Something seen for half a second at 5 checks a second: 3 sightings, but too brief.
        updates = run(tracker, lambda t: [person(0.5, 0.8)] if t < 0.5 else [], seconds=3, interval=0.2)
        self.assertEqual(sum(len(u.new) for u in updates), 0)
        # A person who stays is confirmed after 0.8 seconds.
        tracker = CameraTracker()
        updates = run(tracker, lambda t: [person(0.5, 0.8)], seconds=2, interval=0.2)
        first = next(i for i, u in enumerate(updates) if u.new)
        self.assertAlmostEqual(first * 0.2, 0.8, delta=0.01)

    def test_two_people_crossing_keep_their_ids(self):
        tracker = CameraTracker()
        # One walks right, one walks left, on slightly different rows; they cross at t = 4.
        walk = lambda t: [person(0.1 + 0.1 * t, 0.80), person(0.9 - 0.1 * t, 0.84)]
        early = run(tracker, walk, seconds=1)
        left_start = min(early[-1].confirmed, key=lambda tr: tr.foot[0]).id  # tracks change as they move
        updates = early + run(tracker, walk, seconds=6.5, start=1.5)
        self.assertEqual(sum(len(u.new) for u in updates), 2)
        last = updates[-1].confirmed
        self.assertEqual(len(last), 2)
        right_end = max(last, key=lambda tr: tr.foot[0]).id
        self.assertEqual(left_start, right_end)  # the one who started on the left ended on the right

    def test_a_short_gap_keeps_the_id(self):
        tracker = CameraTracker()
        # Hidden behind a pillar for 1.5 seconds while walking.
        updates = run(tracker, lambda t: [person(0.1 + 0.08 * t, 0.8)], seconds=8, skip=[(3.0, 4.5)])
        ids = {track.id for u in updates for track in u.confirmed}
        self.assertEqual(len(ids), 1)
        self.assertEqual(sum(len(u.ended) for u in updates), 0)

    def test_leaving_ends_the_track_and_a_later_person_is_new(self):
        tracker = CameraTracker()
        # Leaves on the left; someone else turns up on the right later.
        updates = run(tracker, lambda t: [person(0.2, 0.8)] if t < 3 else [person(0.8, 0.8)] if t >= 8 else [], seconds=10)
        ended = [t for u in updates for t in u.ended]
        new = [t for u in updates for t in u.new]
        self.assertEqual(len(ended), 1)
        self.assertEqual(len(new), 2)
        self.assertNotEqual(new[0].id, new[1].id)

    def test_reappearing_in_the_same_place_keeps_the_track(self):
        tracker = CameraTracker()
        # Hidden for 5 seconds (longer than a track is kept), then back in the same place.
        updates = run(tracker, lambda t: [person(0.5, 0.8)] if t < 10 or t >= 15 else [], seconds=30)
        self.assertEqual(sum(len(u.new) for u in updates), 1)
        track = updates[-1].confirmed[0]
        self.assertEqual(track.first_seen, 0.0)
        self.assertGreaterEqual(track.seconds_in_view(30), 30)

    def test_someone_close_to_the_camera_leaning_keeps_one_track(self):
        tracker = CameraTracker()
        # Sitting at a desk in front of the camera: head and shoulders only, cut off at the bottom.
        # Leaning forward and back halves the box's height: only its top moves.
        def seated(t):
            box = (0.28, 0.55, 0.78, 1.0) if int(t) % 6 >= 3 else (0.3, 0.05, 0.75, 1.0)
            return [Detection("person", "Person", 0.9, box)]
        updates = run(tracker, seated, seconds=30)
        self.assertEqual(len({track.id for u in updates for track in u.confirmed}), 1)
        self.assertEqual(sum(len(u.new) for u in updates), 1)

    def test_a_box_that_stops_matching_continues_the_same_person(self):
        tracker = CameraTracker()
        # The box suddenly changes shape (standing up, half hidden by the desk) in the same place.
        people = lambda t: [Detection("person", "Person", 0.9,
                                      (0.40, 0.55, 0.52, 0.80) if t < 5 else (0.36, 0.10, 0.56, 0.80))]
        updates = run(tracker, people, seconds=12)
        self.assertEqual(sum(len(u.new) for u in updates), 1)
        self.assertEqual(updates[-1].confirmed[0].first_seen, 0.0)

    def test_a_walker_hidden_for_a_moment_who_walks_on_keeps_the_track(self):
        tracker = CameraTracker()
        # Walks behind a pillar for 2.5 seconds (longer than a track is held) and comes out
        # walking on, so by the time the new track is confirmed they're well past where they were.
        walk = lambda t: [person(0.2 + 0.03 * t, 0.8) if t < 6 else person(0.38 + 0.25 * (t - 8.5), 0.8)]
        updates = run(tracker, walk, seconds=10.5, skip=[(6.0, 8.5)])
        self.assertEqual(sum(len(u.new) for u in updates), 1)

    def test_a_passer_by_blocking_someone_stays_a_different_person(self):
        tracker = CameraTracker()
        # Someone stands still; another walks in from the right and stands in front of them.
        def scene(t):
            seen = [] if 4 <= t < 9 else [person(0.4, 0.8)]
            walker_x = max(0.4, 0.9 - 0.15 * t)
            return seen + [person(walker_x, 0.82)] if t >= 1 else seen
        updates = run(tracker, scene, seconds=10)
        self.assertEqual(sum(len(u.new) for u in updates), 2)

    def test_reappearing_after_the_relink_window_is_new(self):
        tracker = CameraTracker()
        updates = run(tracker, lambda t: [person(0.5, 0.8)] if t < 5 or t >= 45 else [], seconds=50)
        self.assertEqual(sum(len(u.new) for u in updates), 2)

    def test_slow_checks_still_follow_a_walker(self):
        tracker = CameraTracker()
        # One check every 2 seconds; the person moves 0.16 of the picture (about half their height) each time.
        updates = run(tracker, lambda t: [person(0.05 + 0.08 * t, 0.8)], seconds=10, interval=2.0)
        ids = {track.id for u in updates for track in u.confirmed}
        self.assertEqual(len(ids), 1)

    def test_a_distant_and_a_near_person_are_not_confused(self):
        tracker = CameraTracker()
        updates = run(tracker, lambda t: [person(0.5, 0.5, height=0.1), person(0.52, 0.9, height=0.5)], seconds=3)
        self.assertEqual(len(updates[-1].confirmed), 2)
        self.assertEqual(sum(len(u.new) for u in updates), 2)

    def test_standing_still_is_one_person_for_a_long_time(self):
        tracker = CameraTracker()
        updates = run(tracker, lambda t: [person(0.5 + (0.003 if int(t * 2) % 2 else 0), 0.8)], seconds=120)
        self.assertEqual(sum(len(u.new) for u in updates), 1)
        self.assertGreaterEqual(updates[-1].confirmed[0].seconds_in_view(120), 119)

    def test_iou(self):
        self.assertEqual(iou((0, 0, 1, 1), (0, 0, 1, 1)), 1.0)
        self.assertEqual(iou((0, 0, 1, 1), (2, 2, 3, 3)), 0.0)
        self.assertAlmostEqual(iou((0, 0, 2, 1), (1, 0, 3, 1)), 1 / 3)


if __name__ == "__main__":
    unittest.main()
