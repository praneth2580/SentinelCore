import { Router } from "express";
import { cameraScope } from "../auth/access.js";
import { pool } from "../db.js";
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
            e.snapshot_path, e.metadata, e.occurred_at
       FROM events e
       LEFT JOIN cameras c ON c.id = e.camera_id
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
