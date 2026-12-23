// Who each camera sees right now, from the AI engine, relayed to live viewers so the portal can
// draw boxes over the video. Passed straight through; nothing is stored.
import { can, canSeeCamera, type AuthUser } from "./auth/access.js";
import { isUuid } from "./validation.js";

export type LiveBox = { id: string; box: [number, number, number, number]; vx: number; vy: number };
// interval: seconds until the camera's next update; the portal moves boxes along for that long.
export type CameraView = { camera_id: string; people: number; tracked: boolean; aspect: number; boxes: LiveBox[]; interval: number };

const isNum = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

/** The cameras with only known fields, or null if the report is malformed. */
export function parseLiveReport(body: unknown): CameraView[] | null {
  const cameras = (body as { cameras?: unknown } | null)?.cameras;
  if (!Array.isArray(cameras) || cameras.length > 500) return null;
  const out: CameraView[] = [];
  for (const c of cameras as Record<string, unknown>[]) {
    if (!c || !isUuid(c.camera_id) || !isNum(c.people, 0, 1000) || typeof c.tracked !== "boolean" || !isNum(c.aspect, 0.1, 10)) return null;
    if (!Array.isArray(c.boxes) || c.boxes.length > 200) return null;
    if (c.interval !== undefined && !isNum(c.interval, 0.01, 60)) return null;
    const boxes: LiveBox[] = [];
    for (const b of c.boxes as Record<string, unknown>[]) {
      const box = b?.box;
      if (typeof b?.id !== "string" || b.id.length > 32 || !Array.isArray(box) || box.length !== 4
          || !box.every((v) => isNum(v, -1, 2)) || !isNum(b.vx, -100, 100) || !isNum(b.vy, -100, 100)) return null;
      boxes.push({ id: b.id, box: box as LiveBox["box"], vx: b.vx, vy: b.vy });
    }
    out.push({ camera_id: c.camera_id as string, people: c.people, tracked: c.tracked, aspect: c.aspect, boxes,
               interval: (c.interval as number | undefined) ?? 0.5 });
  }
  return out;
}

/** What one user may see: only cameras they can watch live. Null when there's nothing for them. */
export function liveViewFor(user: AuthUser, cameras: CameraView[]): { cameras: CameraView[] } | null {
  if (!can(user, "live.view")) return null;
  const visible = cameras.filter((c) => canSeeCamera(user, c.camera_id));
  return visible.length ? { cameras: visible } : null;
}
