// What an alert says. Pure: see rules.test.ts.
import { appearancesFrom, describe } from "../memory/describe.js";

export type AlertMessage = {
  title: string;
  body: string;
  /** Absolute link into the portal, if its address is configured. */
  link: string | null;
  /** Path within the portal (for phone notifications, which open on the portal's own origin). */
  path: string;
  tag: string;
};

type EventForMessage = { id: string; type: string; label: string | null; camera_id: string | null; camera_name: string | null;
  occurred_at: string | Date; metadata?: Record<string, unknown> | null };

/** What the people in a person event looked like: "Dark blue top, black bottoms, backpack." */
function lookOf(event: EventForMessage): string {
  if (event.type !== "person") return "";
  const looks = appearancesFrom(event.metadata).map(describe);
  if (!looks.length) return "";
  const text = looks.map((l) => l[0].toUpperCase() + l.slice(1)).join("; ");
  return `${text}. `;
}

// Why this person is getting the alert now: nearby people are told first; everyone else when
// nobody has taken it on.
export type MessageNote = "nearby_first" | "nobody_yet";
const NOTES: Record<MessageNote, string> = {
  nearby_first: "You're nearby, so you're told first.",
  nobody_yet: "Nobody has said they're on it yet.",
};

const clock = (at: Date, timeZone: string) => at.toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });

function titleFor(event: EventForMessage): string {
  const camera = event.camera_name ?? "a camera";
  switch (event.type) {
    // The AI engine labels a group "3 people" when it can count who is in view.
    case "person": return `${event.label && /^\d+ people$/.test(event.label) ? event.label : "Person"} at ${camera}`;
    case "motion": return `Motion at ${camera}`;
    case "camera_offline": return `${camera} went offline`;
    case "camera_online": return `${camera} is back online`;
    default: return `${event.label ?? event.type} at ${camera}`;
  }
}

export function composeMessage(event: EventForMessage, timeZone: string, portalUrl: string | null,
                               note: MessageNote | null = null): AlertMessage {
  const at = new Date(event.occurred_at);
  const time = at.toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const title = titleFor(event);
  let body = event.type === "camera_offline" ? `No picture since ${time}.`
    : event.type === "camera_online" ? `Picture back at ${time}.`
    : event.type === "person" || event.type === "motion" ? `${lookOf(event)}Seen at ${time}.` : `At ${time}.`;
  if (note) body += ` ${NOTES[note]}`;
  const query = new URLSearchParams({ at: at.toISOString() });
  if (event.camera_id) query.set("camera", event.camera_id);
  const path = event.type.startsWith("camera_") ? "/" : `/recordings?${query}`;
  return {
    title,
    body,
    path,
    link: portalUrl ? `${portalUrl.replace(/\/$/, "")}${path}` : null,
    tag: `${event.camera_id ?? "system"}:${event.type}`,
  };
}

const SUMMARY_LINES = 8;

/** The alerts held while someone slept, as one message when their waking hours start. */
export function composeSummary(events: (EventForMessage & { acknowledged_by_name?: string | null })[], timeZone: string,
                               portalUrl: string | null): AlertMessage {
  const lines = events.slice(0, SUMMARY_LINES).map((e) =>
    `${clock(new Date(e.occurred_at), timeZone)} ${titleFor(e)}${e.acknowledged_by_name ? ` (${e.acknowledged_by_name} was on it)` : ""}`);
  if (events.length > SUMMARY_LINES) lines.push(`and ${events.length - SUMMARY_LINES} more`);
  return {
    title: events.length === 1 ? `While you were asleep: ${titleFor(events[0])}` : `While you were asleep: ${events.length} alerts`,
    body: lines.join("\n"),
    path: "/",
    link: portalUrl ? `${portalUrl.replace(/\/$/, "")}/` : null,
    tag: "summary",
  };
}

export function testMessage(portalUrl: string | null): AlertMessage {
  return {
    title: "Test alert from SentinelCore",
    body: "Alerts reach you here. Real alerts include the camera's picture.",
    path: "/alerts",
    link: portalUrl ? `${portalUrl.replace(/\/$/, "")}/alerts` : null,
    tag: "test",
  };
}
