import unittest

import numpy as np

from sentinel_ai.geo import GroundProjector, LocalFrame

ORIGIN = LocalFrame(12.9716, 77.5946)

# A simulated tilted camera: maps ground metres (x east, y north) to normalized image (u, v).
# Near ground (y=0) is at the bottom of the image (v=0.9); the horizon is at v=0.2.
GROUND_TO_IMAGE = np.array([[0.05, 0.05, 0.5], [0.0, 0.02, 0.9], [0.0, 0.1, 1.0]])


def to_image(x: float, y: float) -> tuple[float, float]:
    u, v, w = GROUND_TO_IMAGE @ np.array([x, y, 1.0])
    return u / w, v / w


def calibration(points_xy):
    image = [to_image(x, y) for x, y in points_xy]
    world = [ORIGIN.to_latlng(x, y) for x, y in points_xy]
    return image, world


class LocalFrameTest(unittest.TestCase):
    def test_round_trip(self):
        lat, lng = ORIGIN.to_latlng(25.0, -40.0)
        x, y = ORIGIN.to_xy(lat, lng)
        self.assertAlmostEqual(x, 25.0, places=6)
        self.assertAlmostEqual(y, -40.0, places=6)

    def test_scale(self):
        _, y = ORIGIN.to_xy(ORIGIN.lat0 + 0.0001, ORIGIN.lng0)
        self.assertAlmostEqual(y, 11.06, places=1)


class GroundProjectorTest(unittest.TestCase):
    def setUp(self):
        square = [(-5, 0), (5, 0), (5, 10), (-5, 10), (0, 5)]
        self.projector = GroundProjector(*calibration(square), ORIGIN)

    def test_calibration_error_is_near_zero(self):
        self.assertLess(self.projector.error_metres, 0.01)

    def test_projects_unseen_points_accurately(self):
        for x, y in [(1.3, 2.7), (-4.0, 8.5), (2.0, 14.0)]:
            px, py = self.projector.project(*to_image(x, y))
            self.assertAlmostEqual(px, x, places=2)
            self.assertAlmostEqual(py, y, places=2)

    def test_above_horizon_has_no_ground_position(self):
        self.assertIsNone(self.projector.project(0.5, 0.1))

    def test_far_outside_calibrated_area_is_ignored(self):
        self.assertIsNone(self.projector.project(*to_image(0, 400)))

    def test_collinear_points_are_rejected(self):
        line = [(0, 0), (1, 1), (2, 2), (3, 3)]
        with self.assertRaises(ValueError):
            GroundProjector(*calibration(line), ORIGIN)

    def test_too_few_points_are_rejected(self):
        with self.assertRaises(ValueError):
            GroundProjector(*calibration([(0, 0), (1, 0), (0, 1)]), ORIGIN)


if __name__ == "__main__":
    unittest.main()
