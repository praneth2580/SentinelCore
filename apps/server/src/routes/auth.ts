import { Router } from "express";
import { parseUserInput } from "../accounts.js";
import { audit } from "../audit.js";
import { FailureLimiter, requireAuth } from "../auth/middleware.js";
import { DUMMY_HASH, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "../auth/passwords.js";
import {
  createSession, deleteOtherSessions, deleteSession, getSessionUser, parseCookies, SESSION_COOKIE,
  sessionCookieOptions,
} from "../auth/sessions.js";
import { pool } from "../db.js";

export const authRouter = Router();

// 10 failed logins per username per 15 minutes. Not per IP: requests arrive through
// the web app's proxy, so every client would share one IP and lock each other out.
const limiter = new FailureLimiter(10, 15 * 60 * 1000);

type LoginRow = { id: string; username: string; password_hash: string; disabled: boolean; expired: boolean };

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

  const { rows } = await pool.query<LoginRow>(
    `SELECT id, username, password_hash, disabled, (expires_at IS NOT NULL AND expires_at <= now()) AS expired
       FROM users WHERE lower(username) = lower($1)`,
    [username],
  );
  const user = rows[0];
  const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !valid) {
    limiter.recordFailure(key);
    await audit(null, "auth.login_failed", { type: "user", label: username.slice(0, 64) });
    res.status(401).json({ error: "wrong username or password" });
    return;
  }
  // Only said after a correct password, so it doesn't reveal which accounts exist.
  if (user.disabled || user.expired) {
    await audit(user, "auth.login_refused", { type: "user", id: user.id, label: user.username },
                { reason: user.disabled ? "disabled" : "expired" });
    res.status(403).json({ error: user.disabled ? "this account is disabled" : "this account has expired" });
    return;
  }

  limiter.reset(key);
  const { token, expiresAt } = await createSession(user.id);
  await pool.query("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);
  await audit(user, "auth.login", { type: "user", id: user.id, label: user.username });
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions(expiresAt));
  res.json(await getSessionUser(token));
});

authRouter.post("/logout", async (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) {
    const user = await getSessionUser(token);
    await deleteSession(token);
    if (user) await audit(user, "auth.logout", { type: "user", id: user.id, label: user.username });
  }
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
  res.status(204).end();
});

/** The signed-in user: rights, camera access and profile. */
authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows } = await pool.query("SELECT email, phone, expires_at FROM users WHERE id = $1", [req.user!.id]);
  res.json({ ...req.user, ...rows[0] });
});

/** Users may edit their own name, email and phone. */
authRouter.patch("/profile", requireAuth, async (req, res) => {
  const { full_name, email, phone } = req.body ?? {};
  const parsed = parseUserInput({ full_name, email, phone }, false);
  if (parsed.error !== undefined) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  await pool.query(
    `UPDATE users SET
       full_name = CASE WHEN $2 THEN $3 ELSE full_name END,
       email     = CASE WHEN $4 THEN $5 ELSE email END,
       phone     = CASE WHEN $6 THEN $7 ELSE phone END,
       updated_at = now()
     WHERE id = $1`,
    [req.user!.id, "full_name" in v, v.full_name ?? null, "email" in v, v.email ?? null, "phone" in v, v.phone ?? null],
  );
  await audit(req.user, "user.profile_updated", { type: "user", id: req.user!.id, label: req.user!.username },
              { fields: Object.keys(v) });
  res.status(204).end();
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
  await pool.query("UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2", [
    await hashPassword(new_password), req.user!.id,
  ]);
  // Sign out everywhere else.
  await deleteOtherSessions(req.user!.id, req.sessionToken);
  await audit(req.user, "auth.password_changed", { type: "user", id: req.user!.id, label: req.user!.username });
  res.status(204).end();
});
