// What an alert says. Pure: see rules.test.ts.

export type AlertMessage = {
  title: string;
  body: string;
  /** Absolute link into the portal, if its address is configured. */
  link: string | null;
  /** Path within the portal (for phone notifications, which open on the portal's own origin). */
  path: string;
  tag: string;
};

type EventForMessage = { id: string; type: string; label: string | null; camera_id: string | null; camera_name: string | null; occurred_at: string | Date };

export function composeMessage(event: EventForMessage, timeZone: string, portalUrl: string | null): AlertMessage {
  const camera = event.camera_name ?? "a camera";
  const at = new Date(event.occurred_at);
  const time = at.toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  let title: string;
  let body: string;
  switch (event.type) {
    case "person":
      // The AI engine labels a group "3 people" when it can count who is in view.
      title = `${event.label && /^\d+ people$/.test(event.label) ? event.label : "Person"} at ${camera}`;
      body = `Seen at ${time}.`;
      break;
    case "motion":
      title = `Motion at ${camera}`;
      body = `Seen at ${time}.`;
      break;
    case "camera_offline":
      title = `${camera} went offline`;
      body = `No picture since ${time}.`;
      break;
    case "camera_online":
      title = `${camera} is back online`;
      body = `Picture back at ${time}.`;
      break;
    default:
      title = `${event.label ?? event.type} at ${camera}`;
      body = `At ${time}.`;
  }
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

export function testMessage(portalUrl: string | null): AlertMessage {
  return {
    title: "Test alert from SentinelCore",
    body: "Alerts reach you here. Real alerts include the camera's picture.",
    path: "/alerts",
    link: portalUrl ? `${portalUrl.replace(/\/$/, "")}/alerts` : null,
    tag: "test",
  };
}
