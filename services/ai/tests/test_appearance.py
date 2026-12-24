import math
import unittest

import numpy as np

from sentinel_ai.appearance import (Appearance, HeightMeter, SightingKeeper, build_from, clothing_regions, dominant_colour,
                                    face_in, height_band, is_colourless, items_with, name_colour)
from sentinel_ai.camera_tracking import CameraTracker
from sentinel_ai.detectors import Detection
from sentinel_ai.geo import GroundProjector, LocalFrame

W, H = 1280, 720


class PinholeCamera:
    """A camera `height` metres up, looking along +y and down by `pitch` degrees."""

    def __init__(self, height=3.0, pitch=20.0, focal=800.0):
        t = math.radians(pitch)
        self.position = np.array([0.0, 0.0, height])
        self.right = np.array([1.0, 0.0, 0.0])
        self.forward = np.array([0.0, math.cos(t), -math.sin(t)])
        self.up = np.array([0.0, math.sin(t), math.cos(t)])
        self.focal = focal

    def image(self, x, y, z=0.0):
        """Normalized (u, v) of a world point in metres."""
        p = np.array([x, y, z]) - self.position
        depth = p @ self.forward
        return ((W / 2 + self.focal * (p @ self.right) / depth) / W,
                (H / 2 - self.focal * (p @ self.up) / depth) / H)

    def projector(self):
        frame = LocalFrame(19.0, 72.8)
        ground = [(-3, 6), (3, 6), (-4, 14), (4, 14), (0, 10)]
        return GroundProjector([self.image(x, y) for x, y in ground],
                               [frame.to_latlng(x, y) for x, y in ground], frame)

    def person_box(self, x, y, height_m, width_m=0.45):
        u_foot, v_foot = self.image(x, y, 0)
        _, v_head = self.image(x, y, height_m)
        u_left, _ = self.image(x - width_m / 2, y, height_m / 2)
        u_right, _ = self.image(x + width_m / 2, y, height_m / 2)
        return (u_left, v_head, u_right, v_foot)


class ColourNamesTest(unittest.TestCase):
    def test_plain_colours(self):
        cases = {
            (0, 0, 0): "black", (250, 250, 250): "white", (128, 128, 128): "grey", (105, 105, 105): "dark grey",
            (70, 70, 70): "black", (81, 80, 85): "black",  # a black T-shirt under office lights
            (100, 30, 20): "dark blue", (230, 120, 30): "blue", (30, 30, 220): "red", (40, 90, 140): "brown",
            (40, 170, 40): "green", (40, 220, 230): "yellow", (180, 120, 240): "pink", (170, 200, 225): "beige",
            (160, 40, 120): "purple", (30, 30, 120): "dark red",
        }
        for bgr, name in cases.items():
            self.assertEqual(name_colour(bgr), name, bgr)

    def test_black_and_white_night_picture_has_no_colours(self):
        grey = np.full((90, 160, 3), 120, dtype=np.uint8)
        grey[20:60, 40:90] = 200
        self.assertTrue(is_colourless(grey))
        colour = grey.copy()
        colour[..., 2] = 220
        self.assertFalse(is_colourless(colour))

    def test_dominant_colour_ignores_a_smaller_print(self):
        region = np.zeros((40, 40, 3), dtype=np.uint8)
        region[:] = (230, 120, 30)   # blue shirt
        region[10:22, 10:22] = (250, 250, 250)  # white print
        self.assertEqual(name_colour(dominant_colour(region)), "blue")


class ClothingPlacementTest(unittest.TestCase):
    """Where the top and bottoms are looked at depends on how much of the person is in view."""

    @staticmethod
    def seated_picture():
        # 640x360: someone at a desk close to the camera, cut off at the bottom of the picture.
        frame = np.full((360, 640, 3), (200, 205, 210), np.uint8)   # pale wall
        frame[40:150, 270:370] = (120, 150, 200)                    # head
        frame[150:360, 160:480] = (12, 10, 10)                      # black T-shirt
        return frame, (160 / 640, 40 / 360, 480 / 640, 1.0)

    def test_head_and_shoulders_reads_the_shirt_not_the_face(self):
        frame, box = self.seated_picture()
        top, bottom = clothing_regions(box, frame)
        self.assertEqual(name_colour(dominant_colour(top)), "black")
        self.assertEqual(bottom.size, 0)  # legs aren't in view: no bottoms

    def test_with_the_face_the_chest_is_below_the_chin(self):
        frame, box = self.seated_picture()
        top, bottom = clothing_regions(box, frame, face=(280, 50, 80, 95))
        self.assertEqual(name_colour(dominant_colour(top)), "black")
        self.assertEqual(bottom.size, 0)

    def test_a_whole_figure_has_a_top_and_bottoms(self):
        frame = np.full((360, 640, 3), 200, np.uint8)
        frame[60:85, 310:330] = (120, 150, 200)    # head
        frame[85:165, 300:340] = (30, 30, 200)     # red top
        frame[165:260, 302:338] = (120, 40, 20)    # dark blue trousers
        top, bottom = clothing_regions((300 / 640, 60 / 360, 340 / 640, 260 / 360), frame)
        self.assertEqual(name_colour(dominant_colour(top)), "red")
        self.assertEqual(name_colour(dominant_colour(bottom)), "dark blue")

    def test_the_face_is_found_in_the_top_of_the_box(self):
        frame, box = self.seated_picture()
        calls = []

        def find(image):
            calls.append(image.shape)
            return [((10.0, 15.0, 80.0, 95.0), None, 0.9), ((0.0, 0.0, 6.0, 6.0), None, 0.9)]  # too small

        face = face_in(box, frame, find)
        self.assertEqual(len(calls), 1)
        self.assertLess(calls[0][0], 360 * 0.6)  # only the top of the box is searched
        self.assertEqual(face[2:], (80.0, 95.0))


class ItemsTest(unittest.TestCase):
    def test_bags_near_the_person_count_far_ones_dont(self):
        person = (0.4, 0.2, 0.5, 0.8)
        items = [Detection("item", "backpack", 0.6, (0.46, 0.35, 0.53, 0.5)),
                 Detection("item", "suitcase", 0.6, (0.8, 0.6, 0.9, 0.8))]
        self.assertEqual(items_with(person, items), {"backpack"})


class HeightTest(unittest.TestCase):
    def test_height_from_a_calibrated_camera(self):
        for camera_height, pitch, focal in ((3.0, 10, 800), (3.0, 25, 1000), (5.0, 40, 700), (2.5, 5, 1200)):
            camera = PinholeCamera(height=camera_height, pitch=pitch, focal=focal)
            meter = HeightMeter(camera.projector().homography, (W, H))
            self.assertAlmostEqual(meter.position[2], camera_height, delta=0.05)
            self.assertAlmostEqual(meter.focal, focal, delta=focal * 0.02)
            for x, y, height in ((0.5, 8, 1.70), (-1.5, 11, 1.55), (1.0, 7, 1.85)):
                box = camera.person_box(x, y, height)
                if box[1] < 0.01 or box[3] > 0.99:
                    continue  # out of this camera's picture
                measured = meter.height_cm(box)
                self.assertIsNotNone(measured, (pitch, x, y))
                self.assertAlmostEqual(measured, height * 100, delta=1.5, msg=(pitch, x, y))

    def test_a_little_calibration_error_moves_heights_a_little(self):
        camera = PinholeCamera(height=3.0, pitch=20)
        frame = LocalFrame(19.0, 72.8)
        ground = [(-3, 6), (3, 6), (-4, 14), (4, 14), (0, 10)]
        rng = np.random.default_rng(4)
        # Clicked a few pixels off, as a person would.
        image = [(u + rng.normal(0, 3 / W), v + rng.normal(0, 3 / H)) for u, v in (camera.image(x, y) for x, y in ground)]
        projector = GroundProjector(image, [frame.to_latlng(x, y) for x, y in ground], frame)
        measured = HeightMeter(projector.homography, (W, H)).height_cm(camera.person_box(0.5, 9, 1.70))
        self.assertAlmostEqual(measured, 170, delta=8)

    def test_no_height_when_cut_off_or_not_upright(self):
        camera = PinholeCamera()
        meter = HeightMeter(camera.projector().homography, (W, H))
        x1, y1, x2, y2 = camera.person_box(0, 8, 1.7)
        self.assertIsNone(meter.height_cm((x1, 0.0, x2, y2)))
        self.assertIsNone(meter.height_cm((x1 - 0.1, y1, x2 + 0.1, y2)))

    def test_bands(self):
        self.assertEqual(height_band([165, 166, 167, 168]), (160, 170))
        self.assertEqual(height_band([150, 170, 185, 160, 175]), (160, 180))
        self.assertIsNone(height_band([165, 166]))      # too few looks
        self.assertIsNone(height_band([90, 95, 92]))    # not a standing adult's measurement
        self.assertEqual(build_from([0.25, 0.27, 0.26]), "slim")
        self.assertEqual(build_from([0.5, 0.48, 0.52]), "broad")

    def test_text(self):
        a = Appearance(top="dark blue", bottom="black", items=["backpack"], height_cm=(160, 170))
        self.assertEqual(a.text(), "dark blue top, black bottoms, backpack, about 160–170 cm")
        self.assertEqual(Appearance().text(), "")


def painted_frame(box, top=(30, 30, 220), bottom=(100, 30, 20)):
    """A grey picture with a person-shaped box: red top, dark blue bottoms."""
    frame = np.full((H, W, 3), (90, 110, 100), dtype=np.uint8)
    x1, y1, x2, y2 = (int(box[0] * W), int(box[1] * H), int(box[2] * W), int(box[3] * H))
    middle = y1 + (y2 - y1) // 2
    frame[y1:middle, x1:x2] = top
    frame[middle:y2, x1:x2] = bottom
    return frame


class SightingKeeperTest(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.clock = [100.0]
        self.keeper = SightingKeeper("cam", self.sent.append, first_after=3.0, linger=5.0,
                                     wall_clock=lambda: 1_700_000_000.0 + self.clock[0], clock=lambda: self.clock[0])
        self.tracker = CameraTracker()

    def step(self, t, boxes, items=()):
        self.clock[0] = t
        people = [Detection("person", "Person", 0.9, b) for b in boxes]
        update = self.tracker.update(people, t, 0.2)
        frame = painted_frame(boxes[0]) if boxes else painted_frame((0, 0, 0, 0))
        self.keeper.observe(self.tracker.tracks, frame, t, list(items))
        self.keeper.update(update.confirmed, update.ended, t)
        return update

    def test_a_sighting_while_they_stay_and_a_final_one_when_they_go(self):
        box = (0.4, 0.2, 0.5, 0.8)
        bag = Detection("item", "backpack", 0.6, (0.47, 0.35, 0.53, 0.5))
        t = 100.0
        while t < 104.0:
            self.step(t, [box], [bag])
            t += 0.2
        self.assertEqual(len(self.sent), 1)
        first = self.sent[0]
        self.assertEqual((first["top"], first["bottom"], first["items"]), ("red", "dark blue", ["backpack"]))
        self.assertIsNotNone(first["crop"])
        self.assertIsNone(first["height_min_cm"])  # camera not on the map
        track_id = first["track_id"]
        self.assertEqual(self.keeper.describe([track_id])[0]["text"], "red top, dark blue bottoms, backpack")
        while t < 115.0:  # gone
            self.step(t, [])
            t += 0.2
        self.assertEqual(len(self.sent), 2)
        self.assertEqual((self.sent[1]["track_id"], self.sent[1]["first_seen"]), (track_id, first["first_seen"]))
        self.assertLess(self.sent[1]["first_seen"], self.sent[1]["last_seen"])
        self.assertEqual(self.keeper.notes, {})

    def test_one_ai_description_per_person_with_the_final_picture(self):
        t = 100.0
        while t < 104.0:
            self.step(t, [(0.4, 0.2, 0.5, 0.8)])
            t += 0.2
        self.assertIsNone(self.sent[0]["describe"])  # still in view: a clearer picture may come
        while t < 115.0:
            self.step(t, [])
            t += 0.2
        self.assertEqual([s["describe"] for s in self.sent], [None, "final"])

    def test_someone_in_an_alert_is_described_straight_away_and_only_once(self):
        t = 100.0
        while t < 101.6:
            self.step(t, [(0.4, 0.2, 0.5, 0.8)])
            t += 0.2
        track_id = self.tracker.tracks[0].id
        self.keeper.describe([track_id])  # the person event, as the worker makes it
        while t < 104.0:
            self.step(t, [(0.4, 0.2, 0.5, 0.8)])
            t += 0.2
        while t < 115.0:
            self.step(t, [])
            t += 0.2
        self.assertEqual([s["describe"] for s in self.sent], ["alert", None])

    def test_someone_walking_past_quickly_still_gets_a_sighting(self):
        t = 100.0
        while t < 101.6:
            self.step(t, [(0.4, 0.2, 0.5, 0.8)])
            t += 0.2
        self.assertEqual(self.sent, [])
        while t < 110.0:
            self.step(t, [])
            t += 0.2
        self.assertEqual(len(self.sent), 1)

    def test_a_brief_false_detection_is_forgotten_without_a_sighting(self):
        self.step(100.0, [(0.4, 0.2, 0.5, 0.8)])
        t = 100.2
        while t < 110.0:
            self.step(t, [])
            t += 0.2
        self.assertEqual(self.sent, [])
        self.assertEqual(self.keeper.notes, {})


if __name__ == "__main__":
    unittest.main()
