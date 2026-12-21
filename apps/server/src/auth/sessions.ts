import { createHash, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { pool } from "../db.js";

export const SESSION_COOKIE = "sc_session";

export type Role = "viewer" | "operator" | "admin";
export type AuthUser = { id: string; username: string; role: Role };

const ROLE_RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export function hasRole(user: AuthUser, minimum: Role): boolean {
  return ROLE_RANK[user.role] >= ROLE_RANK[minimum];
}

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

export async function getSessionUser(token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;
  const { rows } = await pool.query<AuthUser>(
    `SELECT u.id, u.username, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

export async function deleteSession(token: string): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
}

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
