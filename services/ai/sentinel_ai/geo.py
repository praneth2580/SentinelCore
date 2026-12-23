"""Image-to-map projection.

Positions are worked in a local flat frame in metres (x east, y north) around the
site origin, which is accurate to well under a metre across a single site.
"""

import math

import cv2
import numpy as np

METRES_PER_DEGREE_LAT = 110_574.0
METRES_PER_DEGREE_LNG_AT_EQUATOR = 111_320.0


class LocalFrame:
    def __init__(self, lat0: float, lng0: float) -> None:
        self.lat0 = lat0
        self.lng0 = lng0
        self._kx = METRES_PER_DEGREE_LNG_AT_EQUATOR * math.cos(math.radians(lat0))
        self._ky = METRES_PER_DEGREE_LAT

    def to_xy(self, lat: float, lng: float) -> tuple[float, float]:
        return (lng - self.lng0) * self._kx, (lat - self.lat0) * self._ky

    def to_latlng(self, x: float, y: float) -> tuple[float, float]:
        return self.lat0 + y / self._ky, self.lng0 + x / self._kx

    def __eq__(self, other: object) -> bool:
        return isinstance(other, LocalFrame) and (self.lat0, self.lng0) == (other.lat0, other.lng0)

    def __hash__(self) -> int:
        return hash((self.lat0, self.lng0))


def _spread_out(points: np.ndarray) -> bool:
    """True if the points cover an area, rather than lying (nearly) on one line."""
    singular = np.linalg.svd(points - points.mean(axis=0), compute_uv=False)
    return singular[0] > 0 and singular[-1] / singular[0] > 0.05


class GroundProjector:
    """Maps a normalized image point where someone stands (u, v in 0..1) to metres on the map.

    Built from at least 4 calibration pairs of image points and map points.
    """

    def __init__(self, image_points, map_points, frame: LocalFrame) -> None:
        src = np.array(image_points, dtype=np.float64)
        dst = np.array([frame.to_xy(lat, lng) for lat, lng in map_points], dtype=np.float64)
        if len(src) < 4 or len(src) != len(dst):
            raise ValueError("need at least 4 matching point pairs")
        if not (_spread_out(src) and _spread_out(dst)):
            raise ValueError("calibration points must be spread out, not along one line")
        homography, _ = cv2.findHomography(src, dst, 0)
        # findHomography doesn't always fail on degenerate input, so check the result too.
        if homography is None or not np.all(np.isfinite(homography)) or np.linalg.cond(homography) > 1e12:
            raise ValueError("calibration points are degenerate (e.g. three or more in a line)")
        self._h = homography

        # Points on the ground share the sign of w with the calibration points;
        # the other sign means "above the horizon" and has no ground position.
        w = (np.hstack([src, np.ones((len(src), 1))]) @ self._h.T)[:, 2]
        self._w_sign = 1.0 if np.median(w) > 0 else -1.0

        # Ignore projections far outside the calibrated area, where errors explode.
        self._center = dst.mean(axis=0)
        self._max_distance = float(np.max(np.linalg.norm(dst - self._center, axis=1))) * 2 + 10

        projected = self._project_many(src)
        self.error_metres = float(np.mean(np.linalg.norm(projected - dst, axis=1)))

    @property
    def homography(self) -> np.ndarray:
        """Normalized picture point to metres on the ground."""
        return self._h

    def _project_many(self, points: np.ndarray) -> np.ndarray:
        homogeneous = np.hstack([points, np.ones((len(points), 1))]) @ self._h.T
        return homogeneous[:, :2] / homogeneous[:, 2:3]

    def project(self, u: float, v: float) -> tuple[float, float] | None:
        x, y, w = self._h @ np.array([u, v, 1.0])
        if w * self._w_sign <= 1e-9:
            return None
        point = np.array([x / w, y / w])
        if np.linalg.norm(point - self._center) > self._max_distance:
            return None
        return float(point[0]), float(point[1])
