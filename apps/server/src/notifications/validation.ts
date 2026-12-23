// Input checks for alert preferences and channel settings. Pure: see rules.test.ts.
import { isUuid } from "../validation.js";
import type { Presence, WakingWindow } from "./rules.js";

type Result<T> = { value: T; error?: undefined } | { value?: undefined; error: string };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const BOOLEAN_FIELDS = [
  "enabled", "on_person", "on_motion", "on_camera_offline", "all_cameras", "urgent_while_asleep",
  "share_location", "push_enabled", "telegram_enabled", "ntfy_enabled", "email_enabled",
] as const;

export type PreferencesInput = Partial<Record<(typeof BOOLEAN_FIELDS)[number], boolean>> & {
  camera_ids?: string[];
  waking_hours?: WakingWindow[];
  presence?: Presence;
  timezone?: string;
  cooldown_minutes?: number;
  paused_until?: Date | null;
};

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function parsePreferences(body: unknown, now = new Date()): Result<PreferencesInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: PreferencesInput = {};
  for (const key of BOOLEAN_FIELDS) {
    if (b[key] === undefined) continue;
    if (typeof b[key] !== "boolean") return { error: `${key} must be true or false` };
    out[key] = b[key] as boolean;
  }
  if (b.camera_ids !== undefined) {
    if (!Array.isArray(b.camera_ids) || b.camera_ids.length > 500 || !b.camera_ids.every(isUuid)) {
      return { error: "camera_ids must be a list of camera ids" };
    }
    out.camera_ids = [...new Set(b.camera_ids)];
  }
  if (b.waking_hours !== undefined) {
    if (!Array.isArray(b.waking_hours) || b.waking_hours.length > 14) {
      return { error: "waking_hours must be a list of up to 14 time windows" };
    }
    const windows: WakingWindow[] = [];
    for (const w of b.waking_hours as Record<string, unknown>[]) {
      if (!w || typeof w.start !== "string" || !TIME.test(w.start) || typeof w.end !== "string" || !TIME.test(w.end)) {
        return { error: "each waking-hours window needs a start and end time like 06:30" };
      }
      if (!Array.isArray(w.days) || w.days.length === 0 || !w.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
        return { error: "each waking-hours window needs at least one day, 0 (Sunday) to 6 (Saturday)" };
      }
      windows.push({ days: [...new Set(w.days as number[])].sort(), start: w.start, end: w.end });
    }
    out.waking_hours = windows;
  }
  if (b.presence !== undefined) {
    if (b.presence !== "auto" && b.presence !== "on_duty" && b.presence !== "away") {
      return { error: "presence must be auto, on_duty or away" };
    }
    out.presence = b.presence;
  }
  if (b.timezone !== undefined) {
    if (!isTimeZone(b.timezone)) return { error: "timezone isn't a known time zone" };
    out.timezone = b.timezone;
  }
  if (b.cooldown_minutes !== undefined) {
    if (!Number.isInteger(b.cooldown_minutes) || (b.cooldown_minutes as number) < 0 || (b.cooldown_minutes as number) > 1440) {
      return { error: "cooldown_minutes must be 0 to 1440" };
    }
    out.cooldown_minutes = b.cooldown_minutes as number;
  }
  if (b.paused_until !== undefined) {
    if (b.paused_until === null) {
      out.paused_until = null;
    } else {
      const date = typeof b.paused_until === "string" ? new Date(b.paused_until) : null;
      if (!date || Number.isNaN(date.getTime()) || date <= now || date.getTime() - now.getTime() > 31 * 86_400_000) {
        return { error: "paused_until must be a time in the next 31 days" };
      }
      out.paused_until = date;
    }
  }
  return { value: out };
}

export type SettingsInput = {
  portal_url?: string | null;
  telegram_bot_token?: string | null;
  smtp_host?: string | null;
  smtp_port?: number | null;
  smtp_secure?: boolean;
  smtp_user?: string | null;
  smtp_password?: string | null;
  smtp_from?: string | null;
  ntfy_server?: string;
  ntfy_token?: string | null;
  escalate_after_minutes?: number;
  nearby_metres?: number;
};

function httpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * Administrator channel settings. For each field: undefined keeps it, "" or null clears it.
 * Secrets (tokens, passwords) are write-only.
 */
export function parseSettings(body: unknown): Result<SettingsInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: SettingsInput = {};
  const text = (key: keyof SettingsInput, max: number, check?: (v: string) => boolean, message?: string): string | null => {
    const value = b[key];
    if (value === undefined) return null;
    if (value === null || value === "") {
      (out as Record<string, unknown>)[key] = null;
      return null;
    }
    if (typeof value !== "string" || value.trim().length > max || (check && !check(value.trim()))) {
      return message ?? `${key} is invalid`;
    }
    (out as Record<string, unknown>)[key] = value.trim();
    return null;
  };
  const problems = [
    text("portal_url", 300, httpUrl, "portal address must be an http:// or https:// address"),
    text("telegram_bot_token", 100, (v) => /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(v), "that doesn't look like a Telegram bot token (from @BotFather)"),
    text("smtp_host", 253, (v) => /^[A-Za-z0-9.-]+$/.test(v), "email server must be a host name like smtp.gmail.com"),
    text("smtp_user", 254),
    text("smtp_password", 500),
    text("smtp_from", 300, (v) => /^[^<>]*<?[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>?$/.test(v), "from address must be an email, optionally with a name"),
    text("ntfy_token", 200),
  ].filter(Boolean);
  if (problems.length) return { error: problems[0]! };
  if (out.portal_url) out.portal_url = out.portal_url.replace(/\/+$/, "");

  if (b.smtp_port !== undefined) {
    if (b.smtp_port === null || b.smtp_port === "") out.smtp_port = null;
    else if (!Number.isInteger(b.smtp_port) || (b.smtp_port as number) < 1 || (b.smtp_port as number) > 65535) {
      return { error: "email server port must be 1 to 65535" };
    } else out.smtp_port = b.smtp_port as number;
  }
  if (b.smtp_secure !== undefined) {
    if (typeof b.smtp_secure !== "boolean") return { error: "smtp_secure must be true or false" };
    out.smtp_secure = b.smtp_secure;
  }
  if (b.escalate_after_minutes !== undefined) {
    if (!Number.isInteger(b.escalate_after_minutes) || (b.escalate_after_minutes as number) < 0 || (b.escalate_after_minutes as number) > 60) {
      return { error: "the wait before telling everyone must be 0 to 60 minutes" };
    }
    out.escalate_after_minutes = b.escalate_after_minutes as number;
  }
  if (b.nearby_metres !== undefined) {
    if (!Number.isInteger(b.nearby_metres) || (b.nearby_metres as number) < 100 || (b.nearby_metres as number) > 20000) {
      return { error: "nearby must be 100 to 20,000 metres" };
    }
    out.nearby_metres = b.nearby_metres as number;
  }
  if (b.ntfy_server !== undefined) {
    if (b.ntfy_server === null || b.ntfy_server === "") out.ntfy_server = "https://ntfy.sh";
    else if (typeof b.ntfy_server !== "string" || !httpUrl(b.ntfy_server.trim())) {
      return { error: "ntfy server must be an http:// or https:// address" };
    } else out.ntfy_server = b.ntfy_server.trim().replace(/\/+$/, "");
  }
  return { value: out };
}
