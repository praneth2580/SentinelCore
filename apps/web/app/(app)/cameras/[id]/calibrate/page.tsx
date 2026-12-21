"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { Gate } from "@/lib/auth";

// Leaflet needs the browser, so the calibrator is never rendered on the server.
const Calibrator = dynamic(() => import("@/components/calibrator"), {
  ssr: false,
  loading: () => <p className="text-neutral-500">Loading…</p>,
});

export default function CalibratePage() {
  const { id } = useParams<{ id: string }>();
  return (
    <Gate anyOf={["cameras.calibrate"]}>
      <Calibrator cameraId={id} />
    </Gate>
  );
}
