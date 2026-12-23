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
  waking_hours: WakingWindow[]; // empty: awake all day
  urgent_while_asleep: boolean;
  presence: Presence;
  share_location: boolean;
  home_seen_at: Date | null;
  near_site_at: Date | null;
  timezone: string;
  cooldown_minutes: number;
  push_enabled: boolean;
  telegram_enabled: boolean;
  telegram_chat_id: string | null;
  ntfy_enabled: boolean;
  ntfy_topic: string | null;
  email_enabled: boolean;
};

// A window of waking hours. Days name the day it starts (0 = Sunday); it may cross midnight.
export type WakingWindow = { days: number[]; start: string; end: string };
export type Presence = "auto" | "on_duty" | "away";
export type Importance = "normal" | "urgent";

export type AlertEvent = { id: string; camera_id: string | null; type: string; importance?: Importance };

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
 * Whether local time (day, minute) falls in a window. Days name the day a window starts, so a
 * 22:00-06:00 window on Friday covers Friday night into Saturday morning. Equal start and end
 * mean the whole day.
 */
function inWindow(window: WakingWindow, day: number, minute: number): boolean {
  const start = minutes(window.start);
  const end = minutes(window.end);
  const days = new Set(window.days);
  if (start === end) return days.has(day);
  if (start < end) return days.has(day) && minute >= start && minute < end;
  // Crosses midnight.
  if (minute >= start) return days.has(day);
  if (minute < end) return days.has((day + 6) % 7);
  return false;
}

/** Whether `at` is in the user's waking hours. No waking hours set means always. */
export function isAwake(prefs: Pick<AlertPreferences, "waking_hours" | "timezone">, at: Date): boolean {
  if (prefs.waking_hours.length === 0) return true;
  const { day, minute } = localTime(at, prefs.timezone);
  return prefs.waking_hours.some((w) => inWindow(w, day, minute));
}

// A sign of being nearby counts for this long: the portal checks in every few minutes while open.
export const NEARBY_FRESH_MS = 15 * 60_000;

export type NearbyReason = "on_duty" | "away" | "home_network" | "location" | "unknown";

/** Whether the user is near the site now, and what says so. */
export function nearby(prefs: Pick<AlertPreferences, "presence" | "home_seen_at" | "near_site_at">,
                       now: Date): { nearby: boolean; reason: NearbyReason } {
  if (prefs.presence === "on_duty") return { nearby: true, reason: "on_duty" };
  if (prefs.presence === "away") return { nearby: false, reason: "away" };
  const fresh = (at: Date | null) => at !== null && now.getTime() - new Date(at).getTime() <= NEARBY_FRESH_MS;
  if (fresh(prefs.home_seen_at)) return { nearby: true, reason: "home_network" };
  if (fresh(prefs.near_site_at)) return { nearby: true, reason: "location" };
  return { nearby: false, reason: "unknown" };
}

/** Send an alert now, or hold it until the user's waking hours start. */
export function deliveryFor(prefs: Pick<AlertPreferences, "waking_hours" | "timezone" | "urgent_while_asleep">,
                            importance: Importance, at: Date): "now" | "hold" {
  if (isAwake(prefs, at)) return "now";
  return importance === "urgent" && prefs.urgent_while_asleep ? "now" : "hold";
}

/**
 * Who is told first. People who are nearby and would get the alert now (awake, or it's urgent)
 * go first, and everyone else after the wait if nobody takes it on. With nobody nearby, or no
 * wait set, everyone is told at once.
 */
export function splitRecipients<T extends { prefs: AlertPreferences }>(
  eligible: T[], importance: Importance, at: Date, escalateAfterMinutes: number,
): { first: T[]; later: T[] } {
  if (escalateAfterMinutes <= 0) return { first: eligible, later: [] };
  const first = eligible.filter(({ prefs }) => nearby(prefs, at).nearby && deliveryFor(prefs, importance, at) === "now");
  if (first.length === 0) return { first: eligible, later: [] };
  return { first, later: eligible.filter((e) => !first.includes(e)) };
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

/** Everything except the cooldown and timing: rights, on/paused, kind and cameras. */
export function shouldAlert(user: AuthUser, prefs: AlertPreferences, event: AlertEvent, at: Date): boolean {
  if (!prefs.enabled) return false;
  if (prefs.paused_until && prefs.paused_until > at) return false;
  if (!can(user, "events.view") || !canSeeCamera(user, event.camera_id)) return false;
  if (!wantsKind(prefs, event.type)) return false;
  return prefs.all_cameras || (!!event.camera_id && prefs.camera_ids.includes(event.camera_id));
}
