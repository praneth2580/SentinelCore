import unittest

import cv2
import numpy as np

from sentinel_ai.detectors import Detection
from sentinel_ai.worker import SNAPSHOT_MAX_WIDTH, encode_snapshot


class EncodeSnapshotTest(unittest.TestCase):
    def test_large_frames_are_scaled_down(self):
        frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
        image = cv2.imdecode(np.frombuffer(encode_snapshot(frame), np.uint8), cv2.IMREAD_COLOR)
        self.assertEqual(image.shape[1], SNAPSHOT_MAX_WIDTH)
        self.assertEqual(image.shape[0], 720)

    def test_boxes_are_drawn_without_touching_the_original(self):
        frame = np.zeros((360, 640, 3), dtype=np.uint8)
        person = Detection(type="person", label="Person", confidence=0.9, bbox=(0.25, 0.25, 0.75, 0.75))
        image = cv2.imdecode(np.frombuffer(encode_snapshot(frame, [person]), np.uint8), cv2.IMREAD_COLOR)
        self.assertGreater(int(image[90, 320].sum()), 200, "box edge should be coloured")
        self.assertLess(int(image[180, 320].sum()), 30, "inside the box stays dark")
        self.assertEqual(int(frame.sum()), 0, "original frame unchanged")


if __name__ == "__main__":
    unittest.main()
