import { createHash, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { pool } from "../db.js";
import { loadActiveUserBySession, type AuthUser } from "./access.js";

export const SESSION_COOKIE = "sc_session";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
    hashToken(token), userId, expiresAt,
  ]);
  return { token, expiresAt };
}

/** The signed-in user, or null if the session is unknown, expired, or the account is disabled or expired. */
export async function getSessionUser(token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;
  return loadActiveUserBySession(hashToken(token));
}

export async function deleteSession(token: string): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
}

/** Signs a user out everywhere except, optionally, the session with keepToken. */
export async function deleteOtherSessions(userId: string, keepToken?: string): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [
    userId, keepToken ? hashToken(keepToken) : "",
  ]);
}

export async function deleteExpiredSessions(): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE expires_at <= now()");
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    try {
      cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // Ignore malformed values.
    }
  }
  return cookies;
}

export function sessionCookieOptions(expires?: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: config.cookieSecure,
    path: "/",
    ...(expires ? { expires } : {}),
  };
}
