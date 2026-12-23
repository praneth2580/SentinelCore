// Runs each new event past everyone's alert rules and sends the alerts.
//
// Who is told, and when:
//  - People who would get the alert and are nearby (and awake, unless it's urgent) are told
//    first. If nobody says "I'm on it" within the Administrator's wait, everyone else is told.
//  - Someone outside their waking hours has the alert held, and gets one summary when their
//    waking hours start. Urgent alerts still reach them, unless they chose to hold those too.
import { audit } from "../audit.js";
import { can, canSeeCamera, loadActiveUser, loadActiveUsers, type AuthUser } from "../auth/access.js";
import { pool } from "../db.js";
import { createSnapshotToken, readEventSnapshot } from "../event-snapshots.js";
import { broadcast } from "../realtime.js";
import { sendEmail, sendNtfy, sendPush, sendTelegram, type Channel, type Delivery } from "./channels.js";
import { composeMessage, composeSummary, testMessage, type MessageNote } from "./message.js";
import { loadEnabledPreferences, loadPreferences } from "./preferences.js";
import { Cooldowns, deliveryFor, isAwake, shouldAlert, splitRecipients, type AlertPreferences, type Importance } from "./rules.js";
import { loadSettings, type NotificationSettings } from "./settings.js";

const cooldowns = new Cooldowns();

export type StoredEvent = {
  id: string;
  camera_id: string | null;
  camera_name: string | null;
  type: string;
  label: string | null;
  occurred_at: string | Date;
  snapshot_path: string | null;
  importance?: Importance;
  metadata?: Record<string, unknown> | null;
};

type Recipient = { prefs: AlertPreferences & { email: string | null }; user: AuthUser };

function enabledChannels(prefs: AlertPreferences): Channel[] {
  const channels: Channel[] = [];
  if (prefs.push_enabled) channels.push("push");
  if (prefs.telegram_enabled) channels.push("telegram");
  if (prefs.ntfy_enabled) channels.push("ntfy");
  if (prefs.email_enabled) channels.push("email");
  return channels;
}

async function send(channel: Channel, settings: NotificationSettings, prefs: AlertPreferences & { email: string | null },
                    delivery: Delivery): Promise<void> {
  switch (channel) {
    case "push": return sendPush(settings, prefs.user_id, delivery);
    case "telegram": return sendTelegram(settings, prefs.telegram_chat_id, delivery);
    case "ntfy": return sendNtfy(settings, prefs.ntfy_topic, delivery);
    case "email": return sendEmail(settings, prefs.email, delivery);
  }
}

async function deliver(channel: Channel, settings: NotificationSettings, prefs: AlertPreferences & { email: string | null },
                       delivery: Delivery): Promise<{ channel: Channel; ok: boolean; error: string | null }> {
  let error: string | null = null;
  try {
    await send(channel, settings, prefs, delivery);
  } catch (err) {
    error = ((err as Error).message || "failed").slice(0, 500);
  }
  await pool.query(
    "INSERT INTO notification_log (user_id, event_id, channel, ok, error) VALUES ($1, $2, $3, $4, $5)",
    [prefs.user_id, delivery.eventId, channel, error === null, error],
  ).catch((err) => console.error("notification log:", err));
  return { channel, ok: error === null, error };
}

/** Everyone who would be told about this event, ignoring timing: rights, choices, channels. */
async function eligibleFor(event: StoredEvent, at: Date): Promise<Recipient[]> {
  const candidates = await loadEnabledPreferences();
  if (candidates.length === 0) return [];
  const users = new Map((await loadActiveUsers(candidates.map((c) => c.user_id))).map((u) => [u.id, u]));
  const out: Recipient[] = [];
  for (const prefs of candidates) {
    const user = users.get(prefs.user_id);
    if (user && shouldAlert(user, prefs, event, at) && enabledChannels(prefs).length > 0) out.push({ prefs, user });
  }
  return out;
}

/**
 * Tells one person about an event now, or holds it for their morning summary. Returns whether
 * they were told or it was held (and so counts as told), or nothing happened (cooldown).
 */
async function tell(r: Recipient, event: StoredEvent, settings: NotificationSettings, snapshot: Buffer | null,
                    note: MessageNote | null, now: Date): Promise<boolean> {
  if (deliveryFor(r.prefs, event.importance ?? "normal", now) === "hold") {
    await pool.query("INSERT INTO held_alerts (user_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [r.prefs.user_id, event.id]);
    return true;
  }
  if (!cooldowns.take(r.prefs.user_id, event, r.prefs.cooldown_minutes, now.getTime())) return false;
  const delivery: Delivery = {
    message: composeMessage(event, r.prefs.timezone, settings.portal_url, note),
    snapshot,
    snapshotPath: event.snapshot_path ? `/api/events/${event.id}/snapshot?t=${createSnapshotToken(event.id)}` : null,
    eventId: event.id,
    ackable: true,
  };
  await Promise.all(enabledChannels(r.prefs).map((channel) => deliver(channel, settings, r.prefs, delivery)));
  return true;
}

/** Sends alerts for a stored event. Never throws; failures are logged per user and channel. */
export async function notifyEvent(event: StoredEvent, snapshot: Buffer | null): Promise<void> {
  try {
    const now = new Date();
    const eligible = await eligibleFor(event, new Date(event.occurred_at));
    if (eligible.length === 0) return;
    const settings = await loadSettings();
    const importance = event.importance ?? "normal";
    const { first, later } = splitRecipients(eligible, importance, now, settings.escalate_after_minutes);
    const note: MessageNote | null = later.length ? "nearby_first" : null;
    const told = await Promise.all(first.map((r) => tell(r, event, settings, snapshot, note, now)));
    const toldIds = first.filter((_, i) => told[i]).map((r) => r.prefs.user_id);
    if (toldIds.length === 0 && later.length === 0) return;
    await pool.query(
      `INSERT INTO alert_routes (event_id, told, escalate_at)
       VALUES ($1, $2, CASE WHEN $3 THEN now() + make_interval(mins => $4) END)
       ON CONFLICT (event_id) DO NOTHING`,
      [event.id, toldIds, later.length > 0, settings.escalate_after_minutes],
    );
    // The portal offers "I'm on it" on alerted events.
    broadcast("alert:new", { event_id: event.id }, (u) => can(u, "events.view") && canSeeCamera(u, event.camera_id));
  } catch (err) {
    console.error("alerts:", err);
  }
}

const EVENT_COLUMNS = `e.id, e.camera_id, c.name AS camera_name, e.type, e.label, e.occurred_at, e.snapshot_path, e.importance, e.metadata`;

/** Tells everyone else about alerts nobody took on within the wait. Runs every few seconds. */
export async function escalateDue(): Promise<void> {
  // Claiming the rows first means two runs can't both send.
  const { rows: due } = await pool.query<{ event_id: string; told: string[] }>(
    `UPDATE alert_routes SET escalate_at = NULL, escalated_at = now()
      WHERE escalate_at <= now() AND acknowledged_at IS NULL
      RETURNING event_id, told::text[] AS told`);
  if (due.length === 0) return;
  const settings = await loadSettings();
  for (const route of due) {
    try {
      const { rows } = await pool.query<StoredEvent>(
        `SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN cameras c ON c.id = e.camera_id WHERE e.id = $1`, [route.event_id]);
      const event = rows[0];
      if (!event) continue;
      const now = new Date();
      const rest = (await eligibleFor(event, new Date(event.occurred_at))).filter((r) => !route.told.includes(r.prefs.user_id));
      if (rest.length === 0) continue;
      const snapshot = event.snapshot_path ? await readEventSnapshot(event.snapshot_path) : null;
      const told = await Promise.all(rest.map((r) => tell(r, event, settings, snapshot, "nobody_yet", now)));
      await pool.query("UPDATE alert_routes SET told = told || $2::uuid[] WHERE event_id = $1",
        [event.id, rest.filter((_, i) => told[i]).map((r) => r.prefs.user_id)]);
    } catch (err) {
      console.error("alerts (telling everyone):", err);
    }
  }
}

/** One message per person whose waking hours have started, with what was held for them. */
export async function sendSummaries(now = new Date()): Promise<void> {
  const { rows: waiting } = await pool.query<{ user_id: string }>("SELECT DISTINCT user_id FROM held_alerts");
  if (waiting.length === 0) return;
  const settings = await loadSettings();
  for (const { user_id } of waiting) {
    try {
      const [prefs, user] = await Promise.all([loadPreferences(user_id), loadActiveUser(user_id)]);
      if (!user || !prefs.enabled) {
        // Alerts turned off (or the user removed) since: nothing to send.
        await pool.query("DELETE FROM held_alerts WHERE user_id = $1", [user_id]);
        continue;
      }
      if ((prefs.paused_until && new Date(prefs.paused_until) > now) || !isAwake(prefs, now)) continue;
      const { rows } = await pool.query<StoredEvent & { acknowledged_by_name: string | null }>(
        `SELECT ${EVENT_COLUMNS}, COALESCE(NULLIF(u.full_name, ''), u.username) AS acknowledged_by_name
           FROM held_alerts h
           JOIN events e ON e.id = h.event_id
           LEFT JOIN cameras c ON c.id = e.camera_id
           LEFT JOIN alert_routes r ON r.event_id = e.id
           LEFT JOIN users u ON u.id = r.acknowledged_by
          WHERE h.user_id = $1 ORDER BY e.occurred_at`, [user_id]);
      // Cameras this user can no longer see drop out.
      const visible = rows.filter((e) => canSeeCamera(user, e.camera_id));
      if (visible.length && can(user, "events.view")) {
        const { rows: profile } = await pool.query<{ email: string | null }>("SELECT email FROM users WHERE id = $1", [user_id]);
        const delivery: Delivery = {
          message: composeSummary(visible, prefs.timezone, settings.portal_url),
          snapshot: null, snapshotPath: null, eventId: null, ackable: false,
        };
        await Promise.all(enabledChannels(prefs).map((channel) =>
          deliver(channel, settings, { ...prefs, email: profile[0]?.email ?? null }, delivery)));
      }
      await pool.query("DELETE FROM held_alerts WHERE user_id = $1 AND event_id = ANY($2::uuid[])", [user_id, rows.map((e) => e.id)]);
    } catch (err) {
      console.error("alerts (summary):", err);
    }
  }
}

export type AckResult =
  | { ok: true; by: string }
  | { ok: false; reason: "not_found" | "taken"; by?: string };

const displayName = (user: AuthUser) => user.full_name?.trim() || user.username;

/**
 * "I'm on it": the first person to take an alert on. Everyone else waiting to be told isn't,
 * the others who were told see who took it, and it goes in the audit log.
 */
export async function acknowledge(eventId: string, user: AuthUser): Promise<AckResult> {
  const { rows: events } = await pool.query<StoredEvent>(
    `SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN cameras c ON c.id = e.camera_id WHERE e.id = $1`, [eventId]);
  const event = events[0];
  if (!event || !can(user, "events.view") || !canSeeCamera(user, event.camera_id)) return { ok: false, reason: "not_found" };
  const { rows } = await pool.query<{ told: string[] }>(
    `UPDATE alert_routes SET acknowledged_by = $2, acknowledged_at = now(), escalate_at = NULL
      WHERE event_id = $1 AND acknowledged_by IS NULL RETURNING told::text[] AS told`, [eventId, user.id]);
  if (rows.length === 0) {
    const { rows: taken } = await pool.query<{ name: string | null }>(
      `SELECT COALESCE(NULLIF(u.full_name, ''), u.username) AS name
         FROM alert_routes r LEFT JOIN users u ON u.id = r.acknowledged_by WHERE r.event_id = $1`, [eventId]);
    return taken.length ? { ok: false, reason: "taken", by: taken[0].name ?? "someone" } : { ok: false, reason: "not_found" };
  }
  const by = displayName(user);
  await audit(user, "alert.acknowledged", { type: "event", id: eventId, label: event.label ?? event.type },
              { camera: event.camera_name });
  broadcast("alert:ack", { event_id: eventId, by, at: new Date().toISOString() },
            (u) => can(u, "events.view") && canSeeCamera(u, event.camera_id));
  void tellOthersItIsTaken(event, rows[0].told.filter((id) => id !== user.id), by);
  return { ok: true, by };
}

/** Replaces the alert on the others' phones with who took it on (same notification tag). */
async function tellOthersItIsTaken(event: StoredEvent, userIds: string[], by: string): Promise<void> {
  if (userIds.length === 0) return;
  try {
    const settings = await loadSettings();
    const all = await loadEnabledPreferences();
    for (const prefs of all.filter((p) => userIds.includes(p.user_id) && p.push_enabled)) {
      const message = composeMessage(event, prefs.timezone, settings.portal_url, null);
      await deliver("push", settings, prefs, {
        message: { ...message, body: `${by} is on it.` },
        snapshot: null, snapshotPath: null, eventId: event.id, ackable: false,
      });
    }
  } catch (err) {
    console.error("alerts (taken):", err);
  }
}

/** A test alert to one user on the given channels (default: all they turned on). */
export async function sendTestAlert(userId: string, only?: Channel) {
  const [prefs, user, settings] = await Promise.all([loadPreferences(userId), loadActiveUser(userId), loadSettings()]);
  const { rows } = await pool.query<{ email: string | null }>("SELECT email FROM users WHERE id = $1", [userId]);
  if (!user) return [];
  const channels = only ? [only] : enabledChannels(prefs);
  const delivery: Delivery = { message: testMessage(settings.portal_url), snapshot: null, snapshotPath: null, eventId: null, ackable: false };
  return Promise.all(channels.map((channel) => deliver(channel, settings, { ...prefs, email: rows[0]?.email ?? null }, delivery)));
}

export async function deleteOldNotificationLog(days = 90): Promise<void> {
  await pool.query("DELETE FROM notification_log WHERE at < now() - make_interval(days => $1)", [days]);
}
