import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { cameraScope, canSeeCamera } from "../auth/access.js";
import { pool } from "../db.js";
import { readEventSnapshot, verifySnapshotToken } from "../event-snapshots.js";
import { isUuid, parseDate } from "../validation.js";

export const eventsRouter = Router();

/** ?limit=50&camera_id=…&from=ISO&to=ISO */
eventsRouter.get("/", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 1000);
  const cameraId = isUuid(req.query.camera_id) ? req.query.camera_id : null;
  const from = parseDate(req.query.from);
  const to = parseDate(req.query.to);

  const { rows } = await pool.query(
    `SELECT e.id, e.camera_id, c.name AS camera_name, e.type, e.label, e.confidence,
            e.snapshot_path, e.metadata, e.occurred_at, e.importance,
            (r.event_id IS NOT NULL) AS alerted,
            COALESCE(NULLIF(u.full_name, ''), u.username) AS acknowledged_by_name, r.acknowledged_at
       FROM events e
       LEFT JOIN cameras c ON c.id = e.camera_id
       LEFT JOIN alert_routes r ON r.event_id = e.id
       LEFT JOIN users u ON u.id = r.acknowledged_by
      WHERE ($2::uuid IS NULL OR e.camera_id = $2)
        AND ($5::uuid[] IS NULL OR e.camera_id = ANY($5))
        AND ($3::timestamptz IS NULL OR e.occurred_at >= $3)
        AND ($4::timestamptz IS NULL OR e.occurred_at < $4)
      ORDER BY e.occurred_at DESC
      LIMIT $1`,
    [limit, cameraId, from, to, cameraScope(req.user!)],
  );
  res.json(rows);
});

async function sendSnapshot(res: Response, eventId: string, allowed: (cameraId: string | null) => boolean): Promise<void> {
  const { rows } = await pool.query<{ camera_id: string | null; snapshot_path: string | null }>(
    "SELECT camera_id, snapshot_path FROM events WHERE id = $1", [eventId],
  );
  const event = rows[0];
  const jpeg = event?.snapshot_path && allowed(event.camera_id) ? await readEventSnapshot(event.snapshot_path) : null;
  if (!jpeg) {
    res.status(404).json({ error: "no picture for this event" });
    return;
  }
  res.set({ "content-type": "image/jpeg", "cache-control": "private, max-age=86400" }).send(jpeg);
}

/**
 * The picture saved with an event, for links in phone notifications (signed, expire after 7 days).
 * Mounted before sign-in is required; without a token it falls through to the signed-in route.
 */
export async function eventSnapshotByToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { id } = req.params as { id: string };
  if (typeof req.query.t !== "string" || !isUuid(id)) return next();
  if (!verifySnapshotToken(req.query.t, id)) {
    res.status(403).json({ error: "this picture link has expired" });
    return;
  }
  await sendSnapshot(res, id, () => true);
}

eventsRouter.get("/:id/snapshot", async (req, res) => {
  if (!isUuid(req.params.id)) {
    res.status(404).json({ error: "no picture for this event" });
    return;
  }
  await sendSnapshot(res, req.params.id, (cameraId) => canSeeCamera(req.user!, cameraId));
});
