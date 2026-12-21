"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { canAny, useAuth } from "@/lib/auth";
import type { Permission, User } from "@/lib/types";
import { Button } from "./ui";

type NavLink = { href: string; label: string; anyOf?: Permission[]; administrator?: boolean };

const LINKS: NavLink[] = [
  { href: "/", label: "Live", anyOf: ["live.view", "events.view"] },
  { href: "/map", label: "Map", anyOf: ["map.view"] },
  { href: "/recordings", label: "Recordings", anyOf: ["recordings.view"] },
  { href: "/cameras", label: "Cameras", anyOf: ["cameras.manage", "cameras.calibrate"] },
  { href: "/users", label: "Users", administrator: true },
  { href: "/audit", label: "Audit log", anyOf: ["audit.view"] },
  { href: "/account", label: "Account" },
];

function visible(link: NavLink, user: User): boolean {
  if (link.administrator) return user.is_administrator;
  return !link.anyOf || canAny(user, link.anyOf);
}

export function Nav() {
  const pathname = usePathname();
  const { user, logout } = useAuth();

  return (
    <nav className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-neutral-800 px-4 py-3">
      <span className="font-semibold">🛡️ SentinelCore</span>
      <div className="flex flex-wrap gap-4 text-sm">
        {LINKS.filter((link) => visible(link, user)).map((link) => {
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
          {user.full_name || user.username} <span className="text-neutral-500">({user.type_name})</span>
        </span>
        <Button onClick={() => void logout()}>Sign out</Button>
      </div>
    </nav>
  );
}
