"use client";

import { useEffect, useState } from "react";
import { Badge, Card } from "@/components/ui";
import { api } from "@/lib/api";
import type { AiFeature, AiFeatureStatus, AiStatus } from "@/lib/types";

export const FEATURE_LABELS: Record<string, string> = {
  motion: "Movement detection",
  person_detection: "Person detection",
  tracking: "Following people",
  live_map: "Live map",
  appearance: "What people wore",
  face_builder: "Face images",
  ai_description: "AI clothing descriptions",
};

const STATUS_BADGE: Record<AiFeatureStatus, { tone: "signal" | "sodium" | "neutral"; label: string }> = {
  on: { tone: "signal", label: "On" },
  limited: { tone: "sodium", label: "Limited" },
  off: { tone: "neutral", label: "Off" },
  setup: { tone: "sodium", label: "Needs setup" },
};

/** The AI engine's latest report, refreshed every 30 seconds. Null until the first answer. */
export function useAiStatus(): AiStatus | null {
  const [status, setStatus] = useState<AiStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api<AiStatus>("/ai/status").then((s) => alive && setStatus(s)).catch(() => {});
    void load();
    const timer = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return status;
}

export function feature(status: AiStatus | null, key: string): AiFeature | undefined {
  return status?.features.find((f) => f.key === key);
}

function rateText(interval: number): string {
  const perSecond = 1 / interval;
  if (perSecond >= 1) {
    const times = Math.round(perSecond * 10) / 10;
    return times === 1 ? "once a second" : `${times} times a second`;
  }
  return `every ${Math.round(interval * 10) / 10} seconds`;
}

function HardwareSummary({ status }: { status: AiStatus }) {
  const hw = status.hardware;
  if (!hw) return null;
  const memory = hw.memory_gb ? ` and ${Math.round(hw.memory_gb)} GB of memory` : "";
  const runsOn = hw.accelerator ? `the ${hw.accelerator}` : "the processor (no graphics card is used)";
  const decodedOn = hw.decoder === "Intel graphics" ? "the Intel graphics" : "the processor";
  const decodeShare = hw.decoder !== "Intel graphics" && status.decode_cores
    ? Math.round((status.decode_cores / hw.cpus) * 100) : 0;
  const cameras = status.cameras ?? 0;
  return (
    <div className="max-w-prose space-y-1 text-sm text-haze">
      <p>
        This computer has {hw.cpus} processor {hw.cpus === 1 ? "core" : "cores"}{memory}.{" "}
        {runsOn === decodedOn
          ? <>Detection and video decoding run on {runsOn}.</>
          : <>Detection runs on {runsOn}; camera video is decoded on {decodedOn}.</>}
      </p>
      {decodeShare >= 5 && (
        <p>
          Decoding camera video takes about {decodeShare}% of the processor. Cameras with a smaller second stream
          need far less: add them again from the network search, or give that stream&apos;s address.
        </p>
      )}
      {status.seconds_per_check ? (
        <p>
          One check takes about {Math.max(1, Math.round(status.seconds_per_check * 1000))} ms.{" "}
          {cameras > 0 && status.interval
            ? <>With {cameras} {cameras === 1 ? "camera" : "cameras"}, each is checked {rateText(status.interval)}.</>
            : "No cameras are being watched yet."}
        </p>
      ) : null}
    </div>
  );
}

/** For the System page: the hardware, and each feature's state with the reason. */
export function AiCapabilitiesCard() {
  const status = useAiStatus();
  return (
    <Card title="What this computer can do">
      {!status ? (
        <p className="text-sm text-haze">Loading…</p>
      ) : !status.running ? (
        <p className="max-w-prose text-sm text-haze">
          The AI engine isn&apos;t running, so movement and person detection and the live map are off. Video and recording
          keep working. It reports here within a minute of starting.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <HardwareSummary status={status} />
          <ul className="divide-y divide-bezel/60 border-t border-bezel/60">
            {status.features.map((f) => (
              <li key={f.key} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3">
                <span className="shrink-0 font-medium text-phosphor sm:w-44">{FEATURE_LABELS[f.key] ?? f.key}</span>
                <Badge tone={STATUS_BADGE[f.status].tone}>{STATUS_BADGE[f.status].label}</Badge>
                <span className="min-w-0 basis-full text-sm text-haze sm:basis-0 sm:flex-1">{f.reason}</span>
              </li>
            ))}
          </ul>
          <p className="max-w-prose text-xs text-haze-dim">
            SentinelCore measures this computer when the AI engine starts and keeps adjusting as cameras are added or removed.
            Features turn on by themselves when there&apos;s enough speed.
          </p>
        </div>
      )}
    </Card>
  );
}
