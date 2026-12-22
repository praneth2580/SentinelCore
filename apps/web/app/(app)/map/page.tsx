"use client";

import dynamic from "next/dynamic";
import { Gate } from "@/lib/auth";

// Leaflet needs the browser, so the map is never rendered on the server.
const LiveMap = dynamic(() => import("@/components/live-map"), {
  ssr: false,
  loading: () => <div className="h-[60vh] animate-pulse rounded-xl bg-console" />,
});

export default function MapPage() {
  return (
    <Gate anyOf={["map.view"]}>
      <LiveMap />
    </Gate>
  );
}
