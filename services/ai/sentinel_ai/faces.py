"""Face images of one person from a recorded clip.

A user draws a box around someone on a recording or an alert's picture. The engine:
1. reads the recorded clip around that moment and finds people in it;
2. follows the chosen person through the clip, by where they move and the colours they wear;
3. looks for their face in each frame (YuNet, built into OpenCV, MIT licence) and scores it on
   size, sharpness, how directly it faces the camera, brightness and movement;
4. keeps the best real frames, which are the evidence, and lines up the good ones on one another
   and merges them into one combined image. The merge uses only real pixels (a weighted median),
   so it is steadier than one frame without inventing detail.

With no usable face (turned away, covered, too small, too dark) it says so instead of guessing.
It never makes a face from anything but face pixels.
"""

import base64
import logging
import math
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterator

import cv2
import numpy as np

from .appearance import clothing_regions
from .camera_tracking import foot, iou

log = logging.getLogger(__name__)

FACE_MODEL = "face_detection_yunet_2023mar.onnx"
FACE_FRAMES = 160          # frames looked at across the clip (about 10 a second for 16 seconds)
MIN_FACE_PX = 40           # narrower faces don't hold enough detail to be useful
DARK = 45                  # average brightness (0-255) below which a face can't be made out
BEST_FRAMES = 5
MIN_TO_COMBINE = 3
START_SEARCH_SECONDS = 1.5  # the drawn box may be a moment off the clip's own times

Box = tuple[float, float, float, float]

# Where the eyes, nose tip and mouth corners sit in a standard 112-pixel face picture
# (the left-most eye in the picture first), used to line faces up with one another.
TEMPLATE_112 = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366],
                         [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float32)


def face_model_path(models_dir: Path) -> Path | None:
    path = models_dir / FACE_MODEL
    if not hasattr(cv2, "FaceDetectorYN"):
        log.warning("this OpenCV has no face detector; face images are off")
        return None
    if not path.is_file():
        log.info("no face model at %s; face images are off (run scripts/download-models.sh face)", path)
        return None
    return path


class FaceFinder:
    """Faces with five landmarks each. One per job: the OpenCV detector isn't thread-safe."""

    def __init__(self, model_path: Path, threshold: float = 0.6) -> None:
        self._detector = cv2.FaceDetectorYN.create(str(model_path), "", (320, 320), threshold, 0.3, 20)

    def find(self, image: np.ndarray) -> list[tuple[np.ndarray, np.ndarray, float]]:
        """(x, y, w, h), 5x2 landmarks and score for each face, in the image's pixels."""
        h, w = image.shape[:2]
        if h < 16 or w < 16:
            return []
        # Small head regions are enlarged so the detector, which looks for faces of 10 or more
        # pixels in what it is given, can find small faces; coordinates are scaled back.
        scale = max(1.0, 160 / max(h, w))
        if scale > 1:
            image = cv2.resize(image, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_CUBIC)
        self._detector.setInputSize((image.shape[1], image.shape[0]))
        _, faces = self._detector.detect(image)
        if faces is None:
            return []
        out = []
        for row in faces:
            box = row[0:4] / scale
            landmarks = row[4:14].reshape(5, 2) / scale
            out.append((box.astype(np.float32), landmarks.astype(np.float32), float(row[14])))
        return out


# ---- reading the clip ----

def read_frames(path: str, step: float) -> Iterator[tuple[float, np.ndarray]]:
    """(seconds into the clip, frame), at most one every `step` seconds."""
    capture = cv2.VideoCapture(path)
    fps = capture.get(cv2.CAP_PROP_FPS) or 25.0
    index, next_at = -1, 0.0
    try:
        while capture.grab():
            index += 1
            at = capture.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
            if at <= 0 and index > 0:
                at = index / fps  # some files don't carry times
            if at + 1e-6 < next_at:
                continue
            ok, frame = capture.retrieve()
            if not ok:
                continue
            next_at = at + step
            yield at, frame
    finally:
        capture.release()


# ---- following the person ----

def colour_print(frame: np.ndarray, box: Box) -> np.ndarray | None:
    """A small colour histogram of someone's top, to tell people apart when they pass close."""
    top, _ = clothing_regions(box, frame)
    if top.size == 0 or top.shape[0] < 2 or top.shape[1] < 2:
        return None
    hsv = cv2.cvtColor(top, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [16, 8], [0, 180, 0, 256])
    return cv2.normalize(hist, hist).flatten()


@dataclass
class Seen:
    box: Box
    colours: np.ndarray | None


def follow(people: list[list[Seen]], times: list[float], start_box: Box, at: float) -> dict[int, Box]:
    """Frame index -> box of the chosen person, following them both ways from the drawn box."""
    start = None
    for i, t in enumerate(times):
        if abs(t - at) > START_SEARCH_SECONDS:
            continue
        for seen in people[i]:
            overlap = iou(seen.box, start_box)
            score = overlap - 0.1 * abs(t - at)
            if overlap >= 0.25 and (start is None or score > start[0]):
                start = (score, i, seen)
    if start is None:
        return {}
    _, first, chosen = start
    path = {first: chosen.box}
    reference = chosen.colours
    for direction in (1, -1):
        current, current_at, k = chosen.box, times[first], first + direction
        while 0 <= k < len(times):
            dt = abs(times[k] - current_at)
            if dt > 2.0:
                break  # out of sight too long to be sure it's the same person
            height = current[3] - current[1]
            best = None
            for seen in people[k]:
                h = seen.box[3] - seen.box[1]
                if not 0.6 <= h / height <= 1 / 0.6:
                    continue
                distance = math.dist(foot(seen.box), foot(current)) / ((h + height) / 2)
                if distance > 0.6 + 1.2 * dt:
                    continue
                colour = 0.5
                if reference is not None and seen.colours is not None:
                    colour = cv2.compareHist(reference, seen.colours, cv2.HISTCMP_BHATTACHARYYA)
                score = distance - 0.5 * iou(seen.box, current) + 0.8 * colour
                if best is None or score < best[0]:
                    best = (score, seen.box)
            if best is not None:
                path[k] = current = best[1]
                current_at = times[k]
            k += direction
    return path


# ---- faces and their quality ----

@dataclass
class Face:
    at: float
    crop: np.ndarray            # the face with a margin, at the camera's own resolution
    landmarks: np.ndarray       # 5x2, in the crop's pixels
    box: np.ndarray             # x, y, w, h in the crop's pixels
    width_px: float             # face width in the original frame
    score: float                # detector's confidence
    brightness: float = 0.0
    sharpness: float = 0.0
    frontal: float = 0.0
    steadiness: float = 1.0
    quality: float = 0.0
    centre: tuple[float, float] = (0.0, 0.0)  # in the frame, for movement between frames

    @property
    def usable(self) -> bool:
        return self.width_px >= MIN_FACE_PX and self.brightness >= DARK and self.frontal >= 0.25


def head_region(box: Box, frame_shape: tuple[int, ...]) -> tuple[int, int, int, int]:
    """Pixel rectangle (left, top, right, bottom) around the head and shoulders of a person box."""
    height, width = frame_shape[:2]
    x1, y1, x2, y2 = box
    w, h = x2 - x1, y2 - y1
    return (max(0, int((x1 - 0.1 * w) * width)), max(0, int((y1 - 0.08 * h) * height)),
            min(width, int((x2 + 0.1 * w) * width)), min(height, int((y1 + 0.45 * h) * height)))


def face_from(frame: np.ndarray, box: Box, at: float, finder: FaceFinder) -> tuple[Face | None, float]:
    """The person's face in this frame, if any, and the head region's brightness."""
    left, top, right, bottom = head_region(box, frame.shape)
    region = frame[top:bottom, left:right]
    if region.size == 0:
        return None, 0.0
    region_brightness = float(cv2.cvtColor(region, cv2.COLOR_BGR2GRAY).mean())
    faces = finder.find(region)
    if not faces:
        return None, region_brightness
    (fx, fy, fw, fh), landmarks, score = max(faces, key=lambda f: f[2] * f[0][2])
    # A square around the face with room for hair and chin, cut from the full frame.
    cx, cy = left + fx + fw / 2, top + fy + fh / 2
    half = max(fw, fh) * 0.9
    x0, y0 = max(0, int(cx - half)), max(0, int(cy - half))
    x1, y1 = min(frame.shape[1], int(cx + half)), min(frame.shape[0], int(cy + half))
    crop = frame[y0:y1, x0:x1].copy()
    offset = np.array([left - x0, top - y0], dtype=np.float32)
    face = Face(at=at, crop=crop, landmarks=landmarks + offset,
                box=np.array([fx + offset[0], fy + offset[1], fw, fh], dtype=np.float32),
                width_px=float(fw), score=score, centre=(cx, cy))
    rate(face)
    return face, region_brightness


def rate(face: Face) -> None:
    """Brightness, sharpness and how directly the face looks at the camera (steadiness comes later)."""
    x, y, w, h = (int(v) for v in face.box)
    pixels = face.crop[max(0, y):y + h, max(0, x):x + w]
    if pixels.size == 0:
        return
    gray = cv2.cvtColor(pixels, cv2.COLOR_BGR2GRAY)
    face.brightness = float(gray.mean())
    # Sharpness at a fixed size, so small faces aren't marked down twice.
    variance = cv2.Laplacian(cv2.resize(gray, (64, 64), interpolation=cv2.INTER_AREA), cv2.CV_64F).var()
    face.sharpness = float(np.clip((math.log10(variance + 1) - 1.0) / 1.5, 0, 1))
    right_eye, left_eye, nose = face.landmarks[0], face.landmarks[1], face.landmarks[2]
    eyes = float(np.linalg.norm(left_eye - right_eye))
    if eyes <= 0:
        return
    # A face turned aside has its nose off the middle of the eyes, and its eyes close together.
    turn = abs(nose[0] - (right_eye[0] + left_eye[0]) / 2) / eyes
    spread = eyes / max(w, 1)
    face.frontal = float(min(np.clip(1 - turn / 0.4, 0, 1), np.clip((spread - 0.2) / 0.2, 0, 1)))


def score_all(faces: list[Face]) -> None:
    """Adds steadiness (a face moving fast is blurred) and the overall quality, 0-1."""
    faces.sort(key=lambda f: f.at)
    for previous, face in zip([None] + faces[:-1], faces):
        if previous is not None and face.at > previous.at:
            speed = math.dist(face.centre, previous.centre) / max(face.width_px, 1) / (face.at - previous.at)
            face.steadiness = float(np.clip(1 - speed / 3, 0, 1))
    for face in faces:
        size = float(np.clip((face.width_px - MIN_FACE_PX) / 80, 0, 1))
        light = float(np.clip(1 - abs(face.brightness - 128) / 110, 0, 1))
        face.quality = face.score * (0.3 * size + 0.25 * face.sharpness + 0.25 * face.frontal
                                     + 0.1 * light + 0.1 * face.steadiness)
        if not face.usable:
            face.quality *= 0.3


def best_faces(faces: list[Face], count: int = BEST_FRAMES, min_gap: float = 0.4) -> list[Face]:
    """The highest-quality faces, at least `min_gap` seconds apart so they aren't near-copies."""
    chosen: list[Face] = []
    for face in sorted(faces, key=lambda f: f.quality, reverse=True):
        if all(abs(face.at - c.at) >= min_gap for c in chosen):
            chosen.append(face)
        if len(chosen) == count:
            break
    return chosen


# ---- the combined image ----

def weighted_median(stack: np.ndarray, weights: np.ndarray) -> np.ndarray:
    """Per-pixel weighted median of K images (K, H, W, C): keeps real detail, drops one-off noise."""
    order = np.argsort(stack, axis=0)
    values = np.take_along_axis(stack, order, axis=0)
    cumulative = np.cumsum(weights[order], axis=0)
    index = np.argmax(cumulative >= cumulative[-1:] / 2, axis=0)
    return np.take_along_axis(values, index[None], axis=0)[0]


def combine(faces: list[Face]) -> tuple[np.ndarray | None, int]:
    """Lines up the good faces on the best one and merges them; (image, faces used)."""
    good = [f for f in sorted(faces, key=lambda f: f.quality, reverse=True) if f.usable][:8]
    if len(good) < MIN_TO_COMBINE:
        return None, 0
    good = [f for f in good if f.quality >= good[0].quality * 0.5]
    # About the faces' own size: lining up enlarges small faces only a little, adding no detail.
    size = int(np.clip(np.median([f.width_px for f in good]) * 2.0, 96, 256)) // 8 * 8
    template = TEMPLATE_112 * (size / 112) * 0.8 + size * 0.1
    aligned, weights = [], []
    for face in good:
        matrix, _ = cv2.estimateAffinePartial2D(face.landmarks, template, method=cv2.LMEDS)
        if matrix is None:
            continue
        aligned.append(cv2.warpAffine(face.crop, matrix, (size, size), flags=cv2.INTER_CUBIC,
                                      borderMode=cv2.BORDER_REPLICATE))
        weights.append(face.quality)
    if len(aligned) < MIN_TO_COMBINE:
        return None, 0
    # Landmarks are a few pixels off; fine alignment against the best face by its whole picture.
    reference = cv2.cvtColor(aligned[0], cv2.COLOR_BGR2GRAY).astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 60, 1e-4)
    refined, kept = [aligned[0]], [weights[0]]
    for image, weight in zip(aligned[1:], weights[1:]):
        warp = np.eye(2, 3, dtype=np.float32)
        try:
            correlation, warp = cv2.findTransformECC(reference, cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32),
                                                     warp, cv2.MOTION_EUCLIDEAN, criteria, None, 5)
        except cv2.error:
            continue
        if correlation < 0.7:
            continue  # too different to be lined up reliably: leave it out
        refined.append(cv2.warpAffine(image, warp, (size, size), flags=cv2.INTER_CUBIC + cv2.WARP_INVERSE_MAP,
                                      borderMode=cv2.BORDER_REPLICATE))
        kept.append(weight)
    if len(refined) < MIN_TO_COMBINE:
        return None, 0
    merged = weighted_median(np.stack(refined).astype(np.float32), np.array(kept, dtype=np.float32))
    return np.clip(merged, 0, 255).astype(np.uint8), len(refined)


# ---- one job ----

@dataclass
class Result:
    status: str                       # done | failed
    reason: str | None = None         # no_recording | no_person | no_face | face_too_small | too_dark | few_faces | error
    frames: list[dict] = field(default_factory=list)
    combined: bytes | None = None
    combined_count: int = 0
    stats: dict = field(default_factory=dict)


def _jpeg(image: np.ndarray, quality: int = 92) -> bytes:
    ok, data = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("couldn't encode a picture")
    return data.tobytes()


def build_face_sheet(clip_path: str, box: Box, at: float, detect: Callable, finder: FaceFinder,
                     duration: float, progress: Callable[[str, int, int], None] = lambda *_: None) -> Result:
    """Everything after the clip is on disk. `detect` finds people (normalized boxes) in a frame."""
    step = max(duration / FACE_FRAMES, 0.04)
    total = int(duration / step) + 1

    # 1. Who is where, frame by frame.
    times: list[float] = []
    people: list[list[Seen]] = []
    for at_i, frame in read_frames(clip_path, step):
        times.append(at_i)
        people.append([Seen(d.bbox, colour_print(frame, d.bbox)) for d in detect(frame) if d.bbox is not None])
        progress("people", len(times), max(total, len(times)))
    if not times:
        return Result("failed", "no_recording")

    # 2. Follow the chosen person.
    path = follow(people, times, box, at)
    stats = {"frames": len(times), "person_frames": len(path)}
    if not path:
        return Result("failed", "no_person", stats=stats)

    # 3. Their face in each frame they're in.
    faces: list[Face] = []
    brightness: list[float] = []
    done = 0
    for index, (at_i, frame) in enumerate(read_frames(clip_path, step)):
        if index not in path:
            continue
        face, light = face_from(frame, path[index], at_i, finder)
        brightness.append(light)
        if face is not None:
            faces.append(face)
        done += 1
        progress("faces", done, len(path))
    score_all(faces)
    stats["face_frames"] = len(faces)
    stats["usable_faces"] = sum(f.usable for f in faces)

    progress("combining", 0, 1)
    best = best_faces(faces)
    frames = [{"at": round(f.at, 3), "quality": round(f.quality, 3), "width_px": round(f.width_px),
               "usable": f.usable, "jpeg": _jpeg(f.crop)} for f in best]
    if not any(f.usable for f in faces):
        if not faces:
            reason = "too_dark" if brightness and float(np.median(brightness)) < DARK else "no_face"
        elif all(f.width_px < MIN_FACE_PX for f in faces):
            reason = "face_too_small"
        elif all(f.brightness < DARK for f in faces):
            reason = "too_dark"
        else:
            reason = "no_face"  # only faces turned away
        return Result("failed", reason, frames=frames, stats=stats)

    combined, used = combine(faces)
    return Result("done", None if combined is not None else "few_faces", frames=frames,
                  combined=_jpeg(combined) if combined is not None else None, combined_count=used, stats=stats)


class FaceJobs(threading.Thread):
    """Takes face-image jobs from the server one at a time and sends back the result."""

    def __init__(self, backend, detect: Callable, model_path: Path, stop: threading.Event,
                 poll_seconds: float = 3.0) -> None:
        super().__init__(name="face-jobs", daemon=True)
        self._backend = backend
        self._detect = detect
        self._model_path = model_path
        self._stop = stop
        self._poll = poll_seconds

    def run(self) -> None:
        while not self._stop.is_set():
            try:
                job = self._backend.next_face_job()
            except Exception as exc:
                log.debug("can't ask for face jobs: %s", exc)
                job = None
            if job is None:
                self._stop.wait(self._poll)
                continue
            self._run(job)

    def _run(self, job: dict) -> None:
        job_id = job["id"]
        started = time.monotonic()
        last_progress = [0.0]

        def progress(stage: str, done: int, total: int) -> None:
            now = time.monotonic()
            if now - last_progress[0] >= 0.5 or done == total:
                last_progress[0] = now
                try:
                    self._backend.face_job_progress(job_id, stage, done, total)
                except Exception:
                    pass

        try:
            with tempfile.NamedTemporaryFile(suffix=".mp4") as clip:
                progress("clip", 0, 1)
                status = self._backend.face_job_clip(job_id, clip)
                clip.flush()
                if status != 200:
                    result = Result("failed", "no_recording")
                else:
                    result = build_face_sheet(clip.name, tuple(job["box"]), float(job["at_offset"]), self._detect,
                                              FaceFinder(self._model_path), float(job["duration"]), progress)
        except Exception:
            log.exception("face image job failed")
            result = Result("failed", "error")
        log.info("face image %s: %s%s in %.0f s", job_id[:8], result.status,
                 f" ({result.reason})" if result.reason else "", time.monotonic() - started)
        body = {
            "status": result.status, "reason": result.reason, "stats": result.stats,
            "combined_count": result.combined_count,
            "combined_jpeg_base64": base64.b64encode(result.combined).decode() if result.combined else None,
            "frames": [{**{k: v for k, v in f.items() if k != "jpeg"}, "jpeg_base64": base64.b64encode(f["jpeg"]).decode()}
                       for f in result.frames],
        }
        try:
            self._backend.face_job_result(job_id, body)
        except Exception as exc:
            log.warning("couldn't send the face image result: %s", exc)
