// SentinelCore service worker.
//
// - Makes the portal installable as an app and keeps its code on the device, so it opens fast
//   even over a slow remote connection.
// - When the server can't be reached it shows a page that says so, instead of the browser's error.
// - Shows alerts sent by the server (Web Push) and opens the portal when one is tapped.
//
// It never stores camera pictures, video, recordings or any other data: /api and /media always
// go straight to the server, so nothing private is left on a lost or shared device.

const VERSION = "2";
const SHELL_CACHE = `sentinelcore-shell-${VERSION}`;
// Next.js build files have the content's hash in their name, so a stored copy never goes stale.
const STATIC_CACHE = "sentinelcore-static";
const STATIC_LIMIT = 300;
const OFFLINE_URL = "/offline.html";
const SHELL_FILES = [OFFLINE_URL, "/icons/icon.svg", "/icons/icon-192.png", "/icons/badge-96.png"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(SHELL_FILES.map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, STATIC_CACHE]);
    for (const name of await caches.keys()) {
      if (name.startsWith("sentinelcore-") && !keep.has(name)) await caches.delete(name);
    }
    // Lets page loads start while the worker is still waking up.
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Live data, video and the socket: never touched.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/")) return;

  if (request.mode === "navigate") {
    event.respondWith(openPage(event));
    return;
  }
  if (url.pathname.startsWith("/_next/static/") && !url.pathname.startsWith("/_next/static/development/")) {
    event.respondWith(fromStaticCache(request));
  }
});

/** Pages always come from the server; if it doesn't answer, say so. */
async function openPage(event) {
  try {
    const preloaded = await event.preloadResponse;
    const response = preloaded || (await fetch(event.request));
    // A proxy in front of the portal (such as tailscale serve) answers 502-504 when it's down.
    if (response.status >= 502 && response.status <= 504) return (await offlinePage()) || response;
    return response;
  } catch {
    return (await offlinePage()) || Response.error();
  }
}

async function offlinePage() {
  const cache = await caches.open(SHELL_CACHE);
  return cache.match(OFFLINE_URL);
}

async function fromStaticCache(request) {
  const cache = await caches.open(STATIC_CACHE);
  const stored = await cache.match(request);
  if (stored) return stored;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    await cache.put(request, response.clone());
    void trim(cache);
  }
  return response;
}

/** Each update adds new build files; forget the oldest so the cache doesn't grow forever. */
async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - STATIC_LIMIT))) await cache.delete(key);
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "SentinelCore", body: event.data ? event.data.text() : "" };
  }
  // "Asha is on it" replaces the alert on the others' phones (same tag) without buzzing again.
  const takenNotice = Boolean(data.event_id) && !data.ackable;
  const options = {
    body: data.body || "",
    tag: data.tag || undefined,
    renotify: Boolean(data.tag) && !takenNotice,
    icon: "/icons/icon-192.png",
    // Android draws the small status-bar icon from this picture's shape alone.
    badge: "/icons/badge-96.png",
    data: { path: data.path || "/", eventId: data.event_id || null },
    actions: data.ackable && data.event_id ? [{ action: "ack", title: "I'm on it" }] : [],
  };
  // Android shows a large picture; other systems ignore it.
  if (data.image) options.image = data.image;
  event.waitUntil(self.registration.showNotification(data.title || "SentinelCore", options));
});

/** "I'm on it" from the notification itself, without opening the portal. */
async function acknowledge(notification) {
  const eventId = notification.data?.eventId;
  let body = "Couldn't reach SentinelCore. Open it to say you're on it.";
  try {
    const response = await fetch(`/api/alerts/events/${eventId}/ack`, {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}",
    });
    const result = await response.json().catch(() => ({}));
    body = response.ok ? "Everyone can see you're on it." : result.error || body;
  } catch { /* offline */ }
  await self.registration.showNotification(notification.title, {
    body, tag: notification.tag || undefined, renotify: false, icon: "/icons/icon-192.png", badge: "/icons/badge-96.png",
    data: notification.data,
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "ack") {
    event.waitUntil(acknowledge(event.notification));
    return;
  }
  const target = new URL(event.notification.data?.path || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin && "focus" in client) {
        await client.focus();
        if ("navigate" in client) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
