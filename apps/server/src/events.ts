import { can, canSeeCamera } from "./auth/access.js";
import { pool } from "./db.js";
import { saveEventSnapshot } from "./event-snapshots.js";
import { notifyEvent } from "./notifications/dispatch.js";
import { broadcast } from "./realtime.js";

export type NewEvent = {
  camera_id: string;
  type: string;
  label?: string | null;
  confidence?: number | null;
  metadata?: Record<string, unknown>;
  /** The frame the event was detected in. */
  snapshot?: Buffer | null;
  /** Urgent events reach people even outside their waking hours. */
  importance?: "normal" | "urgent";
};

/** Stores an event and pushes it to connected dashboards. */
export async function recordEvent(event: NewEvent) {
  const { rows } = await pool.query(
    `WITH inserted AS (
       INSERT INTO events (camera_id, type, label, confidence, metadata, importance)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *
     )
     SELECT i.id, i.camera_id, c.name AS camera_name, i.type, i.label, i.confidence, i.snapshot_path,
            i.metadata, i.occurred_at, i.importance
       FROM inserted i LEFT JOIN cameras c ON c.id = i.camera_id`,
    [event.camera_id, event.type, event.label ?? null, event.confidence ?? null, event.metadata ?? {}, event.importance ?? "normal"],
  );
  const stored = rows[0];
  if (event.snapshot) {
    try {
      stored.snapshot_path = await saveEventSnapshot(stored.id, stored.occurred_at, event.snapshot);
    } catch (err) {
      console.error("saving event snapshot:", err);
    }
  }
  broadcast("event:new", stored, (user) => can(user, "events.view") && canSeeCamera(user, stored.camera_id));
  void notifyEvent(stored, event.snapshot ?? null);
  return stored;
}
