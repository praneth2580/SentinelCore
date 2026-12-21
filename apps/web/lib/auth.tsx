"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, ApiError } from "./api";
import type { Role, User } from "./types";

const ROLE_RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

export function hasRole(user: User | null, minimum: Role): boolean {
  return !!user && ROLE_RANK[user.role] >= ROLE_RANK[minimum];
}

type AuthContextValue = { user: User; logout: () => Promise<void> };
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

  useEffect(() => {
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

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
  }, [router]);

  if (error) return <p className="p-6 text-red-400">Cannot reach the server: {error}</p>;
  if (!user) return <p className="p-6 text-neutral-500">Loading…</p>;
  return <AuthContext.Provider value={{ user, logout }}>{children}</AuthContext.Provider>;
}

/** Shows children only to users with at least this role. */
export function RoleGate({ minimum, children }: { minimum: Role; children: React.ReactNode }) {
  const { user } = useAuth();
  if (!hasRole(user, minimum)) {
    return <p className="text-neutral-400">You need the {minimum} role to see this page.</p>;
  }
  return <>{children}</>;
}
