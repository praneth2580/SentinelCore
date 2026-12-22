"use client";

import { useState, type MouseEvent } from "react";
import { eventDisplay, formatTime } from "@/lib/event-display";
import type { RecordingSpan, SentinelEvent } from "@/lib/types";

type Props = {
  dayStart: Date;
  dayEnd: Date;
  spans: RecordingSpan[];
  events: SentinelEvent[];
  playhead: Date | null;
  onSeek: (time: Date) => void;
};

const HOURS = Array.from({ length: 25 }, (_, h) => h);

/**
 * One day as a scrubber: recorded footage as steel bars, people in amber and motion in grey above,
 * hour lines behind. Hover shows the time under the pointer; click plays from there.
 */
export function Timeline({ dayStart, dayEnd, spans, events, playhead, onSeek }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const total = dayEnd.getTime() - dayStart.getTime();
  const fraction = (time: number) => Math.min(Math.max((time - dayStart.getTime()) / total, 0), 1);
  const percent = (time: number) => `${fraction(time) * 100}%`;

  function pointerFraction(event: MouseEvent<HTMLDivElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
  }

  const hoverTime = hover === null ? null : new Date(dayStart.getTime() + hover * total);

  return (
    <div className="select-none">
      <div
        role="slider"
        aria-label="Play from time"
        aria-valuemin={0}
        aria-valuemax={24}
        aria-valuenow={playhead ? fraction(playhead.getTime()) * 24 : 0}
        aria-valuetext={playhead ? playhead.toLocaleTimeString() : "Not playing"}
        tabIndex={0}
        className="relative h-16 cursor-pointer"
        onClick={(e) => onSeek(new Date(dayStart.getTime() + pointerFraction(e) * total))}
        onMouseMove={(e) => setHover(pointerFraction(e))}
        onMouseLeave={() => setHover(null)}
        onKeyDown={(e) => {
          const base = playhead?.getTime() ?? dayStart.getTime();
          const step = e.shiftKey ? 3_600_000 : 60_000;
          if (e.key === "ArrowRight") onSeek(new Date(base + step));
          if (e.key === "ArrowLeft") onSeek(new Date(base - step));
        }}
      >
        {/* Hour lines; every third hour is stronger. */}
        {HOURS.map((hour) => (
          <div key={hour} className={`absolute top-0 bottom-0 w-px ${hour % 3 === 0 ? "bg-bezel" : "bg-bezel/40"}`}
               style={{ left: `${(hour / 24) * 100}%` }} />
        ))}

        {/* Recorded footage. */}
        <div className="absolute inset-x-0 top-7 h-5 rounded-sm bg-night/60">
          {spans.map((span) => {
            const start = new Date(span.start).getTime();
            const end = start + span.duration * 1000;
            return (
              <div key={span.start} className="absolute inset-y-0 bg-[#4b6a88]"
                   style={{ left: percent(start), width: `max(2px, calc(${percent(end)} - ${percent(start)}))` }} />
            );
          })}
        </div>

        {/* Events: a tick per event above the footage. */}
        {events.map((event) => {
          const { title, color } = eventDisplay(event);
          const isPerson = event.type === "person";
          return (
            <button
              key={event.id}
              aria-label={`${title} at ${formatTime(event.occurred_at, true)}`}
              title={`${title}, ${formatTime(event.occurred_at, true)}`}
              className={`absolute top-1 h-5 w-1.5 -translate-x-1/2 rounded-full ${isPerson ? "bg-sodium" : color.replace("text-", "bg-")} opacity-90 hover:opacity-100 hover:ring-2 hover:ring-phosphor/40`}
              style={{ left: percent(new Date(event.occurred_at).getTime()) }}
              onClick={(e) => {
                e.stopPropagation();
                // Start a little before the event to see what led up to it.
                onSeek(new Date(new Date(event.occurred_at).getTime() - 10_000));
              }}
            />
          );
        })}

        {/* Hover position. */}
        {hoverTime && (
          <div className="pointer-events-none absolute top-0 bottom-0 w-px bg-phosphor/50" style={{ left: `${hover! * 100}%` }}>
            <span className="tabular absolute -top-1 left-1.5 rounded bg-console-raised px-1.5 py-0.5 text-xs whitespace-nowrap text-phosphor ring-1 ring-bezel">
              {hoverTime.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
          </div>
        )}

        {/* Playhead. */}
        {playhead && (
          <div className="pointer-events-none absolute top-0 bottom-0 w-0.5 -translate-x-1/2 bg-sodium" style={{ left: percent(playhead.getTime()) }}>
            <span className="absolute -top-1 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-sodium" />
          </div>
        )}
      </div>

      <div className="relative mt-1 h-4 text-xs text-haze-dim">
        {HOURS.filter((h) => h % 3 === 0).map((hour) => (
          <span key={hour} className={`tabular absolute ${hour === 0 ? "" : hour === 24 ? "-translate-x-full" : "-translate-x-1/2"}`}
                style={{ left: `${(hour / 24) * 100}%` }}>
            {String(hour % 24).padStart(2, "0")}:00
          </span>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-haze">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm bg-[#4b6a88]" />Recorded</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-1.5 rounded-full bg-sodium" />Person</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-1.5 rounded-full bg-haze" />Motion</span>
        <span className="ml-auto hidden sm:inline">Arrow keys move one minute; with Shift, one hour</span>
      </div>
    </div>
  );
}
