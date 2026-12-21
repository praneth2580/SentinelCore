"use client";

import { CameraGrid } from "@/components/camera-grid";
import { EventFeed } from "@/components/event-feed";
import { can, useAuth } from "@/lib/auth";

export default function LivePage() {
  const { user } = useAuth();
  const live = can(user, "live.view");
  const events = can(user, "events.view");

  if (!live && !events) {
    return <p className="text-neutral-400">Your account has no live access. Use the menu above.</p>;
  }
  return (
    <main className="flex flex-col gap-4 lg:flex-row">
      {live && (
        <section className="flex-1">
          <CameraGrid />
        </section>
      )}
      {events && (
        <aside className={live ? "w-full lg:w-80" : "w-full max-w-2xl"}>
          <EventFeed />
        </aside>
      )}
    </main>
  );
}
