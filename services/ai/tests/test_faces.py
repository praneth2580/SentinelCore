import os
import tempfile
import unittest

import cv2
import numpy as np

from sentinel_ai.detectors import Detection
from sentinel_ai.faces import (TEMPLATE_112, Face, Seen, best_faces, build_face_sheet, combine, follow, read_frames,
                               score_all, weighted_median)


def texture(size=200, seed=1):
    """A smooth random picture standing in for a face (no real person's face in tests)."""
    rng = np.random.default_rng(seed)
    noise = rng.integers(0, 255, (size // 8, size // 8, 3), dtype=np.uint8)
    return cv2.GaussianBlur(cv2.resize(noise, (size, size), interpolation=cv2.INTER_CUBIC), (5, 5), 0)


def synthetic_face(base, landmarks, angle, scale, shift, seed):
    """The base picture moved a little, with its landmarks moved the same way, plus camera noise."""
    centre = (base.shape[1] / 2, base.shape[0] / 2)
    matrix = cv2.getRotationMatrix2D(centre, angle, scale)
    matrix[:, 2] += shift
    image = cv2.warpAffine(base, matrix, (base.shape[1], base.shape[0]), borderMode=cv2.BORDER_REFLECT)
    moved = (np.hstack([landmarks, np.ones((5, 1))]) @ matrix.T).astype(np.float32)
    noise = np.random.default_rng(seed).normal(0, 6, image.shape)
    return np.clip(image + noise, 0, 255).astype(np.uint8), moved


class FollowTest(unittest.TestCase):
    def test_keeps_the_chosen_person_when_another_passes_close(self):
        red = np.array([1.0, 0.0], dtype=np.float32)
        blue = np.array([0.0, 1.0], dtype=np.float32)
        times = [i * 0.1 for i in range(40)]
        people = []
        for t in times:
            a = 0.2 + 0.015 * (t / 0.1)   # walks right
            b = 0.8 - 0.015 * (t / 0.1)   # walks left, crossing
            people.append([Seen((a - 0.04, 0.3, a + 0.04, 0.7), red), Seen((b - 0.04, 0.3, b + 0.04, 0.7), blue)])
        path = follow(people, times, (0.2 - 0.04, 0.3, 0.2 + 0.04, 0.7), at=0.0)
        self.assertEqual(len(path), 40)
        self.assertAlmostEqual(path[39][0], 0.2 + 0.015 * 39 - 0.04, places=6)

    def test_nobody_in_the_drawn_box(self):
        people = [[Seen((0.7, 0.3, 0.8, 0.7), None)] for _ in range(10)]
        self.assertEqual(follow(people, [i * 0.1 for i in range(10)], (0.1, 0.3, 0.2, 0.7), at=0.5), {})


class ChoosingTest(unittest.TestCase):
    def face(self, at, quality=0.5, width=80, centre=(0, 0)):
        f = Face(at=at, crop=np.zeros((4, 4, 3), np.uint8), landmarks=np.zeros((5, 2), np.float32),
                 box=np.zeros(4, np.float32), width_px=width, score=1.0, centre=centre)
        f.quality = quality
        return f

    def test_best_faces_are_spread_out_in_time(self):
        faces = [self.face(0.0, 0.9), self.face(0.1, 0.85), self.face(1.0, 0.8), self.face(2.0, 0.3)]
        self.assertEqual([f.at for f in best_faces(faces, count=3)], [0.0, 1.0, 2.0])

    def test_fast_moving_faces_score_lower(self):
        still = [self.face(0.0, centre=(100, 100)), self.face(0.1, centre=(101, 100))]
        moving = [self.face(0.0, centre=(100, 100)), self.face(0.1, centre=(160, 100))]
        for faces in (still, moving):
            for f in faces:
                f.brightness, f.frontal, f.sharpness = 120, 1.0, 0.8
            score_all(faces)
        self.assertGreater(still[1].quality, moving[1].quality)

    def test_weighted_median(self):
        stack = np.array([[[[10.0]]], [[[20.0]]], [[[200.0]]]])
        self.assertEqual(weighted_median(stack, np.array([1.0, 1.0, 1.0]))[0, 0, 0], 20.0)
        self.assertEqual(weighted_median(stack, np.array([1.0, 1.0, 5.0]))[0, 0, 0], 200.0)


class CombineTest(unittest.TestCase):
    def test_lines_up_and_merges_faces_from_several_frames(self):
        base = texture()
        landmarks = TEMPLATE_112 * 1.4 + 22
        faces = []
        for i, (angle, scale, shift) in enumerate([(0, 1.0, (0, 0)), (4, 1.05, (3, -2)), (-3, 0.95, (-4, 2)),
                                                   (2, 1.02, (2, 3)), (-5, 0.98, (-2, -3))]):
            image, moved = synthetic_face(base, landmarks, angle, scale, shift, seed=i)
            face = Face(at=i * 0.5, crop=image, landmarks=moved, box=np.array([20, 20, 160, 160], np.float32),
                        width_px=120, score=0.9, brightness=120, sharpness=0.8, frontal=0.9)
            face.quality = 0.9 - i * 0.05
            faces.append(face)
        combined, used = combine(faces)
        self.assertGreaterEqual(used, 4)
        size = combined.shape[0]
        template = TEMPLATE_112 * (size / 112) * 0.8 + size * 0.1
        matrix, _ = cv2.estimateAffinePartial2D(landmarks, template)
        expected = cv2.warpAffine(base, matrix, (size, size), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        margin = size // 6
        a = combined[margin:-margin, margin:-margin].astype(np.float32).ravel()
        b = expected[margin:-margin, margin:-margin].astype(np.float32).ravel()
        self.assertGreater(np.corrcoef(a, b)[0, 1], 0.9)
        # Steadier than one noisy frame.
        single = cv2.warpAffine(faces[0].crop, matrix, (size, size), flags=cv2.INTER_CUBIC,
                                borderMode=cv2.BORDER_REPLICATE)[margin:-margin, margin:-margin].astype(np.float32).ravel()
        self.assertLess(np.abs(a - b).mean(), np.abs(single - b).mean())

    def test_too_few_good_faces_means_no_combined_image(self):
        face = Face(at=0, crop=texture(), landmarks=TEMPLATE_112 + 40, box=np.array([30, 30, 120, 120], np.float32),
                    width_px=120, score=0.9, brightness=120, frontal=0.9)
        self.assertEqual(combine([face, face]), (None, 0))


class ClipTest(unittest.TestCase):
    """The whole job on a made-up clip: a coloured block walks across; faces come from a stand-in."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "clip.mp4")
        writer = cv2.VideoWriter(self.path, cv2.VideoWriter_fourcc(*"mp4v"), 10, (640, 360))
        self.face_picture = texture(64, seed=3)
        for i in range(40):
            frame = np.full((360, 640, 3), 90, np.uint8)
            x = 100 + i * 8
            frame[80:300, x:x + 80] = (30, 30, 200)
            frame[86:150, x + 8:x + 72] = self.face_picture
            writer.write(frame)
        writer.release()

    def tearDown(self):
        self.dir.cleanup()

    def detect(self, frame):
        columns = np.where((frame[200, :, 2] > 150) & (frame[200, :, 0] < 80))[0]
        if len(columns) == 0:
            return []
        return [Detection("person", "Person", 0.9, (columns[0] / 640, 80 / 360, (columns[-1] + 1) / 640, 300 / 360))]

    def test_reads_frames_at_the_step(self):
        times = [t for t, _ in read_frames(self.path, 0.25)]  # 4 s at 10 frames a second
        self.assertIn(len(times), (13, 14))
        self.assertTrue(all(0.25 <= b - a <= 0.35 for a, b in zip(times, times[1:])))

    def test_no_face_found(self):
        class NoFaces:
            def find(self, image):
                return []
        result = build_face_sheet(self.path, (100 / 640, 80 / 360, 180 / 640, 300 / 360), 0.0, self.detect, NoFaces(), 4.0)
        self.assertEqual((result.status, result.reason), ("failed", "no_face"))
        self.assertGreater(result.stats["person_frames"], 30)

    def test_drawn_box_on_nobody(self):
        result = build_face_sheet(self.path, (0.0, 0.0, 0.05, 0.05), 0.0, self.detect, None, 4.0)
        self.assertEqual((result.status, result.reason), ("failed", "no_person"))

    def test_best_frames_and_a_combined_image(self):
        class StandIn:
            """Finds the textured square in the head region, with landmarks where a face's would be."""
            def find(self, image):
                mask = (np.abs(image.astype(int) - 90).sum(axis=2) > 30) & ~((image[..., 2] > 150) & (image[..., 0] < 80))
                ys, xs = np.where(mask)
                if len(xs) < 100:
                    return []
                x, y, w, h = xs.min(), ys.min(), xs.max() - xs.min() + 1, ys.max() - ys.min() + 1
                landmarks = TEMPLATE_112 / 112 * np.array([w, h]) + np.array([x, y])
                return [(np.array([x, y, w, h], np.float32), landmarks.astype(np.float32), 0.95)]
        progress = []
        result = build_face_sheet(self.path, (100 / 640, 80 / 360, 180 / 640, 300 / 360), 0.0, self.detect, StandIn(),
                                  4.0, lambda stage, done, total: progress.append(stage))
        self.assertEqual(result.status, "done", result.reason)
        self.assertEqual(len(result.frames), 5)
        self.assertTrue(all(f["usable"] for f in result.frames))
        self.assertIsNotNone(result.combined)
        self.assertGreaterEqual(result.combined_count, 3)
        self.assertEqual([s for i, s in enumerate(progress) if i == 0 or progress[i - 1] != s],
                         ["people", "faces", "combining"])


if __name__ == "__main__":
    unittest.main()
