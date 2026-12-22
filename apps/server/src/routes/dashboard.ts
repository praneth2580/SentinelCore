import { Router } from "express";
import { can, cameraScope } from "../auth/access.js";
import { pool } from "../db.js";
import { isTimeZone } from "../notifications/validation.js";
import { getSnapshot } from "../snapshots.js";
import { storageReport } from "../storage.js";
import { postgresTimeZone } from "../time-zones.js";

// One summary of everything the signed-in user may see. Each section appears only with the rights for it.
export const dashboardRouter = Router();

const RANGES = {
  "24h": { unit: "hour", step: "1 hour", buckets: 24 },
  "7d": { unit: "day", step: "1 day", buckets: 7 },
  "30d": { unit: "day", step: "1 day", buckets: 30 },
} as const;
type Range = keyof typeof RANGES;

dashboardRouter.get("/", async (req, res) => {
  const user = req.user!;
  const range: Range = (typeof req.query.range === "string" && req.query.range in RANGES ? req.query.range : "24h") as Range;
  const tz = isTimeZone(req.query.tz) ? await postgresTimeZone(req.query.tz) : "UTC";
  const { unit, step, buckets } = RANGES[range];
  const scope = cameraScope(user);
  const events = can(user, "events.view");

  // The period: `buckets` whole hours or local days, ending with the current one; and the same length before it.
  const { rows: [period] } = await pool.query<{ start: Date; previous_start: Date }>(
    `SELECT (date_trunc($1, now() AT TIME ZONE $2) - ($3::int - 1) * $4::interval) AT TIME ZONE $2 AS start,
            (date_trunc($1, now() AT TIME ZONE $2) - (2 * $3::int - 1) * $4::interval) AT TIME ZONE $2 AS previous_start`,
    [unit, tz, buckets, step],
  );

  const cameraRows = await pool.query(
    `SELECT c.id, c.name, c.stream_path, c.enabled, c.record, c.status,
            count(e.id) FILTER (WHERE e.type = 'person' AND e.occurred_at >= $2)::int AS people,
            count(e.id) FILTER (WHERE e.type = 'motion' AND e.occurred_at >= $2)::int AS motion,
            count(e.id) FILTER (WHERE e.type = 'camera_offline' AND e.occurred_at >= $2)::int AS went_offline,
            max(e.occurred_at) FILTER (WHERE e.type IN ('person', 'motion')) AS last_activity_at,
            max(e.occurred_at) FILTER (WHERE e.type = 'camera_offline') AS last_offline_at
       FROM cameras c
       LEFT JOIN events e ON e.camera_id = c.id AND e.occurred_at >= $3
      WHERE ($1::uuid[] IS NULL OR c.id = ANY($1))
      GROUP BY c.id ORDER BY c.name`,
    [scope, period.start, period.previous_start],
  );
  const storage = user.is_administrator ? await storageReport() : null;
  const cameras = cameraRows.rows.map(({ stream_path, ...camera }) => ({
    ...camera,
    ...(events ? {} : { people: undefined, motion: undefined, last_activity_at: undefined }),
    // When the AI engine last sent a frame from this camera (kept in memory; null after a restart until it reports).
    analysed_at: getSnapshot(camera.id)?.at.toISOString() ?? null,
    recorded_bytes: storage ? storage.per_path[stream_path] ?? 0 : undefined,
  }));

  const body: Record<string, unknown> = {
    range, timezone: tz, start: period.start, previous_start: period.previous_start, cameras,
  };

  if (events) {
    const series = await pool.query(
      `WITH b AS (
         SELECT generate_series(date_trunc($1, now() AT TIME ZONE $2) - ($3::int - 1) * $4::interval,
                                date_trunc($1, now() AT TIME ZONE $2), $4::interval) AS local_start
       )
       SELECT to_char(b.local_start, 'YYYY-MM-DD"T"HH24:MI') AS start,
              count(e.id) FILTER (WHERE e.type = 'person')::int AS people,
              count(e.id) FILTER (WHERE e.type = 'motion')::int AS motion
         FROM b
         LEFT JOIN events e ON e.occurred_at >= $5
          AND date_trunc($1, e.occurred_at AT TIME ZONE $2) = b.local_start
          AND ($6::uuid[] IS NULL OR e.camera_id = ANY($6))
        GROUP BY b.local_start ORDER BY b.local_start`,
      [unit, tz, buckets, step, period.start, scope],
    );
    const totals = await pool.query(
      `SELECT count(*) FILTER (WHERE type = 'person' AND occurred_at >= $1)::int AS people,
              count(*) FILTER (WHERE type = 'motion' AND occurred_at >= $1)::int AS motion,
              count(*) FILTER (WHERE type = 'camera_offline' AND occurred_at >= $1)::int AS went_offline,
              count(*) FILTER (WHERE type = 'person' AND occurred_at < $1)::int AS previous_people,
              count(*) FILTER (WHERE type = 'motion' AND occurred_at < $1)::int AS previous_motion,
              count(*) FILTER (WHERE type = 'camera_offline' AND occurred_at < $1)::int AS previous_went_offline
         FROM events
        WHERE occurred_at >= $2 AND ($3::uuid[] IS NULL OR camera_id = ANY($3))`,
      [period.start, period.previous_start, scope],
    );
    const people = await pool.query(
      `SELECT e.id, e.camera_id, c.name AS camera_name, e.type, e.label, e.confidence, e.snapshot_path, e.occurred_at
         FROM events e LEFT JOIN cameras c ON c.id = e.camera_id
        WHERE e.type = 'person' AND e.snapshot_path IS NOT NULL
          AND ($1::uuid[] IS NULL OR e.camera_id = ANY($1))
        ORDER BY e.occurred_at DESC LIMIT 8`,
      [scope],
    );
    const alerts = await pool.query(
      `SELECT count(*) FILTER (WHERE ok)::int AS sent, count(*) FILTER (WHERE NOT ok)::int AS failed
         FROM notification_log WHERE user_id = $1 AND at >= $2`,
      [user.id, period.start],
    );
    Object.assign(body, {
      series: series.rows,
      totals: totals.rows[0],
      recent_people: people.rows,
      my_alerts: alerts.rows[0],
    });
  }

  if (user.is_administrator) {
    const [users, signIns, alerts] = await Promise.all([
      pool.query(
        `SELECT count(*) FILTER (WHERE NOT disabled AND (expires_at IS NULL OR expires_at > now()))::int AS active,
                count(*) FILTER (WHERE disabled)::int AS disabled,
                count(*) FILTER (WHERE NOT disabled AND expires_at > now() AND expires_at < now() + interval '7 days')::int AS expiring_soon,
                count(*) FILTER (WHERE NOT disabled AND expires_at <= now())::int AS expired
           FROM users`),
      pool.query(
        `SELECT count(*) FILTER (WHERE action = 'auth.login')::int AS sign_ins,
                count(*) FILTER (WHERE action IN ('auth.login_failed', 'auth.login_refused'))::int AS failed
           FROM audit_log WHERE at >= $1`, [period.start]),
      pool.query(
        `SELECT count(*) FILTER (WHERE ok)::int AS sent, count(*) FILTER (WHERE NOT ok)::int AS failed
           FROM notification_log WHERE at >= $1`, [period.start]),
    ]);
    const analysed = cameras.map((c) => c.analysed_at).filter(Boolean).sort().at(-1) ?? null;
    body.system = {
      users: users.rows[0],
      sign_ins: signIns.rows[0],
      alerts: alerts.rows[0],
      ai_seen_at: analysed,
      storage: storage && { disk: storage.disk, recordings_bytes: storage.recordings_bytes, snapshots_bytes: storage.snapshots_bytes, measured_at: storage.measured_at },
    };
  }
  res.json(body);
});
