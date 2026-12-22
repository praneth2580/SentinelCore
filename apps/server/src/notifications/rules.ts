// Who gets told about an event. Pure functions: see rules.test.ts.
import { can, canSeeCamera, type AuthUser } from "../auth/access.js";

export type AlertPreferences = {
  user_id: string;
  enabled: boolean;
  paused_until: Date | null;
  on_person: boolean;
  on_motion: boolean;
  on_camera_offline: boolean;
  all_cameras: boolean;
  camera_ids: string[];
  schedule_enabled: boolean;
  schedule_start: string; // "HH:MM" or "HH:MM:SS"
  schedule_end: string;
  schedule_days: number[]; // 0 = Sunday
  timezone: string;
  cooldown_minutes: number;
  push_enabled: boolean;
  telegram_enabled: boolean;
  telegram_chat_id: string | null;
  ntfy_enabled: boolean;
  ntfy_topic: string | null;
  email_enabled: boolean;
};

export type AlertEvent = { id: string; camera_id: string | null; type: string };

/** The preference that covers this kind of event, or null if alerts never cover it. */
export function wantsKind(prefs: AlertPreferences, type: string): boolean {
  switch (type) {
    case "person": return prefs.on_person;
    case "motion": return prefs.on_motion;
    case "camera_offline":
    case "camera_online": return prefs.on_camera_offline;
    default: return false;
  }
}

function minutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Day of week (0 = Sunday) and minutes since midnight at `at` in `timeZone`. */
export function localTime(at: Date, timeZone: string): { day: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: WEEKDAYS.indexOf(get("weekday")), minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

/**
 * Whether `at` falls in the daily window. Days name the day a window starts, so a 22:00-06:00
 * window on Friday covers Friday night into Saturday morning. Equal start and end mean all day.
 */
export function inSchedule(prefs: Pick<AlertPreferences, "schedule_enabled" | "schedule_start" | "schedule_end" | "schedule_days" | "timezone">,
                           at: Date): boolean {
  if (!prefs.schedule_enabled) return true;
  const { day, minute } = localTime(at, prefs.timezone);
  const start = minutes(prefs.schedule_start);
  const end = minutes(prefs.schedule_end);
  const days = new Set(prefs.schedule_days);
  if (start === end) return days.has(day);
  if (start < end) return days.has(day) && minute >= start && minute < end;
  // Crosses midnight.
  if (minute >= start) return days.has(day);
  if (minute < end) return days.has((day + 6) % 7);
  return false;
}

/** Remembers when each user was last alerted per camera and kind. */
export class Cooldowns {
  private last = new Map<string, number>();

  /** True (and records the alert) if this alert may go out now. */
  take(userId: string, event: AlertEvent, cooldownMinutes: number, now = Date.now()): boolean {
    // Offline and back-online share a key so a flapping camera doesn't alert twice as often.
    const kind = event.type === "camera_online" ? "camera_offline" : event.type;
    const key = `${userId}:${event.camera_id ?? "-"}:${kind}`;
    const previous = this.last.get(key);
    if (previous !== undefined && now - previous < cooldownMinutes * 60_000) return false;
    this.last.set(key, now);
    if (this.last.size > 50_000) this.last.clear(); // bounded memory
    return true;
  }
}

/** Everything except the cooldown: rights, on/paused, kind, cameras and schedule. */
export function shouldAlert(user: AuthUser, prefs: AlertPreferences, event: AlertEvent, at: Date): boolean {
  if (!prefs.enabled) return false;
  if (prefs.paused_until && prefs.paused_until > at) return false;
  if (!can(user, "events.view") || !canSeeCamera(user, event.camera_id)) return false;
  if (!wantsKind(prefs, event.type)) return false;
  if (!prefs.all_cameras && (!event.camera_id || !prefs.camera_ids.includes(event.camera_id))) return false;
  return inSchedule(prefs, at);
}
