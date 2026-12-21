import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { getSessionUser, parseCookies, SESSION_COOKIE } from "./auth/sessions.js";

let io: Server | undefined;

// Served under /api so the web app's /api proxy carries it; browsers connect same-origin.
export const SOCKET_PATH = "/api/socket.io";

export function initRealtime(httpServer: HttpServer): Server {
  io = new Server(httpServer, { path: SOCKET_PATH, addTrailingSlash: false, serveClient: false });

  // Only signed-in users receive events.
  io.use(async (socket, next) => {
    try {
      const token = parseCookies(socket.request.headers.cookie)[SESSION_COOKIE];
      const user = await getSessionUser(token);
      if (!user) return next(new Error("unauthorized"));
      socket.data.user = user;
      next();
    } catch (err) {
      next(err as Error);
    }
  });
  return io;
}

export function broadcast(event: string, payload: unknown): void {
  io?.emit(event, payload);
}
