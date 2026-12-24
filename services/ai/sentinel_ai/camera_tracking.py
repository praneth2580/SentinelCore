"""Following people within one camera's picture, from check to check.

Each person gets a track with a stable id while they stay in view, and a short path of where
they stood (the middle of the bottom of their box). Behaviour rules (crossing a line, staying in
a zone) and appearance notes build on these tracks.

Distances are measured in the person's own box heights, so the same rules work for someone
near the camera and someone far away, and the gates widen when checks are further apart.
"""

import math
import secrets
from collections import deque
from dataclasses import dataclass, field

from .detectors import Detection

Box = tuple[float, float, float, float]  # normalized x1, y1, x2, y2


def iou(a: Box, b: Box) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def overlap(a: Box, b: Box) -> float:
    """Overlap as a share of the smaller box: 1.0 when one box sits inside the other."""
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    smaller = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]))
    return ix * iy / smaller if smaller > 0 else 0.0


CUT_OFF = 0.97  # a box reaching this far down runs off the bottom of the picture


def foot(box: Box) -> tuple[float, float]:
    """Where a person stands in the picture: the middle of the bottom edge of their box."""
    return ((box[0] + box[2]) / 2, box[3])


@dataclass
class CameraTrack:
    id: str
    box: Box
    confidence: float
    first_seen: float
    last_seen: float
    hits: int = 1
    confirmed: bool = False
    # Foot-point velocity in picture units per second.
    vx: float = 0.0
    vy: float = 0.0
    # (time, x, y) of the foot point at each sighting, newest last.
    path: deque = field(default_factory=lambda: deque(maxlen=240))
    first_box: Box | None = None  # where it was first seen

    @property
    def height(self) -> float:
        return max(self.box[3] - self.box[1], 1e-3)

    @property
    def foot(self) -> tuple[float, float]:
        return foot(self.box)

    def predicted_foot(self, now: float) -> tuple[float, float]:
        dt = max(0.0, now - self.last_seen)
        x, y = self.foot
        return x + self.vx * dt, y + self.vy * dt

    def seconds_in_view(self, now: float) -> float:
        return now - self.first_seen


@dataclass
class TrackUpdate:
    confirmed: list[CameraTrack]   # everyone being followed now
    new: list[CameraTrack]         # confirmed in this update: a person just appeared
    ended: list[CameraTrack]       # confirmed tracks that were lost in this update


class CameraTracker:
    def __init__(self, confirm_hits: int = 3, base_gate: float = 0.6, gate_per_second: float = 1.2,
                 max_speed: float = 3.0, min_lost_seconds: float = 2.0, lost_checks: float = 3.0,
                 relink_seconds: float = 30.0, relink_iou: float = 0.5,
                 alpha: float = 0.6, beta: float = 0.3, confirm_seconds: float = 0.8) -> None:
        self.confirm_hits = confirm_hits          # sightings before a track counts as a person...
        # ...spread over at least this long, so checking more often doesn't confirm brief false
        # detections sooner.
        self.confirm_seconds = confirm_seconds
        self.base_gate = base_gate                # box heights a person may move between close checks
        self.gate_per_second = gate_per_second    # ...plus this much per second between checks
        self.max_speed = max_speed                # box heights per second; faster is noise
        self.min_lost_seconds = min_lost_seconds  # keep an unseen track at least this long...
        self.lost_checks = lost_checks            # ...or this many checks, whichever is longer
        # Someone (or something) that reappears in the same place within this long, after being
        # hidden by a person walking past for example, keeps their track instead of being new.
        self.relink_seconds = relink_seconds
        self.relink_iou = relink_iou
        self.alpha = alpha                        # position smoothing
        self.beta = beta                          # velocity smoothing
        self.tracks: list[CameraTrack] = []
        self.lost: list[tuple[CameraTrack, float]] = []  # recently ended tracks and when

    def reset(self) -> None:
        self.tracks = []
        self.lost = []

    def _relink(self, track: CameraTrack, now: float) -> bool:
        """If a just-confirmed track is where a recently lost one was, continue the old one."""
        best, best_iou = None, self.relink_iou
        start = track.first_box or track.box
        for old, _ in self.lost:
            # Where it is now, or where it started (a walker moves on before being confirmed).
            share = max(iou(old.box, track.box), iou(old.box, start))
            if share >= best_iou:
                best, best_iou = old, share
        if best is None:
            # Someone still being held after their box stopped matching (sitting close to the
            # camera and leaning, say): the new track started where they were, and they haven't
            # been seen since it did. A passer-by blocking them started elsewhere, so stays apart.
            best_share = 0.0
            for old in self.tracks:
                if old is track or not old.confirmed or old.last_seen >= track.first_seen:
                    continue
                share = max(iou(old.box, start), overlap(old.box, start) - 0.3)
                if share >= 0.3 and share > best_share:
                    best, best_share = old, share
            if best is None:
                return False
            self.tracks = [t for t in self.tracks if t is not best]
        self.lost = [(o, at) for o, at in self.lost if o is not best]
        track.id = best.id
        track.first_seen = best.first_seen
        track.hits += best.hits
        path = best.path
        path.extend(track.path)
        track.path = path
        return True

    def update(self, people: list[Detection], now: float, interval: float = 0.5) -> TrackUpdate:
        """Matches this check's person boxes to tracks; `interval` is the time between checks."""
        detections = [d for d in people if d.bbox is not None]
        pairs = []
        for t in self.tracks:
            px, py = t.predicted_foot(now)
            dt = max(0.0, now - t.last_seen)
            gate = self.base_gate + self.gate_per_second * dt
            for i, d in enumerate(detections):
                if d.bbox[3] >= CUT_OFF and t.box[3] >= CUT_OFF:
                    # Cut off at the bottom (close to the camera): their feet aren't in view and
                    # the box's height changes as they lean, so compare widths and box tops.
                    w, tw = max(d.bbox[2] - d.bbox[0], 1e-3), max(t.box[2] - t.box[0], 1e-3)
                    if not 0.6 <= w / tw <= 1 / 0.6:
                        continue
                    distance = math.hypot((d.bbox[0] + d.bbox[2] - t.box[0] - t.box[2]) / 2,
                                          d.bbox[1] - t.box[1]) / ((w + tw) / 2)
                    if distance <= gate:
                        pairs.append((distance - 0.5 * iou(t.box, d.bbox), t, i))
                    continue
                h = max(d.bbox[3] - d.bbox[1], 1e-3)
                ratio = h / t.height
                if not 0.6 <= ratio <= 1 / 0.6:
                    continue  # too different in size to be the same person
                fx, fy = foot(d.bbox)
                distance = math.hypot(fx - px, fy - py) / ((h + t.height) / 2)
                if distance <= gate:
                    pairs.append((distance - 0.5 * iou(t.box, d.bbox), t, i))
        pairs.sort(key=lambda p: p[0])

        matched_tracks, matched_detections, new = set(), set(), []
        for _, track, i in pairs:
            if id(track) in matched_tracks or i in matched_detections:
                continue
            matched_tracks.add(id(track))
            matched_detections.add(i)
            was_confirmed = track.confirmed
            self._correct(track, detections[i], now)
            if track.confirmed and not was_confirmed and not self._relink(track, now):
                new.append(track)

        for i, d in enumerate(detections):
            if i not in matched_detections:
                track = CameraTrack(id=secrets.token_hex(4), box=d.bbox, confidence=d.confidence,
                                    first_seen=now, last_seen=now, confirmed=self.confirm_hits <= 1,
                                    first_box=d.bbox)
                track.path.append((now, *track.foot))
                self.tracks.append(track)
                if track.confirmed and not self._relink(track, now):
                    new.append(track)

        keep_for = max(self.min_lost_seconds, self.lost_checks * interval)
        alive, ended = [], []
        for t in self.tracks:
            if now - t.last_seen <= (keep_for if t.confirmed else max(keep_for / 2, interval * 1.5)):
                alive.append(t)
            elif t.confirmed:
                ended.append(t)
        self.tracks = alive
        self.lost = [(o, at) for o, at in self.lost if now - at <= self.relink_seconds] + [(t, now) for t in ended]
        return TrackUpdate(confirmed=[t for t in self.tracks if t.confirmed], new=new, ended=ended)

    def _correct(self, track: CameraTrack, detection: Detection, now: float) -> None:
        elapsed = max(now - track.last_seen, 1e-3)
        px, py = track.predicted_foot(now)
        fx, fy = foot(detection.bbox)
        rx, ry = fx - px, fy - py
        track.vx += self.beta * rx / elapsed
        track.vy += self.beta * ry / elapsed
        speed = math.hypot(track.vx, track.vy) / track.height
        if speed > self.max_speed:
            track.vx *= self.max_speed / speed
            track.vy *= self.max_speed / speed
        # The box follows the detection closely (sizes change as people walk); the smoothing
        # applies to where they stand.
        sx, sy = px + self.alpha * rx, py + self.alpha * ry
        x1, y1, x2, y2 = detection.bbox
        dx, dy = sx - (x1 + x2) / 2, sy - y2
        track.box = (x1 + dx, y1 + dy, x2 + dx, y2 + dy)
        track.confidence = detection.confidence
        track.last_seen = now
        track.hits += 1
        track.path.append((now, *track.foot))
        if track.hits >= self.confirm_hits and now - track.first_seen >= self.confirm_seconds:
            track.confirmed = True
