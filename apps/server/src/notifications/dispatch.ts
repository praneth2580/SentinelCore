// Runs each new event past everyone's alert rules and sends the alerts.
import { loadActiveUser, loadActiveUsers } from "../auth/access.js";
import { pool } from "../db.js";
import { createSnapshotToken } from "../event-snapshots.js";
import { sendEmail, sendNtfy, sendPush, sendTelegram, type Channel, type Delivery } from "./channels.js";
import { composeMessage, testMessage } from "./message.js";
import { loadEnabledPreferences, loadPreferences } from "./preferences.js";
import { Cooldowns, shouldAlert, type AlertPreferences } from "./rules.js";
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
};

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

/** Sends alerts for a stored event. Never throws; failures are logged per user and channel. */
export async function notifyEvent(event: StoredEvent, snapshot: Buffer | null): Promise<void> {
  try {
    const candidates = await loadEnabledPreferences();
    if (candidates.length === 0) return;
    const users = new Map((await loadActiveUsers(candidates.map((c) => c.user_id))).map((u) => [u.id, u]));
    const at = new Date(event.occurred_at);
    const recipients = candidates.filter((prefs) => {
      const user = users.get(prefs.user_id);
      return user && shouldAlert(user, prefs, event, at) && enabledChannels(prefs).length > 0
        && cooldowns.take(prefs.user_id, event, prefs.cooldown_minutes);
    });
    if (recipients.length === 0) return;
    const settings = await loadSettings();
    const snapshotPath = event.snapshot_path ? `/api/events/${event.id}/snapshot?t=${createSnapshotToken(event.id)}` : null;
    await Promise.all(recipients.map((prefs) => {
      const delivery: Delivery = {
        message: composeMessage(event, prefs.timezone, settings.portal_url),
        snapshot,
        snapshotPath,
        eventId: event.id,
      };
      return Promise.all(enabledChannels(prefs).map((channel) => deliver(channel, settings, prefs, delivery)));
    }));
  } catch (err) {
    console.error("alerts:", err);
  }
}

/** A test alert to one user on the given channels (default: all they turned on). */
export async function sendTestAlert(userId: string, only?: Channel) {
  const [prefs, user, settings] = await Promise.all([loadPreferences(userId), loadActiveUser(userId), loadSettings()]);
  const { rows } = await pool.query<{ email: string | null }>("SELECT email FROM users WHERE id = $1", [userId]);
  if (!user) return [];
  const channels = only ? [only] : enabledChannels(prefs);
  const delivery: Delivery = { message: testMessage(settings.portal_url), snapshot: null, snapshotPath: null, eventId: null };
  return Promise.all(channels.map((channel) => deliver(channel, settings, { ...prefs, email: rows[0]?.email ?? null }, delivery)));
}

export async function deleteOldNotificationLog(days = 90): Promise<void> {
  await pool.query("DELETE FROM notification_log WHERE at < now() - make_interval(days => $1)", [days]);
}
