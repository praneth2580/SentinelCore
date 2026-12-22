// Connecting a user's Telegram: they open t.me/<bot>?start=<code>, Telegram sends the bot
// "/start <code>", and this listener (long polling, no public address needed) records their chat.
import { pool } from "../db.js";
import { telegramApi } from "./channels.js";
import { loadSettings } from "./settings.js";

let controller: AbortController | null = null;
let running: Promise<void> | null = null;

type Update = { update_id: number; message?: { chat: { id: number; type: string }; text?: string } };

async function handle(token: string, update: Update): Promise<void> {
  const message = update.message;
  const match = message?.text?.match(/^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{16,64})$/);
  if (!message || message.chat.type !== "private") return;
  if (!match) {
    await telegramApi(token, "sendMessage", {
      chat_id: message.chat.id,
      text: "To get SentinelCore alerts here, open SentinelCore, go to Alerts and choose \"Connect Telegram\".",
    }).catch(() => {});
    return;
  }
  const { rows } = await pool.query<{ username: string }>(
    `UPDATE alert_preferences p
        SET telegram_chat_id = $2, telegram_enabled = true, telegram_link_code = NULL,
            telegram_link_expires = NULL, updated_at = now()
       FROM users u
      WHERE p.user_id = u.id AND p.telegram_link_code = $1 AND p.telegram_link_expires > now()
      RETURNING u.username`,
    [match[1], String(message.chat.id)],
  );
  const text = rows.length
    ? `Connected. SentinelCore alerts for ${rows[0].username} will arrive here.`
    : "That link has expired. Open SentinelCore, go to Alerts and choose \"Connect Telegram\" again.";
  await telegramApi(token, "sendMessage", { chat_id: message.chat.id, text }).catch(() => {});
}

async function poll(token: string, signal: AbortSignal): Promise<void> {
  let offset = Number((await loadSettings()).telegram_update_offset);
  while (!signal.aborted) {
    try {
      const updates: Update[] = await telegramApi(token, "getUpdates",
        { offset, timeout: 25, allowed_updates: ["message"] }, AbortSignal.any([signal, AbortSignal.timeout(35_000)]));
      for (const update of updates) {
        offset = update.update_id + 1;
        await handle(token, update).catch((err) => console.error("telegram link:", err));
      }
      if (updates.length) await pool.query("UPDATE notification_settings SET telegram_update_offset = $1 WHERE id", [offset]);
    } catch (err) {
      if (signal.aborted) return;
      console.error("telegram polling:", (err as Error).message);
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
}

/** (Re)starts listening with the stored bot token; stops if there is none. */
export async function restartTelegramListener(): Promise<void> {
  controller?.abort();
  await running?.catch(() => {});
  controller = null;
  running = null;
  const { telegram_bot_token } = await loadSettings();
  if (!telegram_bot_token) return;
  controller = new AbortController();
  running = poll(telegram_bot_token, controller.signal);
}

export function stopTelegramListener(): void {
  controller?.abort();
}
