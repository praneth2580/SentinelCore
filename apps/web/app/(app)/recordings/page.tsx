"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Timeline } from "@/components/timeline";
import { Card, ErrorText, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { can, Gate, useAuth } from "@/lib/auth";
import type { Camera, RecordingSpan, SentinelEvent } from "@/lib/types";

// Each request streams this many seconds; playback continues into the next chunk automatically.
const CHUNK_SECONDS = 600;

function todayString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Local midnight to the next local midnight (handles DST days). */
function dayRange(date: string): [Date, Date] {
  const [y, m, d] = date.split("-").map(Number);
  return [new Date(y, m - 1, d), new Date(y, m - 1, d + 1)];
}

/** The time to actually play from: `time` if it's recorded, else the next recorded moment. */
function resolveStart(time: Date, spans: RecordingSpan[]): Date | null {
  const t = time.getTime();
  const sorted = [...spans].sort((a, b) => a.start.localeCompare(b.start));
  for (const span of sorted) {
    const start = new Date(span.start).getTime();
    const end = start + span.duration * 1000;
    if (t < end - 1000) return new Date(Math.max(t, start));
  }
  return null;
}

export default function RecordingsPage() {
  return (
    <Gate anyOf={["recordings.view"]}>
      <Recordings />
    </Gate>
  );
}

function Recordings() {
  const { user } = useAuth();
  const showEvents = can(user, "events.view");
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [cameraId, setCameraId] = useState("");
  const [date, setDate] = useState(todayString);
  const [spans, setSpans] = useState<RecordingSpan[]>([]);
  const [events, setEvents] = useState<SentinelEvent[]>([]);
  const [playFrom, setPlayFrom] = useState<Date | null>(null);
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const [dayStart, dayEnd] = useMemo(() => dayRange(date), [date]);

  useEffect(() => {
    api<Camera[]>("/cameras")
      .then((list) => {
        setCameras(list);
        setCameraId((current) => current || list.find((c) => c.record)?.id || list[0]?.id || "");
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!cameraId) return;
    setPlayFrom(null);
    setMessage("");
    setError("");
    const range = `start=${dayStart.toISOString()}&end=${dayEnd.toISOString()}`;
    Promise.all([
      api<RecordingSpan[]>(`/cameras/${cameraId}/recordings?${range}`),
      // Event markers on the timeline need the events right.
      showEvents
        ? api<SentinelEvent[]>(
          `/events?camera_id=${cameraId}&from=${dayStart.toISOString()}&to=${dayEnd.toISOString()}&limit=1000`,
        )
        : Promise.resolve([]),
    ])
      .then(([spanList, eventList]) => {
        setSpans(spanList);
        setEvents(eventList);
      })
      .catch((err: Error) => setError(err.message));
  }, [cameraId, dayStart, dayEnd, showEvents]);

  const seek = useCallback((time: Date) => {
    const start = resolveStart(time, spans);
    if (!start) {
      setMessage("No recording at or after that time on this day.");
      return;
    }
    setMessage("");
    setOffset(0);
    setPlayFrom(start);
  }, [spans]);

  const playhead = playFrom ? new Date(playFrom.getTime() + offset * 1000) : null;
  const camera = cameras.find((c) => c.id === cameraId);
  const src = playFrom && cameraId
    ? `/api/cameras/${cameraId}/playback?start=${encodeURIComponent(playFrom.toISOString())}&duration=${CHUNK_SECONDS}`
    : undefined;

  return (
    <main className="flex flex-col gap-4">
      <Card>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Camera">
            <Select value={cameraId} onChange={(e) => setCameraId(e.target.value)}>
              {cameras.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.record ? "" : " (not recording)"}</option>
              ))}
            </Select>
          </Field>
          <Field label="Day">
            <Input type="date" value={date} max={todayString()} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </Field>
          <p className="pb-2 text-sm text-neutral-500">
            Click the timeline to play from that moment. Yellow ticks are events.
          </p>
        </div>
      </Card>

      <ErrorText>{error}</ErrorText>
      {cameras.length === 0 && !error && <p className="text-neutral-400">No cameras yet.</p>}

      {camera && (
        <Card>
          <Timeline dayStart={dayStart} dayEnd={dayEnd} spans={spans} events={events} playhead={playhead} onSeek={seek} />
          {spans.length === 0 && (
            <p className="mt-3 text-sm text-neutral-500">
              No recordings for this day.{!camera.record && " Recording is off for this camera; turn it on in Cameras."}
            </p>
          )}
          {message && <p className="mt-3 text-sm text-amber-400">{message}</p>}
        </Card>
      )}

      {src && playhead && (
        <Card>
          <video
            key={src}
            src={src}
            className="aspect-video w-full rounded bg-black"
            controls
            autoPlay
            muted
            playsInline
            onTimeUpdate={(e) => setOffset(e.currentTarget.currentTime)}
            onEnded={() => seek(new Date(playFrom!.getTime() + CHUNK_SECONDS * 1000))}
            onError={() => setMessage("This part of the recording could not be played.")}
          />
          <p className="mt-2 text-sm text-neutral-400">
            {camera?.name} · {playhead.toLocaleString()}
          </p>
        </Card>
      )}
    </main>
  );
}
