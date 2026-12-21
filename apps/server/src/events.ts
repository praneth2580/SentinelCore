import { can, canSeeCamera } from "./auth/access.js";
import { pool } from "./db.js";
import { broadcast } from "./realtime.js";

export type NewEvent = {
  camera_id: string;
  type: string;
  label?: string | null;
  confidence?: number | null;
  metadata?: Record<string, unknown>;
};

/** Stores an event and pushes it to connected dashboards. */
export async function recordEvent(event: NewEvent) {
  const { rows } = await pool.query(
    `WITH inserted AS (
       INSERT INTO events (camera_id, type, label, confidence, metadata)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *
     )
     SELECT i.id, i.camera_id, c.name AS camera_name, i.type, i.label, i.confidence, i.metadata, i.occurred_at
       FROM inserted i LEFT JOIN cameras c ON c.id = i.camera_id`,
    [event.camera_id, event.type, event.label ?? null, event.confidence ?? null, event.metadata ?? {}],
  );
  const stored = rows[0];
  broadcast("event:new", stored, (user) => can(user, "events.view") && canSeeCamera(user, stored.camera_id));
  // TODO: run notification rules (in-app, Web Push, Telegram) here.
  return stored;
}
