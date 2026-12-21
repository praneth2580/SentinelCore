import { Router } from "express";
import { requireAuth, FailureLimiter } from "../auth/middleware.js";
import { DUMMY_HASH, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "../auth/passwords.js";
import {
  createSession, deleteOtherSessions, deleteSession, parseCookies, SESSION_COOKIE, sessionCookieOptions,
} from "../auth/sessions.js";
import { pool } from "../db.js";

export const authRouter = Router();

// 10 failed logins per username per 15 minutes. Not per IP: requests arrive through
// the web app's proxy, so every client would share one IP and lock each other out.
const limiter = new FailureLimiter(10, 15 * 60 * 1000);

authRouter.post("/login", async (req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== "string" || typeof password !== "string") {
    res.status(400).json({ error: "username and password are required" });
    return;
  }
  const key = username.toLowerCase();
  if (limiter.isBlocked(key)) {
    res.status(429).json({ error: "too many failed attempts, try again later" });
    return;
  }

  const { rows } = await pool.query<{ id: string; username: string; role: string; password_hash: string }>(
    "SELECT id, username, role, password_hash FROM users WHERE lower(username) = lower($1)",
    [username],
  );
  const user = rows[0];
  const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !valid) {
    limiter.recordFailure(key);
    res.status(401).json({ error: "wrong username or password" });
    return;
  }

  limiter.reset(key);
  const { token, expiresAt } = await createSession(user.id);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions(expiresAt));
  res.json({ id: user.id, username: user.username, role: user.role });
});

authRouter.post("/logout", async (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) await deleteSession(token);
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.json(req.user);
});

authRouter.post("/password", requireAuth, async (req, res) => {
  const { current_password, new_password } = req.body ?? {};
  if (typeof current_password !== "string" || typeof new_password !== "string") {
    res.status(400).json({ error: "current_password and new_password are required" });
    return;
  }
  if (new_password.length < MIN_PASSWORD_LENGTH) {
    res.status(400).json({ error: `new password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    return;
  }
  const { rows } = await pool.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [
    req.user!.id,
  ]);
  if (!rows[0] || !(await verifyPassword(current_password, rows[0].password_hash))) {
    res.status(400).json({ error: "current password is wrong" });
    return;
  }
  await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(new_password), req.user!.id]);
  // Sign out everywhere else.
  await deleteOtherSessions(req.user!.id, req.sessionToken);
  res.status(204).end();
});
