// Browser-side copy of the AI engine's image-to-map maths (services/ai/sentinel_ai/geo.py),
// used to preview a calibration while it's being made.

export type Point = [number, number];

const METRES_PER_DEGREE_LAT = 110_574;
const METRES_PER_DEGREE_LNG_AT_EQUATOR = 111_320;

/** Flat local frame in metres (x east, y north) around an origin. */
export class LocalFrame {
  private kx: number;
  constructor(readonly lat0: number, readonly lng0: number) {
    this.kx = METRES_PER_DEGREE_LNG_AT_EQUATOR * Math.cos((lat0 * Math.PI) / 180);
  }
  toXY([lat, lng]: Point): Point {
    return [(lng - this.lng0) * this.kx, (lat - this.lat0) * METRES_PER_DEGREE_LAT];
  }
  toLatLng([x, y]: Point): Point {
    return [this.lat0 + y / METRES_PER_DEGREE_LAT, this.lng0 + x / this.kx];
  }
}

/** True if the points cover an area rather than lying (nearly) on one line. */
export function spreadOut(points: Point[]): boolean {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of points) {
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
    sxy += (x - mx) * (y - my);
  }
  const trace = sxx + syy;
  const root = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy ** 2);
  const largest = trace / 2 + root;
  const smallest = Math.max(trace / 2 - root, 0);
  return largest > 0 && Math.sqrt(smallest / largest) > 0.05;
}

/** Similarity transform moving points to centroid 0 and mean distance √2 (Hartley normalization). */
function normalizer(points: Point[]): number[] {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  const meanDistance = points.reduce((s, [x, y]) => s + Math.hypot(x - mx, y - my), 0) / n || 1;
  const s = Math.SQRT2 / meanDistance;
  return [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
}

function multiply(a: number[], b: number[]): number[] {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return out;
}

function invertSimilarity(t: number[]): number[] {
  const s = t[0];
  return [1 / s, 0, -t[2] / s, 0, 1 / s, -t[5] / s, 0, 0, 1];
}

function apply(h: number[], [x, y]: Point): [number, number, number] {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w, w];
}

/** Solves A x = b in place (Gaussian elimination, partial pivoting). Null if singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    for (let r = col + 1; r < n; r++) {
      const f = a[r][col] / a[col][col];
      for (let c = col; c < n; c++) a[r][c] -= f * a[col][c];
      b[r] -= f * b[col];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let c = r + 1; c < n; c++) sum -= a[r][c] * x[c];
    x[r] = sum / a[r][r];
  }
  return x;
}

/** Least-squares homography mapping src to dst (4+ pairs), or null if degenerate. */
export function solveHomography(src: Point[], dst: Point[]): number[] | null {
  if (src.length < 4 || src.length !== dst.length || !spreadOut(src) || !spreadOut(dst)) return null;
  const ts = normalizer(src);
  const td = normalizer(dst);
  const ns = src.map((p) => apply(ts, p).slice(0, 2) as Point);
  const nd = dst.map((p) => apply(td, p).slice(0, 2) as Point);

  // Normal equations (AᵀA) h = Aᵀb with h33 = 1.
  const ata = Array.from({ length: 8 }, () => new Array(8).fill(0));
  const atb = new Array(8).fill(0);
  ns.forEach(([x, y], i) => {
    const [X, Y] = nd[i];
    const rows: [number[], number][] = [
      [[x, y, 1, 0, 0, 0, -X * x, -X * y], X],
      [[0, 0, 0, x, y, 1, -Y * x, -Y * y], Y],
    ];
    for (const [row, value] of rows) {
      for (let r = 0; r < 8; r++) {
        atb[r] += row[r] * value;
        for (let c = 0; c < 8; c++) ata[r][c] += row[r] * row[c];
      }
    }
  });
  const h = solve(ata, atb);
  if (!h || !h.every(Number.isFinite)) return null;
  const full = multiply(invertSimilarity(td), multiply([...h, 1], ts));
  return full.map((v) => v / full[8]);
}

export type Projector = {
  /** Normalized image point (u, v) to [lat, lng], or null if it has no ground position. */
  project: (point: Point) => Point | null;
  /** Per-pair distance in metres between each map point and where its image point lands. */
  errors: number[];
};

export function makeProjector(imagePoints: Point[], mapPoints: Point[], frame: LocalFrame): Projector | null {
  const metres = mapPoints.map((p) => frame.toXY(p));
  const h = solveHomography(imagePoints, metres);
  if (!h) return null;
  const signs = imagePoints.map((p) => Math.sign(apply(h, p)[2]));
  const sign = signs.filter((s) => s > 0).length >= signs.length / 2 ? 1 : -1;
  const errors = imagePoints.map((p, i) => {
    const [x, y] = apply(h, p);
    return Math.hypot(x - metres[i][0], y - metres[i][1]);
  });
  return {
    errors,
    project(point) {
      const [x, y, w] = apply(h, point);
      return w * sign > 1e-9 && Number.isFinite(x) && Number.isFinite(y) ? frame.toLatLng([x, y]) : null;
    },
  };
}

/** Convex hull (monotone chain), for drawing a camera's calibrated area. */
export function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (const p of [...sorted].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
