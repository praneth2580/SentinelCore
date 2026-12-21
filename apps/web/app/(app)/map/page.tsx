"use client";

import dynamic from "next/dynamic";

// Leaflet needs the browser, so the map is never rendered on the server.
const LiveMap = dynamic(() => import("@/components/live-map"), {
  ssr: false,
  loading: () => <p className="text-neutral-500">Loading map…</p>,
});

export default function MapPage() {
  return <LiveMap />;
}
