import webpush from "web-push";
import { pool } from "../db.js";

export type NotificationSettings = {
  portal_url: string | null;
  telegram_bot_token: string | null;
  telegram_bot_username: string | null;
  telegram_update_offset: string; // bigint
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean;
  smtp_user: string | null;
  smtp_password: string | null;
  smtp_from: string | null;
  ntfy_server: string;
  ntfy_token: string | null;
  vapid_public_key: string | null;
  vapid_private_key: string | null;
  escalate_after_minutes: number;
  nearby_metres: number;
};

// Read on every alert; a single-row primary-key lookup.
export async function loadSettings(): Promise<NotificationSettings> {
  const { rows } = await pool.query<NotificationSettings>("SELECT * FROM notification_settings WHERE id");
  return rows[0];
}

/** Creates the Web Push key pair on first start. */
export async function ensureVapidKeys(): Promise<void> {
  const { vapid_public_key } = await loadSettings();
  if (vapid_public_key) return;
  const keys = webpush.generateVAPIDKeys();
  await pool.query(
    "UPDATE notification_settings SET vapid_public_key = $1, vapid_private_key = $2 WHERE id AND vapid_public_key IS NULL",
    [keys.publicKey, keys.privateKey],
  );
}

export const smtpConfigured = (s: NotificationSettings) => !!(s.smtp_host && s.smtp_from);

/** What browsers may see: no secrets, only whether they are set. */
export function publicSettings(s: NotificationSettings) {
  return {
    portal_url: s.portal_url,
    telegram_configured: !!s.telegram_bot_token,
    telegram_bot_username: s.telegram_bot_username,
    smtp_host: s.smtp_host,
    smtp_port: s.smtp_port,
    smtp_secure: s.smtp_secure,
    smtp_user: s.smtp_user,
    smtp_password_set: !!s.smtp_password,
    smtp_from: s.smtp_from,
    smtp_configured: smtpConfigured(s),
    ntfy_server: s.ntfy_server,
    ntfy_token_set: !!s.ntfy_token,
    escalate_after_minutes: s.escalate_after_minutes,
    nearby_metres: s.nearby_metres,
  };
}
