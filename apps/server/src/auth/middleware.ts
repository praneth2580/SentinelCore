import type { NextFunction, Request, Response } from "express";
import { can, type AuthUser, type Permission } from "./access.js";
import { getSessionUser, parseCookies, SESSION_COOKIE } from "./sessions.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionToken?: string;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const user = await getSessionUser(token);
  if (!user) {
    res.status(401).json({ error: "not signed in" });
    return;
  }
  req.user = user;
  req.sessionToken = token;
  next();
}

/** Allows the request if the user has any of these rights (Administrators have all). */
export function requirePermission(...permissions: Permission[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user || !permissions.some((p) => can(req.user!, p))) {
      res.status(403).json({ error: "you don't have permission to do this" });
      return;
    }
    next();
  };
}

export function requireAdministrator(req: Request, res: Response, next: NextFunction): void {
  if (!req.user?.is_administrator) {
    res.status(403).json({ error: "only Administrators can do this" });
    return;
  }
  next();
}

/**
 * Cross-site requests can't send application/json without a CORS preflight, which
 * this API never approves. Requiring it on writes is a cheap CSRF defence on top of SameSite cookies.
 */
export function requireJsonForWrites(req: Request, res: Response, next: NextFunction): void {
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const isJson = (req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json");
  if (isWrite && !isJson) {
    res.status(415).json({ error: "content-type must be application/json" });
    return;
  }
  next();
}

/** Simple in-memory limiter for failed logins: max attempts per key per window. */
export class FailureLimiter {
  private failures = new Map<string, { count: number; resetAt: number }>();
  constructor(private maxFailures: number, private windowMs: number) {}

  isBlocked(key: string): boolean {
    const entry = this.failures.get(key);
    if (!entry) return false;
    if (Date.now() > entry.resetAt) {
      this.failures.delete(key);
      return false;
    }
    return entry.count >= this.maxFailures;
  }

  recordFailure(key: string): void {
    const now = Date.now();
    const entry = this.failures.get(key);
    if (!entry || now > entry.resetAt) this.failures.set(key, { count: 1, resetAt: now + this.windowMs });
    else entry.count += 1;
  }

  reset(key: string): void {
    this.failures.delete(key);
  }
}
