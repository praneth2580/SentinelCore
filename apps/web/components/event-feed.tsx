"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { SnapshotThumb } from "./event-snapshot";
import { eventDisplay, formatDay, formatTime } from "@/lib/event-display";
import { useSocketConnected, useSocketEvent } from "@/lib/socket";
import type { SentinelEvent } from "@/lib/types";

const MAX_EVENTS = 100;
const FRESH_MS = 2500;

/** A running log of what the cameras noticed, newest first, grouped by day. */
export function EventFeed() {
  const [events, setEvents] = useState<SentinelEvent[] | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const connected = useSocketConnected();
  const timers = useRef<number[]>([]);

  useEffect(() => {
    api<SentinelEvent[]>("/events?limit=50").then(setEvents).catch(() => setEvents([]));
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  useSocketEvent<SentinelEvent>("event:new", (event) => {
    setEvents((prev) => [event, ...(prev ?? [])].slice(0, MAX_EVENTS));
    // Briefly mark new arrivals so they're easy to spot.
    setFresh((prev) => new Set(prev).add(event.id));
    timers.current.push(window.setTimeout(() => {
      setFresh((prev) => {
        const next = new Set(prev);
        next.delete(event.id);
        return next;
      });
    }, FRESH_MS));
  });

  let lastDay = "";
  return (
    <section aria-label="Activity" className="flex h-full flex-col rounded-xl border border-bezel/70 bg-console">
      <div className="flex items-center justify-between border-b border-bezel/70 px-4 py-3">
        <h2 className="font-display text-lg font-semibold tracking-wide">Activity</h2>
        <span className={`flex items-center gap-1.5 text-xs ${connected ? "text-signal" : "text-haze"}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${connected ? "bg-signal" : "bg-haze-dim"}`} />
          {connected ? "Updating live" : "Reconnecting"}
        </span>
      </div>
      {events === null ? (
        <div className="p-4 text-sm text-haze">Loading activity</div>
      ) : events.length === 0 ? (
        <div className="px-4 py-8 text-sm text-haze">
          <p className="font-medium text-phosphor">Nothing has happened yet</p>
          <p className="mt-1">Motion, people and cameras going offline show up here as they happen.</p>
        </div>
      ) : (
        <ol className="max-h-[60vh] flex-1 overflow-y-auto px-2 py-2 xl:max-h-[calc(100dvh-11rem)]">
          {events.map((event) => {
            const day = formatDay(event.occurred_at);
            const showDay = day !== lastDay;
            lastDay = day;
            const { title, icon: Icon, color } = eventDisplay(event);
            return (
              <li key={event.id}>
                {showDay && <div className="px-2 pt-2 pb-1 text-xs font-medium text-haze-dim">{day}</div>}
                <div className={`flex items-start gap-3 rounded-lg px-2 py-2 transition-colors duration-700 ${fresh.has(event.id) ? "bg-sodium-wash" : ""}`}>
                  <time className="tabular w-11 shrink-0 pt-px text-sm text-haze">{formatTime(event.occurred_at)}</time>
                  <span className={`mt-0.5 shrink-0 ${color}`}><Icon size={16} /></span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-phosphor">{title}</div>
                    {event.camera_name && <div className="truncate text-xs text-haze">{event.camera_name}</div>}
                  </div>
                  <SnapshotThumb event={event} />
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
