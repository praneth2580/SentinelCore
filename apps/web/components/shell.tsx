"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";
import { api } from "@/lib/api";
import { can, canAny, useAuth } from "@/lib/auth";
import { LOCATION_SETTING_EVENT, useLocationSharing } from "@/lib/location";
import type { Permission, User } from "@/lib/types";
import {
  AccountIcon, AuditIcon, BellIcon, CameraIcon, ChipIcon, LiveIcon, MapIcon, Mark, MoreIcon, OverviewIcon, PersonIcon, RecordingsIcon, SignOutIcon,
  UsersIcon,
} from "./icons";
import { OfflineBar } from "./install";

type NavLink = {
  href: string;
  label: string;
  icon: ComponentType<{ size?: number }>;
  anyOf?: Permission[];
  administrator?: boolean;
};

const LINKS: NavLink[] = [
  { href: "/", label: "Overview", icon: OverviewIcon },
  { href: "/live", label: "Live", icon: LiveIcon, anyOf: ["live.view", "events.view"] },
  { href: "/map", label: "Map", icon: MapIcon, anyOf: ["map.view"] },
  { href: "/recordings", label: "Recordings", icon: RecordingsIcon, anyOf: ["recordings.view"] },
  { href: "/people", label: "People", icon: PersonIcon, anyOf: ["people.search", "faces.build"] },
  { href: "/alerts", label: "Alerts", icon: BellIcon, anyOf: ["events.view"] },
  { href: "/cameras", label: "Cameras", icon: CameraIcon, anyOf: ["cameras.manage", "cameras.calibrate"] },
  { href: "/users", label: "Users", icon: UsersIcon, administrator: true },
  { href: "/audit", label: "Audit log", icon: AuditIcon, anyOf: ["audit.view"] },
  { href: "/system", label: "System", icon: ChipIcon, administrator: true },
];

function visible(link: NavLink, user: User): boolean {
  if (link.administrator) return user.is_administrator;
  return !link.anyOf || canAny(user, link.anyOf);
}

function isActive(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

function initials(user: User): string {
  const source = user.full_name?.trim() || user.username;
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

function Avatar({ user, size = 36 }: { user: User; size?: number }) {
  return (
    <span className="inline-flex items-center justify-center rounded-full bg-console-raised font-display font-semibold text-phosphor ring-1 ring-bezel-strong"
          style={{ width: size, height: size, fontSize: size * 0.4 }}>
      {initials(user)}
    </span>
  );
}

/** Desktop: a slim console rail down the left edge. */
function Rail({ links }: { links: NavLink[] }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  return (
    <nav aria-label="Main" className="fixed inset-y-0 left-0 z-30 hidden w-[88px] flex-col items-center border-r border-bezel/70 bg-console pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))] md:flex">
      <Link href="/" aria-label="SentinelCore home" className="mb-6 rounded-lg p-1">
        <Mark size={34} />
      </Link>
      <ul className="flex w-full flex-1 flex-col gap-1 px-2">
        {links.map((link) => {
          const active = isActive(link.href, pathname);
          const Icon = link.icon;
          return (
            <li key={link.href}>
              <Link href={link.href} aria-current={active ? "page" : undefined}
                    className={`relative flex flex-col items-center gap-1 rounded-lg py-2.5 text-xs font-medium transition-colors
                      ${active ? "bg-console-raised text-phosphor" : "text-haze hover:bg-console-raised/60 hover:text-phosphor"}`}>
                {active && <span aria-hidden="true" className="absolute top-2.5 bottom-2.5 -left-2 w-[3px] rounded-r bg-sodium" />}
                <span className={active ? "text-sodium" : ""}><Icon size={22} /></span>
                {link.label}
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col items-center gap-2">
        <Link href="/account" aria-label={`Your account (${user.username})`} title={`${user.full_name || user.username}, ${user.type_name}`}
              className={`rounded-full ${isActive("/account", pathname) ? "ring-2 ring-sodium ring-offset-2 ring-offset-console" : ""}`}>
          <Avatar user={user} />
        </Link>
        <button onClick={() => void logout()} aria-label="Sign out" title="Sign out"
                className="rounded-md p-2 text-haze transition-colors hover:bg-console-raised hover:text-phosphor">
          <SignOutIcon size={20} />
        </button>
      </div>
    </nav>
  );
}

/** Phones: a bottom tab bar; anything that doesn't fit goes under More. */
function TabBar({ links }: { links: NavLink[] }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [pathname]);

  const all: NavLink[] = [...links, { href: "/account", label: "Account", icon: AccountIcon }];
  const fits = all.length <= 5;
  const primary = fits ? all : all.slice(0, 4);
  const overflow = fits ? [] : all.slice(4);
  const overflowActive = overflow.some((l) => isActive(l.href, pathname));

  const tab = (active: boolean) =>
    `flex flex-1 flex-col items-center gap-0.5 pt-2 pb-1.5 text-[11px] font-medium ${active ? "text-phosphor" : "text-haze"}`;

  return (
    <>
      {moreOpen && (
        <div className="fixed inset-0 z-40 bg-night/70 md:hidden" onClick={() => setMoreOpen(false)}>
          <div className="absolute inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] animate-sheet rounded-xl border border-bezel bg-console p-2"
               onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 border-b border-bezel/70 px-3 pt-2 pb-3">
              <Avatar user={user} size={32} />
              <div className="min-w-0">
                <div className="truncate font-medium">{user.full_name || user.username}</div>
                <div className="text-xs text-haze">{user.type_name}</div>
              </div>
            </div>
            <ul className="py-1">
              {overflow.map((link) => {
                const Icon = link.icon;
                const active = isActive(link.href, pathname);
                return (
                  <li key={link.href}>
                    <Link href={link.href}
                          className={`flex items-center gap-3 rounded-lg px-3 py-2.5 ${active ? "bg-console-raised text-phosphor" : "text-haze"}`}>
                      <span className={active ? "text-sodium" : ""}><Icon size={20} /></span>{link.label}
                    </Link>
                  </li>
                );
              })}
              <li>
                <button onClick={() => void logout()} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-haze">
                  <SignOutIcon size={20} />Sign out
                </button>
              </li>
            </ul>
          </div>
        </div>
      )}
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 flex border-t border-bezel/70 bg-console/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        {primary.map((link) => {
          const Icon = link.icon;
          const active = isActive(link.href, pathname);
          return (
            <Link key={link.href} href={link.href} aria-current={active ? "page" : undefined} className={tab(active)}>
              <span className={active ? "text-sodium" : ""}><Icon size={22} /></span>
              {link.label}
            </Link>
          );
        })}
        {overflow.length > 0 && (
          <button onClick={() => setMoreOpen((v) => !v)} aria-expanded={moreOpen} className={tab(overflowActive || moreOpen)}>
            <span className={overflowActive ? "text-sodium" : ""}><MoreIcon size={22} /></span>
            More
          </button>
        )}
      </nav>
    </>
  );
}

/** Shares this phone's location for alerts while the portal is open, if the user chose to. */
function LocationSharing() {
  const { user } = useAuth();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!can(user, "events.view")) return;
    api<{ preferences: { share_location: boolean } }>("/alerts")
      .then((d) => setEnabled(d.preferences.share_location)).catch(() => {});
    const onChange = (e: Event) => setEnabled((e as CustomEvent<boolean>).detail);
    window.addEventListener(LOCATION_SETTING_EVENT, onChange);
    return () => window.removeEventListener(LOCATION_SETTING_EVENT, onChange);
  }, [user]);
  useLocationSharing(enabled);
  return null;
}

export function Shell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const links = LINKS.filter((link) => visible(link, user));
  return (
    <div className="min-h-dvh md:pl-[88px]">
      <Rail links={links} />
      <div className="px-4 pt-5 pb-28 sm:px-6 md:px-8 md:pt-7 md:pb-10">
        <OfflineBar />
        {children}
      </div>
      <TabBar links={links} />
      <LocationSharing />
    </div>
  );
}
