import type { ComponentType } from "react";
import { MotionIcon, NoSignalIcon, PersonIcon, SignalIcon } from "@/components/icons";
import type { SentinelEvent } from "./types";

type Display = { title: string; icon: ComponentType<{ size?: number }>; color: string };

/** How each kind of event looks in the activity log and on the recordings timeline. */
export function eventDisplay(event: Pick<SentinelEvent, "type" | "label">): Display {
  switch (event.type) {
    case "person":
      return { title: event.label ?? "Person", icon: PersonIcon, color: "text-sodium" };
    case "motion":
      return { title: event.label ?? "Motion", icon: MotionIcon, color: "text-haze" };
    case "camera_offline":
      return { title: "Camera went offline", icon: NoSignalIcon, color: "text-tally" };
    case "camera_online":
      return { title: "Camera back online", icon: SignalIcon, color: "text-signal" };
    default: {
      const words = event.type.replace(/[_.-]+/g, " ");
      return { title: event.label ?? words.charAt(0).toUpperCase() + words.slice(1), icon: MotionIcon, color: "text-haze" };
    }
  }
}

export function formatTime(iso: string, seconds = false): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });
}

/** "Today", "Yesterday" or a short date. */
export function formatDay(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}
