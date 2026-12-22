import { pool } from "../db.js";
import type { AlertPreferences } from "./rules.js";

// Columns returned to the owner. The Telegram link code stays server-side.
export const PREFERENCE_COLUMNS = `
  user_id, enabled, paused_until, on_person, on_motion, on_camera_offline, all_cameras,
  camera_ids::text[] AS camera_ids, schedule_enabled,
  to_char(schedule_start, 'HH24:MI') AS schedule_start, to_char(schedule_end, 'HH24:MI') AS schedule_end,
  schedule_days::int[] AS schedule_days, timezone, cooldown_minutes, push_enabled,
  telegram_enabled, telegram_chat_id, ntfy_enabled, ntfy_topic, email_enabled`;

/** The user's preferences, created with defaults the first time. */
export async function loadPreferences(userId: string): Promise<AlertPreferences> {
  await pool.query("INSERT INTO alert_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
  const { rows } = await pool.query<AlertPreferences>(`SELECT ${PREFERENCE_COLUMNS} FROM alert_preferences WHERE user_id = $1`, [userId]);
  return rows[0];
}

/** Everyone with alerts on, joined to their profile email. */
export async function loadEnabledPreferences(): Promise<(AlertPreferences & { email: string | null })[]> {
  const { rows } = await pool.query(
    `SELECT ${PREFERENCE_COLUMNS.replace(/\buser_id\b/, "p.user_id")}, u.email
       FROM alert_preferences p JOIN users u ON u.id = p.user_id
      WHERE p.enabled`,
  );
  return rows;
}
