// Sending one alert over each channel. Each sender throws with a readable message on failure.
import nodemailer from "nodemailer";
import webpush from "web-push";
import { pool } from "../db.js";
import type { AlertMessage } from "./message.js";
import type { NotificationSettings } from "./settings.js";

export type Channel = "push" | "telegram" | "ntfy" | "email";
export const CHANNELS: Channel[] = ["push", "telegram", "ntfy", "email"];

export type Delivery = {
  message: AlertMessage;
  snapshot: Buffer | null;
  /** Portal path of the picture with a signed token, for phone notifications. */
  snapshotPath: string | null;
  eventId: string | null;
  /** Offer "I'm on it" where the channel can (phone notifications, Telegram). */
  ackable?: boolean;
};

const TIMEOUT = 15_000;

async function check(response: Response, service: string): Promise<void> {
  if (response.ok) return;
  let detail = "";
  try {
    const body = await response.json() as { description?: string; error?: string };
    detail = body.description ?? body.error ?? "";
  } catch { /* not JSON */ }
  throw new Error(`${service} answered ${response.status}${detail ? `: ${detail}` : ""}`);
}

// ---------------- Web Push ----------------

function vapidSubject(settings: NotificationSettings): string {
  if (process.env.VAPID_SUBJECT) return process.env.VAPID_SUBJECT;
  return settings.portal_url?.startsWith("https://") ? settings.portal_url : "mailto:sentinelcore@localhost";
}

/** Sends to every device the user turned on; removes devices the push service says are gone. */
export async function sendPush(settings: NotificationSettings, userId: string, delivery: Delivery): Promise<void> {
  if (!settings.vapid_public_key || !settings.vapid_private_key) throw new Error("push keys aren't ready yet");
  const { rows } = await pool.query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1", [userId],
  );
  if (rows.length === 0) throw new Error("no device is turned on for phone notifications");
  const payload = JSON.stringify({
    title: delivery.message.title,
    body: delivery.message.body,
    path: delivery.message.path,
    tag: delivery.message.tag,
    image: delivery.snapshotPath,
    event_id: delivery.eventId,
    ackable: !!delivery.ackable,
  });
  const options = {
    vapidDetails: { subject: vapidSubject(settings), publicKey: settings.vapid_public_key, privateKey: settings.vapid_private_key },
    TTL: 60 * 60,
    urgency: "high" as const,
    timeout: TIMEOUT,
  };
  const failures: string[] = [];
  for (const sub of rows) {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, options);
      await pool.query("UPDATE push_subscriptions SET last_used_at = now() WHERE id = $1", [sub.id]);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await pool.query("DELETE FROM push_subscriptions WHERE id = $1", [sub.id]);
        failures.push("a device was no longer subscribed and was removed");
      } else {
        failures.push(status ? `push service answered ${status}` : (err as Error).message);
      }
    }
  }
  if (failures.length === rows.length) throw new Error(failures[0]);
}

// ---------------- Telegram ----------------

export async function telegramApi(token: string, method: string, body?: Record<string, unknown> | FormData,
                                  signal?: AbortSignal): Promise<any> {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
    headers: body instanceof FormData ? undefined : { "content-type": "application/json" },
    signal: signal ?? AbortSignal.timeout(TIMEOUT),
  });
  await check(response, "Telegram");
  return ((await response.json()) as { result: unknown }).result;
}

export async function sendTelegram(settings: NotificationSettings, chatId: string | null, delivery: Delivery): Promise<void> {
  if (!settings.telegram_bot_token) throw new Error("the Administrator hasn't set up Telegram");
  if (!chatId) throw new Error("Telegram isn't connected");
  const { message } = delivery;
  const text = [`<b>${escapeHtml(message.title)}</b>`, escapeHtml(message.body), message.link ? `<a href="${escapeHtml(message.link)}">Open in SentinelCore</a>` : ""]
    .filter(Boolean).join("\n");
  // An "I'm on it" button; the bot listener (telegram-link.ts) receives the tap.
  const markup = delivery.ackable && delivery.eventId
    ? { inline_keyboard: [[{ text: "I'm on it", callback_data: `ack:${delivery.eventId}` }]] } : undefined;
  if (delivery.snapshot) {
    const form = new FormData();
    form.set("chat_id", chatId);
    form.set("caption", text);
    form.set("parse_mode", "HTML");
    if (markup) form.set("reply_markup", JSON.stringify(markup));
    form.set("photo", new Blob([new Uint8Array(delivery.snapshot)], { type: "image/jpeg" }), "snapshot.jpg");
    await telegramApi(settings.telegram_bot_token, "sendPhoto", form);
  } else {
    await telegramApi(settings.telegram_bot_token, "sendMessage", {
      chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(markup ? { reply_markup: markup } : {}),
    });
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ---------------- ntfy ----------------

/** HTTP headers must be ASCII; ntfy accepts RFC 2047 encoded words for anything else. */
export function headerValue(text: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

export async function sendNtfy(settings: NotificationSettings, topic: string | null, delivery: Delivery): Promise<void> {
  if (!topic) throw new Error("no ntfy topic is set");
  const { message } = delivery;
  const headers: Record<string, string> = {
    Title: headerValue(message.title),
    Tags: message.tag.endsWith(":person") ? "bust_in_silhouette" : message.tag.includes("camera_offline") ? "warning" : "movie_camera",
    Priority: message.tag.endsWith(":person") || message.tag.includes("camera_offline") ? "high" : "default",
  };
  if (message.link) headers.Click = message.link;
  if (settings.ntfy_token) headers.Authorization = `Bearer ${settings.ntfy_token}`;
  const url = `${settings.ntfy_server}/${encodeURIComponent(topic)}`;
  let response: Response;
  if (delivery.snapshot) {
    headers.Filename = "snapshot.jpg";
    headers.Message = headerValue(message.body);
    response = await fetch(url, { method: "PUT", body: new Uint8Array(delivery.snapshot), headers, signal: AbortSignal.timeout(TIMEOUT) });
  } else {
    response = await fetch(url, { method: "POST", body: message.body, headers, signal: AbortSignal.timeout(TIMEOUT) });
  }
  await check(response, "ntfy");
}

// ---------------- Email ----------------

export async function sendEmail(settings: NotificationSettings, to: string | null, delivery: Delivery): Promise<void> {
  if (!settings.smtp_host || !settings.smtp_from) throw new Error("the Administrator hasn't set up email");
  if (!to) throw new Error("your account has no email address (add one on the Account page)");
  const port = settings.smtp_port ?? (settings.smtp_secure ? 465 : 587);
  const transport = nodemailer.createTransport({
    host: settings.smtp_host,
    port,
    secure: settings.smtp_secure,
    auth: settings.smtp_user ? { user: settings.smtp_user, pass: settings.smtp_password ?? "" } : undefined,
    connectionTimeout: TIMEOUT,
    greetingTimeout: TIMEOUT,
    socketTimeout: TIMEOUT,
  });
  const { message } = delivery;
  const link = message.link ? `<p><a href="${escapeHtml(message.link)}">Open in SentinelCore</a></p>` : "";
  const picture = delivery.snapshot ? '<p><img src="cid:snapshot" alt="Camera picture" style="max-width:100%"></p>' : "";
  await transport.sendMail({
    from: settings.smtp_from,
    to,
    subject: message.title,
    text: `${message.body}${message.link ? `\n\n${message.link}` : ""}`,
    html: `<p>${escapeHtml(message.body)}</p>${picture}${link}`,
    attachments: delivery.snapshot ? [{ filename: "snapshot.jpg", content: delivery.snapshot, cid: "snapshot" }] : [],
  });
}
