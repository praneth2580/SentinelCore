import { randomBytes } from "node:crypto";
import { Router } from "express";
import { can, cameraScope } from "../auth/access.js";
import { pool } from "../db.js";
import { CHANNELS, type Channel } from "../notifications/channels.js";
import { isLat, isLng } from "../geo-validation.js";
import { acknowledge, sendTestAlert } from "../notifications/dispatch.js";
import { isNearSite } from "../notifications/presence.js";
import { isAwake, nearby } from "../notifications/rules.js";
import { isUuid } from "../validation.js";
import { loadPreferences } from "../notifications/preferences.js";
import { loadSettings, smtpConfigured } from "../notifications/settings.js";
import { parsePreferences } from "../notifications/validation.js";

// Each user's own alerts: what, which cameras, when, and where they arrive.
export const alertsRouter = Router();

const NTFY_TOPIC = /^[A-Za-z0-9_-]{1,64}$/;
const newTopic = () => `sentinelcore-${randomBytes(9).toString("base64url")}`;

alertsRouter.use((req, res, next) => {
  if (!can(req.user!, "events.view")) {
    res.status(403).json({ error: "Your user type can't see activity, so it can't get alerts." });
    return;
  }
  next();
});

async function overview(userId: string) {
  const [preferences, settings, devices, recent, profile] = await Promise.all([
    loadPreferences(userId),
    loadSettings(),
    pool.query(
      `SELECT id, device_label, created_at, last_used_at FROM push_subscriptions
        WHERE user_id = $1 ORDER BY created_at`, [userId]),
    pool.query(
      `SELECT l.at, l.channel, l.ok, l.error, e.type AS event_type, c.name AS camera_name
         FROM notification_log l
         LEFT JOIN events e ON e.id = l.event_id
         LEFT JOIN cameras c ON c.id = e.camera_id
        WHERE l.user_id = $1 ORDER BY l.at DESC LIMIT 20`, [userId]),
    pool.query<{ email: string | null }>("SELECT email FROM users WHERE id = $1", [userId]),
  ]);
  const { telegram_chat_id, home_seen_at, near_site_at, ...rest } = preferences;
  const { rows: site } = await pool.query("SELECT 1 FROM map_settings WHERE center_lat IS NOT NULL");
  const now = new Date();
  return {
    preferences: { ...rest, telegram_connected: !!telegram_chat_id },
    // Right now, as alerts would see it.
    status: {
      ...nearby({ ...preferences, home_seen_at, near_site_at }, now),
      awake: isAwake(preferences, now),
      site_located: site.length > 0,
      nearby_metres: settings.nearby_metres,
      escalate_after_minutes: settings.escalate_after_minutes,
    },
    channels: {
      push: { available: !!settings.vapid_public_key, public_key: settings.vapid_public_key },
      telegram: { available: !!settings.telegram_bot_token, bot_username: settings.telegram_bot_username },
      ntfy: { available: true, server: settings.ntfy_server },
      email: { available: smtpConfigured(settings), address: profile.rows[0]?.email ?? null },
    },
    portal_url_set: !!settings.portal_url,
    devices: devices.rows,
    recent: recent.rows,
  };
}

alertsRouter.get("/", async (req, res) => {
  res.json(await overview(req.user!.id));
});

alertsRouter.put("/", async (req, res) => {
  const parsed = parsePreferences(req.body);
  if (parsed.error !== undefined) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const input: Record<string, unknown> = { ...parsed.value };
  const user = req.user!;
  const current = await loadPreferences(user.id);

  if (req.body?.ntfy_topic !== undefined) {
    const topic = req.body.ntfy_topic;
    if (topic !== null && (typeof topic !== "string" || !NTFY_TOPIC.test(topic))) {
      res.status(400).json({ error: "ntfy topic may use letters, numbers, - and _ (up to 64)" });
      return;
    }
    input.ntfy_topic = topic;
  }
  // Turning ntfy on picks a hard-to-guess topic: on public ntfy servers anyone who knows a topic name can read it.
  if (input.ntfy_enabled && !current.ntfy_topic && !input.ntfy_topic) {
    input.ntfy_topic = newTopic();
  }
  if (input.telegram_enabled && !current.telegram_chat_id) {
    res.status(400).json({ error: "Connect Telegram first" });
    return;
  }
  if (Array.isArray(input.camera_ids)) {
    const { rows } = await pool.query<{ id: string }>(
      "SELECT id::text FROM cameras WHERE id = ANY($1::uuid[]) AND ($2::uuid[] IS NULL OR id = ANY($2))",
      [input.camera_ids, cameraScope(user)],
    );
    input.camera_ids = rows.map((r) => r.id);
  }

  // Stored as JSON, not as a database array.
  if (input.waking_hours !== undefined) input.waking_hours = JSON.stringify(input.waking_hours);
  // Stopping location sharing forgets the last sign it gave.
  if (input.share_location === false) input.near_site_at = null;

  // Column names come from the validators' fixed lists, never from the request.
  const columns = Object.keys(input);
  if (columns.length) {
    const sets = columns.map((column, i) => `${column} = $${i + 2}`).join(", ");
    await pool.query(`UPDATE alert_preferences SET ${sets}, updated_at = now() WHERE user_id = $1`,
      [user.id, ...columns.map((c) => input[c])]);
  }
  res.json(await overview(user.id));
});

/** "I'm on it" for an alert, from the portal or a phone notification's button. */
alertsRouter.post("/events/:id/ack", async (req, res) => {
  if (!isUuid(req.params.id)) {
    res.status(404).json({ error: "alert not found" });
    return;
  }
  const result = await acknowledge(req.params.id, req.user!);
  if (result.ok) res.json({ by: result.by });
  else if (result.reason === "taken") res.status(409).json({ error: `${result.by} is already on it.`, by: result.by });
  else res.status(404).json({ error: "That alert is no longer there, or no one was alerted about it." });
});

/**
 * Where this phone is, while the portal is open and the user chose to share it. Only whether it
 * is near the site is kept, never the position.
 */
alertsRouter.post("/location", async (req, res) => {
  const { lat, lng, accuracy } = req.body ?? {};
  if (!isLat(lat) || !isLng(lng) || typeof accuracy !== "number" || !Number.isFinite(accuracy) || accuracy < 0) {
    res.status(400).json({ error: "send {lat, lng, accuracy} from the browser's location" });
    return;
  }
  const prefs = await loadPreferences(req.user!.id);
  if (!prefs.share_location) {
    res.status(409).json({ error: "Turn on \"Use this phone's location\" first." });
    return;
  }
  const [{ rows: site }, settings] = await Promise.all([
    pool.query<{ lat: number; lng: number }>("SELECT center_lat AS lat, center_lng AS lng FROM map_settings WHERE center_lat IS NOT NULL"),
    loadSettings(),
  ]);
  if (!site[0]) {
    res.status(409).json({ error: "The site's location isn't set on the map yet." });
    return;
  }
  const near = isNearSite({ lat, lng, accuracy }, site[0], settings.nearby_metres);
  if (near !== null) {
    await pool.query("UPDATE alert_preferences SET near_site_at = $2 WHERE user_id = $1", [req.user!.id, near ? new Date() : null]);
  }
  res.json({ near });
});

alertsRouter.post("/test", async (req, res) => {
  const channel = req.body?.channel;
  if (channel !== undefined && !CHANNELS.includes(channel)) {
    res.status(400).json({ error: `channel must be one of ${CHANNELS.join(", ")}` });
    return;
  }
  const results = await sendTestAlert(req.user!.id, channel as Channel | undefined);
  if (results.length === 0) {
    res.status(400).json({ error: "Turn on at least one way to receive alerts first" });
    return;
  }
  res.json({ results });
});

// ---- Telegram ----

alertsRouter.post("/telegram/link", async (req, res) => {
  const settings = await loadSettings();
  if (!settings.telegram_bot_token || !settings.telegram_bot_username) {
    res.status(400).json({ error: "The Administrator hasn't set up Telegram yet" });
    return;
  }
  await loadPreferences(req.user!.id);
  const code = randomBytes(18).toString("base64url");
  await pool.query(
    `UPDATE alert_preferences SET telegram_link_code = $2, telegram_link_expires = now() + interval '15 minutes'
      WHERE user_id = $1`, [req.user!.id, code]);
  res.json({ url: `https://t.me/${settings.telegram_bot_username}?start=${code}` });
});

alertsRouter.delete("/telegram", async (req, res) => {
  await pool.query(
    `UPDATE alert_preferences SET telegram_chat_id = NULL, telegram_enabled = false, telegram_link_code = NULL,
            updated_at = now() WHERE user_id = $1`, [req.user!.id]);
  res.json(await overview(req.user!.id));
});

// ---- Phone notifications (Web Push) ----

alertsRouter.post("/devices", async (req, res) => {
  const { endpoint, keys, device_label } = req.body ?? {};
  let url: URL | null = null;
  try {
    url = new URL(endpoint);
  } catch { /* invalid */ }
  if (!url || url.protocol !== "https:" || endpoint.length > 1000
      || typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string"
      || keys.p256dh.length > 200 || keys.auth.length > 100) {
    res.status(400).json({ error: "not a valid push subscription" });
    return;
  }
  const label = typeof device_label === "string" && device_label.trim() ? device_label.trim().slice(0, 80) : "Browser";
  await loadPreferences(req.user!.id);
  // An endpoint belongs to one browser; if someone else signed in there before, it moves to this user.
  await pool.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device_label) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4, device_label = $5, created_at = now()`,
    [req.user!.id, endpoint, keys.p256dh, keys.auth, label]);
  await pool.query("UPDATE alert_preferences SET push_enabled = true WHERE user_id = $1", [req.user!.id]);
  res.status(201).json(await overview(req.user!.id));
});

alertsRouter.delete("/devices/:id", async (req, res) => {
  await pool.query("DELETE FROM push_subscriptions WHERE id::text = $1 AND user_id = $2", [req.params.id, req.user!.id]);
  res.json(await overview(req.user!.id));
});

/** A browser unsubscribing itself (it knows its endpoint, not our id). */
alertsRouter.post("/devices/forget", async (req, res) => {
  if (typeof req.body?.endpoint === "string") {
    await pool.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2", [req.body.endpoint, req.user!.id]);
  }
  res.json(await overview(req.user!.id));
});
