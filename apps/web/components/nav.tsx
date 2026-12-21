"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { hasRole, useAuth } from "@/lib/auth";
import type { Role } from "@/lib/types";
import { Button } from "./ui";

const LINKS: { href: string; label: string; minimum: Role }[] = [
  { href: "/", label: "Live", minimum: "viewer" },
  { href: "/map", label: "Map", minimum: "viewer" },
  { href: "/recordings", label: "Recordings", minimum: "viewer" },
  { href: "/cameras", label: "Cameras", minimum: "operator" },
  { href: "/settings", label: "Settings", minimum: "viewer" },
];

export function Nav() {
  const pathname = usePathname();
  const { user, logout } = useAuth();

  return (
    <nav className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-neutral-800 px-4 py-3">
      <span className="font-semibold">🛡️ SentinelCore</span>
      <div className="flex gap-4 text-sm">
        {LINKS.filter((link) => hasRole(user, link.minimum)).map((link) => {
          const active = link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
          return (
            <Link key={link.href} href={link.href}
                  className={active ? "text-white" : "text-neutral-400 hover:text-neutral-200"}>
              {link.label}
            </Link>
          );
        })}
      </div>
      <div className="ml-auto flex items-center gap-3 text-sm">
        <span className="text-neutral-400">
          {user.username} <span className="text-neutral-600">({user.role})</span>
        </span>
        <Button onClick={() => void logout()}>Sign out</Button>
      </div>
    </nav>
  );
}
