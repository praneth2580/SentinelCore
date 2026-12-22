"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, ApiError } from "./api";
import type { Permission, User } from "./types";

/** Mirrors the backend: Administrators have every right. The backend enforces it; this only hides UI. */
export function can(user: User | null, permission: Permission): boolean {
  return !!user && (user.is_administrator || user.permissions.includes(permission));
}

export function canAny(user: User | null, permissions: Permission[]): boolean {
  return permissions.some((p) => can(user, p));
}

type AuthContextValue = { user: User; logout: () => Promise<void>; reload: () => void };
const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <RequireAuth>");
  return value;
}

/** Renders children only for a signed-in user; otherwise sends them to /login. */
export function RequireAuth({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<User>("/auth/me")
      .then(setUser)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        } else {
          setError((err as Error).message);
        }
      });
  }, [router, pathname]);

  useEffect(load, [load]);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
  }, [router]);

  if (error) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-6">
        <div className="max-w-sm">
          <p className="font-display text-xl font-semibold">Can&apos;t reach SentinelCore</p>
          <p className="mt-2 text-sm text-haze">The server didn&apos;t answer ({error}). Check that it&apos;s running, then reload this page.</p>
        </div>
      </div>
    );
  }
  if (!user) {
    return (
      <div className="flex min-h-dvh items-center justify-center" aria-busy="true">
        <span className="h-2 w-2 animate-tally rounded-full bg-sodium" />
        <span className="sr-only">Loading</span>
      </div>
    );
  }
  return <AuthContext.Provider value={{ user, logout, reload: load }}>{children}</AuthContext.Provider>;
}

/** Shows children only to users with any of these rights, or only to Administrators. */
export function Gate({ anyOf, administrator, children }:
  { anyOf?: Permission[]; administrator?: boolean; children: React.ReactNode }) {
  const { user } = useAuth();
  const allowed = administrator ? user.is_administrator : canAny(user, anyOf ?? []);
  if (!allowed) {
    return (
      <div className="max-w-md rounded-xl border border-dashed border-bezel px-6 py-10">
        <p className="font-display text-lg font-semibold">You don&apos;t have access to this page</p>
        <p className="mt-1 text-sm text-haze">Your user type doesn&apos;t include it. Ask an Administrator if you need it.</p>
      </div>
    );
  }
  return <>{children}</>;
}
