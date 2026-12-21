"use client";

import type { MouseEvent } from "react";
import type { RecordingSpan, SentinelEvent } from "@/lib/types";

type Props = {
  dayStart: Date;
  dayEnd: Date;
  spans: RecordingSpan[];
  events: SentinelEvent[];
  playhead: Date | null;
  onSeek: (time: Date) => void;
};

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

/** A one-day bar: recorded spans in green, events as ticks, click anywhere to play from there. */
export function Timeline({ dayStart, dayEnd, spans, events, playhead, onSeek }: Props) {
  const total = dayEnd.getTime() - dayStart.getTime();
  const percent = (time: number) => `${Math.min(Math.max(((time - dayStart.getTime()) / total) * 100, 0), 100)}%`;

  function handleClick(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientX - rect.left) / rect.width;
    onSeek(new Date(dayStart.getTime() + fraction * total));
  }

  return (
    <div>
      <div className="relative h-12 cursor-pointer rounded bg-neutral-900" onClick={handleClick}>
        {spans.map((span) => {
          const start = new Date(span.start).getTime();
          const end = start + span.duration * 1000;
          return (
            <div key={span.start} className="absolute inset-y-2 bg-green-700/70"
                 style={{ left: percent(start), width: `calc(${percent(end)} - ${percent(start)})` }} />
          );
        })}
        {events.map((event) => (
          <button
            key={event.id}
            title={`${event.label ?? event.type} · ${new Date(event.occurred_at).toLocaleTimeString()}`}
            className={`absolute top-0 h-3 w-1 -translate-x-1/2 rounded-sm ${
              event.type.startsWith("camera_") ? "bg-neutral-400" : "bg-amber-400"
            }`}
            style={{ left: percent(new Date(event.occurred_at).getTime()) }}
            onClick={(e) => {
              e.stopPropagation();
              // Start a little before the event to see what led up to it.
              onSeek(new Date(new Date(event.occurred_at).getTime() - 10_000));
            }}
          />
        ))}
        {playhead && (
          <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" style={{ left: percent(playhead.getTime()) }} />
        )}
      </div>
      <div className="relative mt-1 h-4 text-xs text-neutral-500">
        {HOURS.map((hour) => (
          <span key={hour} className="absolute -translate-x-1/2" style={{ left: `${(hour / 24) * 100}%` }}>
            {String(hour).padStart(2, "0")}:00
          </span>
        ))}
      </div>
    </div>
  );
}
