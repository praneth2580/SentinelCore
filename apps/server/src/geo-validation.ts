const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export const isLat = (n: unknown): n is number => finite(n) && n >= -90 && n <= 90;
export const isLng = (n: unknown): n is number => finite(n) && n >= -180 && n <= 180;

export const MIN_CALIBRATION_POINTS = 4;
export const MAX_CALIBRATION_POINTS = 20;

/** Validates matching point lists; returns an error message or null. */
export function validateCalibration(imagePoints: unknown, mapPoints: unknown): string | null {
  if (!Array.isArray(imagePoints) || !Array.isArray(mapPoints)) {
    return "image_points and map_points must be arrays";
  }
  if (imagePoints.length !== mapPoints.length) return "image_points and map_points must have the same length";
  if (imagePoints.length < MIN_CALIBRATION_POINTS || imagePoints.length > MAX_CALIBRATION_POINTS) {
    return `between ${MIN_CALIBRATION_POINTS} and ${MAX_CALIBRATION_POINTS} point pairs are required`;
  }
  for (const p of imagePoints) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every((n) => finite(n) && n >= 0 && n <= 1)) {
      return "each image point must be [u, v] with values from 0 to 1";
    }
  }
  for (const p of mapPoints) {
    if (!Array.isArray(p) || p.length !== 2 || !isLat(p[0]) || !isLng(p[1])) {
      return "each map point must be [lat, lng]";
    }
  }
  return null;
}

/** Tile URL templates must be http(s) and contain {z}, {x} and {y}. */
export function validTileUrl(value: unknown): value is string {
  if (typeof value !== "string" || !["{z}", "{x}", "{y}"].every((t) => value.includes(t))) return false;
  try {
    const url = new URL(value.replace(/\{[a-z]\}/g, "0"));
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
