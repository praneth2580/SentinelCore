import math
import unittest

import numpy as np

from sentinel_ai.detectors import _letterbox, _yolox_grids, decode_yolox

SIZE = 416
NUM_CLASSES = 80


def raw_with(cells):
    """Fake raw YOLOX output; cells: list of (row index, dx, dy, size_px, objectness, class_id, class_score)."""
    grids, strides = _yolox_grids(SIZE, SIZE)
    raw = np.full((grids.shape[0], 5 + NUM_CLASSES), 0.0, dtype=np.float32)
    raw[:, 4] = 0.01
    for index, dx, dy, size_px, objectness, class_id, score in cells:
        stride = strides[index, 0]
        raw[index, 0:2] = (dx, dy)
        raw[index, 2:4] = math.log(size_px / stride)
        raw[index, 4] = objectness
        raw[index, 5 + class_id] = score
    return raw, grids, strides


def row_for(grid_x, grid_y, stride=8):
    return grid_y * (SIZE // stride) + grid_x  # stride-8 cells come first


class DecodeYoloxTest(unittest.TestCase):
    def test_grid_count_matches_yolox_416(self):
        grids, strides = _yolox_grids(SIZE, SIZE)
        self.assertEqual(grids.shape, (3549, 2))
        self.assertEqual(strides.shape, (3549, 1))

    def test_decodes_a_person_box(self):
        raw, grids, strides = raw_with([(row_for(10, 20), 0.5, 0.5, 80, 0.9, 0, 0.9)])
        # Frame of 832x832 was letterboxed to 416 at ratio 0.5.
        boxes = decode_yolox(raw, grids, strides, ratio=0.5, frame_shape=(832, 832),
                             class_id=0, confidence=0.45, nms_threshold=0.45)
        self.assertEqual(len(boxes), 1)
        (x1, y1, x2, y2), score = boxes[0]
        # Centre in letterbox px: (10.5*8, 20.5*8) = (84, 164) -> frame (168, 328); size 80 -> 160.
        self.assertAlmostEqual(score, 0.81, places=3)
        np.testing.assert_allclose([x1, y1, x2, y2],
                                   [(168 - 80) / 832, (328 - 80) / 832, (168 + 80) / 832, (328 + 80) / 832], atol=1e-4)

    def test_overlapping_duplicates_are_suppressed(self):
        raw, grids, strides = raw_with([
            (row_for(10, 20), 0.5, 0.5, 80, 0.9, 0, 0.9),
            (row_for(11, 20), 0.0, 0.5, 80, 0.8, 0, 0.8),
        ])
        boxes = decode_yolox(raw, grids, strides, 1.0, (416, 416), 0, 0.45, 0.45)
        self.assertEqual(len(boxes), 1)

    def test_other_classes_and_low_scores_are_ignored(self):
        raw, grids, strides = raw_with([
            (row_for(5, 5), 0.5, 0.5, 40, 0.9, 2, 0.9),    # a car
            (row_for(30, 30), 0.5, 0.5, 40, 0.5, 0, 0.5),  # a weak person (0.25)
        ])
        self.assertEqual(decode_yolox(raw, grids, strides, 1.0, (416, 416), 0, 0.45, 0.45), [])


class LetterboxTest(unittest.TestCase):
    def test_keeps_aspect_and_pads(self):
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        image, ratio = _letterbox(frame, SIZE, SIZE)
        self.assertEqual(image.shape, (3, SIZE, SIZE))
        self.assertEqual(image.dtype, np.float32)
        self.assertAlmostEqual(ratio, SIZE / 1280)
        self.assertEqual(image[0, -1, 0], 114)   # padding below the resized frame
        self.assertEqual(image[0, 0, 0], 0)      # frame content


if __name__ == "__main__":
    unittest.main()
