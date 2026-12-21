"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useSocketConnected, useSocketEvent } from "@/lib/socket";
import type { SentinelEvent } from "@/lib/types";

const MAX_EVENTS = 100;

export function EventFeed() {
  const [events, setEvents] = useState<SentinelEvent[]>([]);
  const connected = useSocketConnected();

  useEffect(() => {
    api<SentinelEvent[]>("/events?limit=50").then(setEvents).catch(() => {});
  }, []);

  useSocketEvent<SentinelEvent>("event:new", (event) => {
    setEvents((prev) => [event, ...prev].slice(0, MAX_EVENTS));
  });

  return (
    <div className="rounded-lg border border-neutral-800 p-3">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-medium">Events</h2>
        <span className={`text-xs ${connected ? "text-green-400" : "text-neutral-500"}`}>
          {connected ? "● live" : "○ offline"}
        </span>
      </div>
      {events.length === 0 ? (
        <p className="text-sm text-neutral-500">No events yet.</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {events.map((event) => (
            <li key={event.id} className="rounded bg-neutral-900 px-2 py-1.5">
              <div className="flex justify-between">
                <span className="font-medium">{event.label ?? event.type}</span>
                <time className="text-neutral-500">{new Date(event.occurred_at).toLocaleTimeString()}</time>
              </div>
              {event.camera_name && <div className="text-neutral-400">{event.camera_name}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
