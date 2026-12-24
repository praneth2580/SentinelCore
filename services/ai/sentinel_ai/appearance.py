"""What a person looked like, from what the camera can see: facts, not guesses about who they are.

For each person being followed, the engine notes:
- the colour of their top and of their bottoms, as plain colour names;
- bags, suitcases and umbrellas the detector sees with them;
- on cameras placed on the map, a height band ("about 160–170 cm") and a rough build.

Nothing else is noted: no skin colour, age, gender or anything that would be a guess about the
person rather than a description of what they wore and carried. A finished description is
saved as a "sighting" with one cropped picture; it never triggers an alert by itself.
"""

import math
import time
from collections import Counter
from dataclasses import dataclass, field
from typing import Callable

import cv2
import numpy as np

from .detectors import Detection

Box = tuple[float, float, float, float]

# ---- colours ----

def is_colourless(image: np.ndarray) -> bool:
    """True for a black-and-white picture (cameras switch to infrared at night): no colours to name."""
    small = cv2.resize(image, (32, 18), interpolation=cv2.INTER_AREA).astype(np.int16)
    b, g, r = small[..., 0], small[..., 1], small[..., 2]
    spread = np.maximum(np.maximum(abs(b - g), abs(g - r)), abs(b - r))
    return float(np.mean(spread)) < 6.0


def name_colour(bgr: tuple[float, float, float]) -> str:
    """A plain name for one colour, as a person would say it about clothes."""
    pixel = np.uint8([[[min(255, max(0, round(c))) for c in bgr]]])
    h, s, v = (int(x) for x in cv2.cvtColor(pixel, cv2.COLOR_BGR2HSV)[0, 0])
    hue = h * 2  # degrees
    if v < 50:
        return "black"
    if s < 40 or (s < 60 and v < 90):
        # Black clothes under room lights reach about 90 (of 255) to a camera.
        if v >= 185:
            return "white"
        return "grey" if v >= 125 else "dark grey" if v >= 92 else "black"
    if 15 <= hue < 50 and s < 110 and v >= 150:
        return "beige"
    if hue < 15 or hue >= 340:
        return "red" if v >= 135 else "dark red"
    if hue < 40:
        return "orange" if v >= 170 and s >= 130 else "brown"
    if hue < 70:
        return "yellow" if v >= 140 else "brown"
    if hue < 165:
        return "green" if v >= 110 else "dark green"
    if hue < 195:
        return "teal"
    if hue < 255:
        return "blue" if v >= 130 else "dark blue"
    if hue < 290:
        return "purple"
    return "pink"


COLOUR_NAMES = ("black", "dark grey", "grey", "white", "beige", "brown", "red", "dark red", "orange",
                "yellow", "green", "dark green", "teal", "blue", "dark blue", "purple", "pink")


def dominant_colour(region: np.ndarray) -> tuple[float, float, float] | None:
    """The colour covering most of a picture region (BGR), ignoring smaller patches and prints."""
    if region.size == 0 or region.shape[0] < 4 or region.shape[1] < 4:
        return None
    small = cv2.resize(region, (16, 16), interpolation=cv2.INTER_AREA).reshape(-1, 3).astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 10, 1.0)
    _, labels, centres = cv2.kmeans(small, 3, None, criteria, 1, cv2.KMEANS_PP_CENTERS)
    largest = np.bincount(labels.flatten(), minlength=3).argmax()
    return tuple(float(c) for c in centres[largest])


NOTHING = np.empty((0, 0, 3), np.uint8)
CUT_OFF = 0.97  # a box reaching this far down runs off the bottom of the picture


def clothing_regions(box: Box, frame: np.ndarray, face: tuple[float, float, float, float] | None = None
                     ) -> tuple[np.ndarray, np.ndarray]:
    """The middle of the chest and of the legs, away from arms, background and the head.

    Where they are depends on how much of the person is in view. With their face found
    (x, y, w, h in pixels) the chest is just below the chin. A tall box is a whole standing
    figure. A shorter one is head and shoulders only (sitting close to the camera, or behind a
    desk), so the chest is lower in the box and the legs, out of view, aren't described.
    """
    height, width = frame.shape[:2]
    x1, y1, x2, y2 = box
    px1, py1, px2, py2 = x1 * width, y1 * height, x2 * width, y2 * height
    bw, bh = px2 - px1, py2 - py1

    def region(left: float, top: float, right: float, bottom: float) -> np.ndarray:
        left, top = max(int(left), int(px1), 0), max(int(top), int(py1), 0)
        right, bottom = min(int(right), int(px2), width), min(int(bottom), int(py2), height)
        if right - left < 4 or bottom - top < 4:
            return NOTHING
        return frame[top:bottom, left:right]

    if face is not None:
        fx, fy, fw, fh = face
        chin, middle = fy + fh, fx + fw / 2
        top = region(middle - 0.9 * fw, chin + 0.5 * fh, middle + 0.9 * fw, chin + 2.0 * fh)
        # The legs start about three face heights below the chin.
        legs_in_view = py2 >= chin + 5.5 * fh and y2 < CUT_OFF or py2 >= chin + 7 * fh
        bottom = region(middle - 0.7 * fw, chin + 4.0 * fh, middle + 0.7 * fw, chin + 5.5 * fh) \
            if legs_in_view else NOTHING
        return top, bottom

    left, right = px1 + 0.3 * bw, px2 - 0.3 * bw
    if bh >= 1.8 * bw:  # a whole figure (or cut off at the knees)
        return (region(left, py1 + 0.2 * bh, right, py1 + 0.45 * bh),
                region(left, py1 + 0.58 * bh, right, py1 + 0.85 * bh))
    # Head and shoulders: the head is roughly a third as tall as the shoulders are wide.
    return region(left, py1 + 0.5 * bw, right, py1 + 0.95 * bw), NOTHING


def face_in(box: Box, frame: np.ndarray, find_faces: Callable) -> tuple[float, float, float, float] | None:
    """The person's face (x, y, w, h in the frame's pixels), looked for in the top of their box."""
    height, width = frame.shape[:2]
    x1, y1, x2, y2 = box
    bw, bh = x2 - x1, y2 - y1
    left, top = max(0, int((x1 - 0.1 * bw) * width)), max(0, int((y1 - 0.05 * bh) * height))
    right, bottom = min(width, int((x2 + 0.1 * bw) * width)), min(height, int((y1 + 0.55 * bh) * height))
    if right - left < 16 or bottom - top < 16:
        return None
    best = None
    for (fx, fy, fw, fh), _landmarks, _score in find_faces(frame[top:bottom, left:right]):
        middle = (left + fx + fw / 2) / width
        if fw < 14 or not x1 <= middle <= x2:
            continue
        if best is None or fw > best[2]:
            best = (left + float(fx), top + float(fy), float(fw), float(fh))
    return best


# ---- carried items ----

def items_with(person: Box, items: list[Detection]) -> set[str]:
    """Carried items whose middle lies within (a little around) this person's box."""
    x1, y1, x2, y2 = person
    w, h = x2 - x1, y2 - y1
    found = set()
    for item in items:
        if item.bbox is None:
            continue
        ix1, iy1, ix2, iy2 = item.bbox
        cx, cy = (ix1 + ix2) / 2, (iy1 + iy2) / 2
        # Umbrellas are held above the head, bags beside the body.
        if x1 - 0.25 * w <= cx <= x2 + 0.25 * w and y1 - 0.35 * h <= cy <= y2 \
                and (ix2 - ix1) * (iy2 - iy1) < 0.8 * w * h:
            found.add(item.label)
    return found


# ---- height and build ----

class HeightMeter:
    """Measures standing people on a camera placed on the map.

    The map calibration ties the ground in the picture to metres. Assuming an ordinary camera
    (square pixels, the picture's middle on the lens axis), that is enough to work out where the
    camera is and how it is pointed: its height above the ground and its focal length. A person's
    height is then where the line from the camera through the top of their head passes above the
    spot where they stand.
    """

    def __init__(self, homography: np.ndarray, frame_size: tuple[int, int]) -> None:
        width, height = frame_size
        cx, cy = width / 2, height / 2
        # Ground (metres) to picture pixels.
        g = np.diag([width, height, 1.0]) @ np.linalg.inv(homography)
        g1, g2, g3 = g[:, 0], g[:, 1], g[:, 2]
        p1 = np.array([g1[0] - cx * g1[2], g1[1] - cy * g1[2]])
        p2 = np.array([g2[0] - cx * g2[2], g2[1] - cy * g2[2]])
        # The ground's two directions must come out at right angles and the same length in the
        # camera: two equations for the focal length, solved together.
        a = np.array([g1[2] * g2[2], g2[2] ** 2 - g1[2] ** 2])
        b = np.array([-(p1 @ p2), p1 @ p1 - p2 @ p2])
        f2 = float(a @ b / (a @ a)) if a @ a > 1e-18 else -1.0
        if not (0.2 * width) ** 2 < f2 < (10 * width) ** 2:
            raise ValueError("the calibration doesn't fit an ordinary camera")
        self.focal = math.sqrt(f2)
        k_inv = np.linalg.inv(np.array([[self.focal, 0, cx], [0, self.focal, cy], [0, 0, 1.0]]))
        r1, r2, t = k_inv @ g1, k_inv @ g2, k_inv @ g3
        scale = 2 / (np.linalg.norm(r1) + np.linalg.norm(r2))
        r1, r2, t = r1 * scale, r2 * scale, t * scale
        if t[2] < 0:  # the ground is in front of the camera
            r1, r2, t = -r1, -r2, -t
        r3 = np.cross(r1, r2)
        if -(r3 @ t) < 0:  # up is the side the camera is on
            r3 = -r3
        u, _, vt = np.linalg.svd(np.column_stack([r1, r2, r3]))
        self._rotation = u @ vt if np.linalg.det(u @ vt) * np.linalg.det(np.column_stack([r1, r2, r3])) > 0 \
            else np.column_stack([r1, r2, r3])
        self._k_inv = k_inv
        self.position = -self._rotation.T @ t
        self._ground = homography
        self._size = frame_size
        if not 1.0 <= self.position[2] <= 40.0:
            raise ValueError("the calibration puts the camera at an unlikely height")

    def _ray(self, u: float, v: float) -> np.ndarray:
        return self._rotation.T @ self._k_inv @ np.array([u * self._size[0], v * self._size[1], 1.0])

    def height_cm(self, box: Box) -> float | None:
        """Height of a standing person, or None when it can't be told from this box."""
        width_px, height_px = self._size
        x1, y1, x2, y2 = box
        if y1 < 0.01 or y2 > 0.99 or x1 < 0.005 or x2 > 0.995:
            return None  # cut off by the edge of the picture
        box_w, box_h = (x2 - x1) * width_px, (y2 - y1) * height_px
        if box_h < 40 or box_h < 1.8 * box_w:
            return None  # too small, or not standing upright (sitting, bending, lying)
        u = (x1 + x2) / 2
        x, y, w = self._ground @ np.array([u, y2, 1.0])
        if abs(w) < 1e-12:
            return None
        foot = np.array([x / w, y / w, 0.0])
        ray = self._ray(u, y1)
        # Where the head's line of sight passes closest to the upright line through their feet.
        system = np.column_stack([ray, -np.array([0.0, 0.0, 1.0])])
        (distance, height), *_ = np.linalg.lstsq(system, foot - self.position, rcond=None)
        if distance <= 0:
            return None
        return float(height * 100)


def height_band(heights: list[float]) -> tuple[int, int] | None:
    """A 10 cm band around the typical measurement (20 cm when they disagree), or None."""
    if len(heights) < 3:
        return None
    middle = float(np.median(heights))
    q1, q3 = np.percentile(heights, [25, 75])
    if not 120 <= middle <= 210:
        return None
    if q3 - q1 > 12:
        low = int(round(middle / 10) * 10) - 10
        return low, low + 20
    low = int(middle // 10 * 10)
    return low, low + 10


def build_from(ratios: list[float]) -> str | None:
    """Slim, medium or broad from how wide a standing person's box is against its height."""
    if len(ratios) < 3:
        return None
    ratio = float(np.median(ratios))
    return "slim" if ratio < 0.3 else "medium" if ratio < 0.44 else "broad"


# ---- one description ----

@dataclass
class Appearance:
    top: str | None = None
    bottom: str | None = None
    items: list[str] = field(default_factory=list)
    height_cm: tuple[int, int] | None = None
    build: str | None = None
    colourless: bool = False  # a black-and-white (night) picture, so no colours

    def as_dict(self) -> dict:
        return {"top": self.top, "bottom": self.bottom, "items": self.items,
                "height_min_cm": self.height_cm[0] if self.height_cm else None,
                "height_max_cm": self.height_cm[1] if self.height_cm else None,
                "build": self.build, "colourless": self.colourless}

    def text(self) -> str:
        """Such as "dark blue top, black bottoms, backpack, about 160–170 cm"."""
        parts = []
        if self.top:
            parts.append(f"{self.top} top")
        if self.bottom:
            parts.append(f"{self.bottom} bottoms")
        parts += self.items
        if self.height_cm:
            parts.append(f"about {self.height_cm[0]}–{self.height_cm[1]} cm")
        if self.build:
            parts.append(f"{self.build} build")
        return ", ".join(parts)


@dataclass
class _Sample:
    at: float
    top: str | None
    bottom: str | None
    items: frozenset
    colourless: bool


def _vote(values: list[str | None]) -> str | None:
    named = [v for v in values if v]
    if not named:
        return None
    name, count = Counter(named).most_common(1)[0]
    return name if count >= max(2, len(named) * 0.4) else None


class PersonNotes:
    """Everything noted about one followed person so far."""

    def __init__(self, max_samples: int = 24) -> None:
        self.samples: list[_Sample] = []
        self.heights: list[float] = []
        self.ratios: list[float] = []
        self.max_samples = max_samples
        self.last_at = -1e9
        self.best_score = 0.0
        self.crop: bytes | None = None
        self.crop_legs = True  # whether the picture shows their legs (a whole figure, not cut off)

    def describe(self) -> Appearance:
        samples = self.samples
        colourless = bool(samples) and sum(s.colourless for s in samples) > len(samples) / 2
        coloured = [s for s in samples if not s.colourless]
        item_counts = Counter(item for s in samples for item in s.items)
        # A bag seen in at least a third of the looks (and twice), not a one-off.
        items = sorted(i for i, n in item_counts.items() if n >= max(2, len(samples) / 3))
        return Appearance(
            top=_vote([s.top for s in coloured]) if not colourless else None,
            bottom=_vote([s.bottom for s in coloured]) if not colourless else None,
            items=items,
            height_cm=height_band(self.heights),
            build=build_from(self.ratios) if self.heights else None,
            colourless=colourless,
        )


CROP_MAX_HEIGHT = 320


def crop_person(frame: np.ndarray, box: Box) -> bytes | None:
    """A JPEG of the person with a little margin, at most CROP_MAX_HEIGHT pixels tall."""
    height, width = frame.shape[:2]
    x1, y1, x2, y2 = box
    mx, my = (x2 - x1) * 0.12, (y2 - y1) * 0.06
    left, top = max(0, int((x1 - mx) * width)), max(0, int((y1 - my) * height))
    right, bottom = min(width, int((x2 + mx) * width)), min(height, int((y2 + my) * height))
    if right - left < 8 or bottom - top < 16:
        return None
    crop = frame[top:bottom, left:right]
    if crop.shape[0] > CROP_MAX_HEIGHT:
        crop = cv2.resize(crop, (max(1, int(crop.shape[1] * CROP_MAX_HEIGHT / crop.shape[0])), CROP_MAX_HEIGHT),
                          interpolation=cv2.INTER_AREA)
    ok, jpeg = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return jpeg.tobytes() if ok else None


class SightingKeeper:
    """Notes on every person one camera follows, sent as sightings while they stay and when they go.

    A sighting is sent once someone has been in view `first_after` seconds, and again with the
    final description after they've been gone `linger` seconds (a person hidden for a moment
    keeps their track, so their sighting isn't split in two).
    """

    def __init__(self, camera_id: str, send: Callable[[dict], None], sample_every: float = 0.3,
                 first_after: float = 3.0, linger: float = 32.0,
                 wall_clock: Callable[[], float] = time.time, clock: Callable[[], float] = time.monotonic) -> None:
        self.camera_id = camera_id
        self._send = send
        self._sample_every = sample_every
        self._first_after = first_after
        self._linger = linger
        self._wall = wall_clock
        self._clock = clock
        self.notes: dict[str, PersonNotes] = {}
        self._first_seen: dict[str, float] = {}
        self._first_wall: dict[str, float] = {}
        self._last_seen: dict[str, float] = {}
        self._sent: set[str] = set()
        self._gone: dict[str, float] = {}  # track id -> when it was lost
        self._alerted: set[str] = set()     # people in an alert: their description is asked for early
        self._described: set[str] = set()   # people whose picture has gone to be described

    def _wall_time(self, at: float) -> float:
        return self._wall() - (self._clock() - at)

    def observe(self, tracks, frame: np.ndarray, now: float, items: list[Detection],
                meter: HeightMeter | None = None, find_faces: Callable | None = None) -> None:
        """Takes a look at everyone seen in this check (tracks updated at `now`).

        find_faces (optional) finds faces in a picture, to place the chest precisely.
        """
        colourless = is_colourless(frame)
        frame_size = (frame.shape[1], frame.shape[0])
        for track in tracks:
            if track.last_seen != now:
                continue  # not seen in this check
            self._gone.pop(track.id, None)
            notes = self.notes.setdefault(track.id, PersonNotes())
            if track.id not in self._first_seen:
                # Kept as a clock time once, so every report of this person names the same start.
                self._first_seen[track.id] = track.first_seen
                self._first_wall[track.id] = round(self._wall_time(track.first_seen), 3)
            self._last_seen[track.id] = now
            if now - notes.last_at < self._sample_every or len(notes.samples) >= notes.max_samples:
                continue
            notes.last_at = now
            top, bottom = (None, None)
            if not colourless:
                face = face_in(track.box, frame, find_faces) if find_faces else None
                top_region, bottom_region = clothing_regions(track.box, frame, face)
                top_bgr, bottom_bgr = dominant_colour(top_region), dominant_colour(bottom_region)
                top = name_colour(top_bgr) if top_bgr else None
                bottom = name_colour(bottom_bgr) if bottom_bgr else None
            notes.samples.append(_Sample(now, top, bottom, frozenset(items_with(track.box, items)), colourless))
            if meter is not None:
                height = meter.height_cm(track.box)
                if height is not None:
                    notes.heights.append(height)
                    x1, y1, x2, y2 = track.box
                    notes.ratios.append((x2 - x1) * frame_size[0] / ((y2 - y1) * frame_size[1]))
            # The clearest picture: the largest, fully visible view of them.
            x1, y1, x2, y2 = track.box
            whole = y1 > 0.01 and y2 < 0.99
            score = (x2 - x1) * (y2 - y1) * track.confidence * (1.0 if whole else 0.4)
            if score > notes.best_score:
                crop = crop_person(frame, track.box)
                if crop:
                    notes.best_score, notes.crop = score, crop
                    bw, bh = (x2 - x1) * frame_size[0], (y2 - y1) * frame_size[1]
                    notes.crop_legs = y2 < CUT_OFF and bh >= 1.8 * bw

    def update(self, confirmed, ended, now: float) -> None:
        """After a check: sends sightings that are due and forgets people gone for good."""
        confirmed_ids = {t.id for t in confirmed}
        for track in ended:
            self._gone.setdefault(track.id, now)
        for track in confirmed:
            # Only while they're actually in view (a lost track coasts for a moment before ending).
            if track.id not in self._sent and self._last_seen.get(track.id) == now \
                    and now - self._first_seen.get(track.id, now) >= self._first_after:
                self._report(track.id)
        for track_id, gone_at in list(self._gone.items()):
            if now - gone_at >= self._linger:
                self._report(track_id, final=True)  # someone who walked past quickly gets a sighting too
                self._forget(track_id)
        # Notes on brief detections that never became a person (or were merged into an earlier one).
        for track_id in list(self.notes):
            if track_id not in confirmed_ids and track_id not in self._gone \
                    and now - self._last_seen.get(track_id, now) > self._linger:
                self._forget(track_id)

    def flush(self) -> None:
        """The camera is stopping: send the final description of everyone already reported."""
        for track_id in list(self.notes):
            if track_id in self._sent or track_id in self._gone:
                self._report(track_id, final=True)
            self._forget(track_id)

    def describe(self, track_ids) -> list[dict]:
        """Descriptions of these people so far, for an event about them (so they're in an alert)."""
        out = []
        for track_id in track_ids:
            self._alerted.add(track_id)
            notes = self.notes.get(track_id)
            if notes is None:
                continue
            appearance = notes.describe()
            if appearance.text():
                out.append({"track_id": track_id, **appearance.as_dict(), "text": appearance.text()})
        return out

    def _report(self, track_id: str, final: bool = False) -> None:
        notes = self.notes.get(track_id)
        if notes is None or not notes.samples:
            return
        appearance = notes.describe()
        self._sent.add(track_id)
        # One AI description per person: with the clearest picture once they've gone, or straight
        # away for someone in an alert.
        alert = track_id in self._alerted
        describe = notes.crop is not None and track_id not in self._described and (final or alert)
        if describe:
            self._described.add(track_id)
        self._send({
            "camera_id": self.camera_id,
            "track_id": track_id,
            "first_seen": self._first_wall[track_id],
            "last_seen": self._wall_time(self._last_seen[track_id]),
            **appearance.as_dict(),
            "crop": notes.crop,
            "describe": ("alert" if alert else "final") if describe else None,
            "legs_visible": notes.crop_legs,
        })

    def _forget(self, track_id: str) -> None:
        for store in (self.notes, self._first_seen, self._first_wall, self._last_seen, self._gone):
            store.pop(track_id, None)
        for done in (self._sent, self._alerted, self._described):
            done.discard(track_id)
