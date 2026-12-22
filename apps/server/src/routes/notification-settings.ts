import { Router } from "express";
import { audit } from "../audit.js";
import { pool } from "../db.js";
import { telegramApi } from "../notifications/channels.js";
import { loadSettings, publicSettings } from "../notifications/settings.js";
import { restartTelegramListener } from "../notifications/telegram-link.js";
import { parseSettings } from "../notifications/validation.js";

// How alerts leave this server: Telegram bot, email server, ntfy server. Administrator only.
export const notificationSettingsRouter = Router();

notificationSettingsRouter.get("/", async (_req, res) => {
  res.json(publicSettings(await loadSettings()));
});

notificationSettingsRouter.put("/", async (req, res) => {
  const parsed = parseSettings(req.body);
  if (parsed.error !== undefined) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const input: Record<string, unknown> = { ...parsed.value };
  const before = await loadSettings();
  const tokenChanged = "telegram_bot_token" in input && input.telegram_bot_token !== before.telegram_bot_token;

  if (tokenChanged) {
    if (input.telegram_bot_token) {
      try {
        const me = await telegramApi(input.telegram_bot_token as string, "getMe");
        input.telegram_bot_username = me.username;
        input.telegram_update_offset = 0;
      } catch (err) {
        res.status(400).json({ error: `Telegram didn't accept that bot token (${(err as Error).message})` });
        return;
      }
    } else {
      input.telegram_bot_username = null;
    }
    // A chat belongs to a bot; a different bot can't message it.
    await pool.query(
      "UPDATE alert_preferences SET telegram_chat_id = NULL, telegram_enabled = false, telegram_link_code = NULL");
  }

  // Column names come from the validator's fixed list, never from the request.
  const columns = Object.keys(input);
  if (columns.length) {
    const sets = columns.map((column, i) => `${column} = $${i + 1}`).join(", ");
    await pool.query(`UPDATE notification_settings SET ${sets}, updated_at = now() WHERE id`, columns.map((c) => input[c]));
  }
  if (tokenChanged) await restartTelegramListener();

  const changed = columns.filter((c) => !["telegram_bot_username", "telegram_update_offset"].includes(c));
  if (changed.length) {
    await audit(req.user!, "alert_settings.updated", undefined, { fields: changed });
  }
  res.json(publicSettings(await loadSettings()));
});
