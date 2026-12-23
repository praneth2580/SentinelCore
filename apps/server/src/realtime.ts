import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { loadActiveUser, type AuthUser } from "./auth/access.js";
import { getSessionUser, parseCookies, SESSION_COOKIE } from "./auth/sessions.js";
import { clientAddress } from "./discovery/scan.js";
import { isSiteAddress, markOnSiteNetwork } from "./notifications/presence.js";

let io: Server | undefined;

// Served under /api so the web app's /api proxy carries it; browsers connect same-origin.
export const SOCKET_PATH = "/api/socket.io";

export function initRealtime(httpServer: HttpServer): Server {
  io = new Server(httpServer, { path: SOCKET_PATH, addTrailingSlash: false, serveClient: false });

  // Only signed-in users receive anything; what each receives depends on their rights.
  io.use(async (socket, next) => {
    try {
      const token = parseCookies(socket.request.headers.cookie)[SESSION_COOKIE];
      const user = await getSessionUser(token);
      if (!user) return next(new Error("unauthorized"));
      socket.data.user = user;
      socket.data.onSite = isSiteAddress(clientAddress(
        socket.handshake.headers["x-forwarded-for"] as string | undefined, socket.handshake.address));
      if (socket.data.onSite) void markOnSiteNetwork(user.id).catch(console.error);
      next();
    } catch (err) {
      next(err as Error);
    }
  });
  return io;
}

/** Sends to every connected user the audience function allows (default: everyone). */
export function broadcast(event: string, payload: unknown, audience?: (user: AuthUser) => boolean): void {
  if (!io) return;
  for (const socket of io.of("/").sockets.values()) {
    const user = socket.data.user as AuthUser | undefined;
    if (user && (!audience || audience(user))) socket.emit(event, payload);
  }
}

/** Sends each connected user their own payload; null sends nothing to that user. */
export function broadcastEach<T>(event: string, payloadFor: (user: AuthUser) => T | null): void {
  if (!io) return;
  for (const socket of io.of("/").sockets.values()) {
    const user = socket.data.user as AuthUser | undefined;
    const payload = user ? payloadFor(user) : null;
    if (payload !== null) socket.emit(event, payload);
  }
}

/** Keeps users with the portal open on the site's network counted as nearby. */
export async function markConnectedOnSite(): Promise<void> {
  if (!io) return;
  const users = new Set<string>();
  for (const socket of io.of("/").sockets.values()) {
    const user = socket.data.user as AuthUser | undefined;
    if (user && socket.data.onSite) users.add(user.id);
  }
  for (const id of users) await markOnSiteNetwork(id);
}

/**
 * Reloads every connected user's rights after users or user types change, and
 * disconnects anyone who was deleted, disabled or expired.
 */
export async function refreshConnectedUsers(): Promise<void> {
  if (!io) return;
  for (const socket of io.of("/").sockets.values()) {
    const current = socket.data.user as AuthUser | undefined;
    const fresh = current ? await loadActiveUser(current.id) : null;
    if (fresh) socket.data.user = fresh;
    else socket.disconnect(true);
  }
}
