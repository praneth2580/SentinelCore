"use client";

import { CameraGrid } from "@/components/camera-grid";
import { EventFeed } from "@/components/event-feed";
import { PageHeader } from "@/components/ui";
import { can, useAuth } from "@/lib/auth";

export default function LivePage() {
  const { user } = useAuth();
  const live = can(user, "live.view");
  const events = can(user, "events.view");

  if (!live && !events) {
    return (
      <>
        <PageHeader title="Live" />
        <p className="text-haze">Your user type doesn&apos;t include live video or activity. Ask an Administrator if you need it.</p>
      </>
    );
  }
  if (!live) {
    return (
      <div className="max-w-2xl">
        <PageHeader title="Activity" />
        <EventFeed />
      </div>
    );
  }
  return <CameraGrid aside={events ? <EventFeed /> : undefined} />;
}
