"""Multi-camera people tracking on the map plane.

Anonymous, position-only: sightings from cameras with overlapping views that land
close together become one person; nothing about appearance is used or stored.
"""

import math
import secrets
from dataclasses import dataclass, field


@dataclass
class Observation:
    x: float
    y: float
    camera_id: str
    confidence: float


@dataclass
class Track:
    id: str
    x: float
    y: float
    vx: float = 0.0
    vy: float = 0.0
    hits: int = 1
    confirmed: bool = False
    created_at: float = 0.0
    updated_at: float = 0.0
    camera_ids: set[str] = field(default_factory=set)

    @property
    def speed(self) -> float:
        return math.hypot(self.vx, self.vy)

    @property
    def heading(self) -> float | None:
        """Degrees clockwise from north, or None when (nearly) standing still."""
        if self.speed < 0.3:
            return None
        return (math.degrees(math.atan2(self.vx, self.vy)) + 360) % 360


class MapTracker:
    def __init__(self, merge_radius: float = 1.5, gate: float = 2.0, confirm_hits: int = 3,
                 max_age: float = 2.5, tentative_max_age: float = 1.5, max_speed: float = 8.0,
                 alpha: float = 0.5, beta: float = 0.2) -> None:
        self.merge_radius = merge_radius        # metres: same person seen by two cameras
        self.gate = gate                        # metres: how far a track may jump between updates
        self.confirm_hits = confirm_hits        # sightings before a track is shown
        self.max_age = max_age                  # seconds without sightings before a track is dropped
        self.tentative_max_age = tentative_max_age
        self.max_speed = max_speed              # metres per second; faster is treated as noise
        self.alpha = alpha                      # position smoothing (alpha-beta filter)
        self.beta = beta                        # velocity smoothing
        self.tracks: list[Track] = []
        self._last_update: float | None = None

    @staticmethod
    def merge_cameras(observations: list[Observation], radius: float) -> list[Observation]:
        """Combines sightings from *different* cameras that are within `radius` of each other."""
        clusters: list[list[Observation]] = []
        for obs in sorted(observations, key=lambda o: -o.confidence):
            best, best_distance = None, radius
            for cluster in clusters:
                if any(o.camera_id == obs.camera_id for o in cluster):
                    continue  # One camera never sees the same person twice in one frame.
                cx = sum(o.x for o in cluster) / len(cluster)
                cy = sum(o.y for o in cluster) / len(cluster)
                distance = math.hypot(obs.x - cx, obs.y - cy)
                if distance <= best_distance:
                    best, best_distance = cluster, distance
            if best is None:
                clusters.append([obs])
            else:
                best.append(obs)

        merged = []
        for cluster in clusters:
            total = sum(o.confidence for o in cluster)
            merged.append(Observation(
                x=sum(o.x * o.confidence for o in cluster) / total,
                y=sum(o.y * o.confidence for o in cluster) / total,
                camera_id=",".join(sorted({o.camera_id for o in cluster})),
                confidence=max(o.confidence for o in cluster),
            ))
        return merged

    def update(self, observations: list[Observation], now: float) -> list[Track]:
        """Advances all tracks to `now` with these sightings; returns confirmed tracks."""
        dt = 0.0 if self._last_update is None else max(now - self._last_update, 1e-3)
        self._last_update = now
        merged = self.merge_cameras(observations, self.merge_radius)

        # Predict where each track is now.
        predicted = {id(t): (t.x + t.vx * dt, t.y + t.vy * dt) for t in self.tracks}

        # Greedy nearest-neighbour association within the gate.
        pairs = []
        for t in self.tracks:
            px, py = predicted[id(t)]
            gate = self.gate + t.speed * dt
            for i, obs in enumerate(merged):
                distance = math.hypot(obs.x - px, obs.y - py)
                if distance <= gate:
                    pairs.append((distance, t, i))
        pairs.sort(key=lambda p: p[0])
        used_tracks, used_obs = set(), set()
        for _, track, i in pairs:
            if id(track) in used_tracks or i in used_obs:
                continue
            used_tracks.add(id(track))
            used_obs.add(i)
            self._correct(track, merged[i], predicted[id(track)], now)

        # Unmatched tracks coast on their prediction.
        for t in self.tracks:
            if id(t) not in used_tracks:
                t.x, t.y = predicted[id(t)]

        # Unmatched sightings start tentative tracks.
        for i, obs in enumerate(merged):
            if i not in used_obs:
                self.tracks.append(Track(id=secrets.token_hex(4), x=obs.x, y=obs.y, created_at=now,
                                         updated_at=now, camera_ids=set(obs.camera_id.split(","))))

        self.tracks = [t for t in self.tracks if self._alive(t, now)]
        return [t for t in self.tracks if t.confirmed]

    def _correct(self, track: Track, obs: Observation, prediction: tuple[float, float], now: float) -> None:
        elapsed = max(now - track.updated_at, 1e-3)
        rx, ry = obs.x - prediction[0], obs.y - prediction[1]
        track.x = prediction[0] + self.alpha * rx
        track.y = prediction[1] + self.alpha * ry
        track.vx += self.beta * rx / elapsed
        track.vy += self.beta * ry / elapsed
        speed = track.speed
        if speed > self.max_speed:
            track.vx *= self.max_speed / speed
            track.vy *= self.max_speed / speed
        track.hits += 1
        track.updated_at = now
        track.camera_ids = set(obs.camera_id.split(","))
        if track.hits >= self.confirm_hits:
            track.confirmed = True

    def _alive(self, track: Track, now: float) -> bool:
        if not track.confirmed:
            return now - track.created_at <= self.tentative_max_age
        return now - track.updated_at <= self.max_age
