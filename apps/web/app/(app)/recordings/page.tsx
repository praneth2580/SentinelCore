"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, PersonIcon, RecordingsIcon } from "@/components/icons";
import { SnapshotThumb } from "@/components/event-snapshot";
import { FacePick } from "@/components/face-pick";
import { Timeline } from "@/components/timeline";
import { Button, EmptyState, ErrorText, IconButton, PageHeader, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { can, Gate, useAuth } from "@/lib/auth";
import { eventDisplay, formatTime } from "@/lib/event-display";
import type { Camera, RecordingSpan, SentinelEvent } from "@/lib/types";

// Each request streams this many seconds; playback continues into the next chunk automatically.
const CHUNK_SECONDS = 600;

function dayString(now = new Date()): string {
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
  const canBuildFaces = can(user, "faces.build");
  const videoRef = useRef<HTMLVideoElement>(null);
  // The moment the video was paused at to draw a box for a face image.
  const [picking, setPicking] = useState<Date | null>(null);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [cameraId, setCameraId] = useState("");
  const [date, setDate] = useState(() => dayString());
  // Alerts link to /recordings?camera=…&at=…; play from just before that moment once it's loaded.
  const [pendingSeek, setPendingSeek] = useState<Date | null>(null);
  const [spans, setSpans] = useState<RecordingSpan[]>([]);
  const [events, setEvents] = useState<SentinelEvent[]>([]);
  const [playFrom, setPlayFrom] = useState<Date | null>(null);
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const [dayStart, dayEnd] = useMemo(() => dayRange(date), [date]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linkedCamera = params.get("camera");
    const at = params.get("at") ? new Date(params.get("at")!) : null;
    if (at && !Number.isNaN(at.getTime())) {
      setDate(dayString(at));
      setPendingSeek(at);
    }
    api<Camera[]>("/cameras")
      .then((list) => {
        setCameras(list);
        const linked = list.find((c) => c.id === linkedCamera)?.id;
        setCameraId((current) => linked || current || list.find((c) => c.record)?.id || list[0]?.id || "");
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!cameraId) return;
    setPlayFrom(null);
    setPicking(null);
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
    setPicking(null);
    setPlayFrom(start);
  }, [spans]);

  useEffect(() => {
    if (!pendingSeek || spans.length === 0 || dayString(pendingSeek) !== date) return;
    setPendingSeek(null);
    seek(new Date(pendingSeek.getTime() - 10_000));
  }, [pendingSeek, spans, date, seek]);

  const playhead = playFrom ? new Date(playFrom.getTime() + offset * 1000) : null;
  const camera = cameras.find((c) => c.id === cameraId);
  const src = playFrom && cameraId
    ? `/api/cameras/${cameraId}/playback?start=${encodeURIComponent(playFrom.toISOString())}&duration=${CHUNK_SECONDS}`
    : undefined;
  const isToday = date === dayString();
  const recordedSeconds = spans.reduce((sum, span) => sum + span.duration, 0);
  const sortedEvents = [...events].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));

  function shiftDay(days: number) {
    const next = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + days);
    const value = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
    if (value <= dayString()) setDate(value);
  }

  if (cameras.length === 0 && !error) {
    return (
      <>
        <PageHeader title="Recordings" />
        <EmptyState icon={<RecordingsIcon size={32} />} title="No cameras to play back">
          Recordings appear here for cameras that have recording turned on.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Recordings"
        context={camera && (spans.length
          ? <span className="tabular">{formatDuration(recordedSeconds)} recorded on {isToday ? "today" : dayStart.toLocaleDateString([], { day: "numeric", month: "long" })}</span>
          : "Nothing recorded on this day")}
        actions={
          <>
            <Select value={cameraId} onChange={(e) => setCameraId(e.target.value)} aria-label="Camera" className="min-w-44">
              {cameras.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.record ? "" : " (not recording)"}</option>
              ))}
            </Select>
            <div className="flex items-center gap-0.5 rounded-lg border border-bezel bg-console p-0.5">
              <IconButton label="Previous day" onClick={() => shiftDay(-1)}><ChevronLeftIcon size={18} /></IconButton>
              <input type="date" value={date} max={dayString()} aria-label="Day"
                     onChange={(e) => e.target.value && setDate(e.target.value)}
                     className="tabular h-8 rounded-md bg-transparent px-2 text-sm text-phosphor outline-none focus:bg-night" />
              <IconButton label="Next day" disabled={isToday} onClick={() => shiftDay(1)} className="disabled:opacity-30">
                <ChevronRightIcon size={18} />
              </IconButton>
            </div>
          </>
        }
      />
      <ErrorText>{error}</ErrorText>

      <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
        <section className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="relative aspect-video overflow-hidden rounded-xl bg-black ring-1 ring-bezel">
            {src && playhead ? (
              <>
                <video
                  ref={videoRef}
                  key={src}
                  src={src}
                  className="absolute inset-0 h-full w-full"
                  controls
                  autoPlay
                  muted
                  playsInline
                  onTimeUpdate={(e) => setOffset(e.currentTarget.currentTime)}
                  onEnded={() => seek(new Date(playFrom!.getTime() + CHUNK_SECONDS * 1000))}
                  onError={() => setMessage("This part of the recording can't be played. Try another moment on the timeline.")}
                />
                <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-between bg-gradient-to-b from-black/55 to-transparent px-4 pt-3 pb-8 font-display font-semibold tracking-wide text-white"
                     style={{ textShadow: "0 1px 2px rgb(0 0 0 / .9)" }}>
                  <span>{camera?.name}</span>
                  <time className="tabular font-medium text-white/85">{playhead.toLocaleString([], { dateStyle: "medium", timeStyle: "medium" })}</time>
                </div>
                {picking && camera && (
                  <FacePick mediaRef={videoRef} cameraId={camera.id} at={picking} onCancel={() => setPicking(null)} />
                )}
              </>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
                <RecordingsIcon size={36} className="text-haze-dim" />
                <p className="max-w-sm text-sm text-haze">
                  {spans.length
                    ? "Click anywhere on the timeline to play from that moment."
                    : camera && !camera.record
                      ? "Recording is turned off for this camera. Turn it on under Cameras to start keeping footage."
                      : "Nothing was recorded on this day. Pick another day."}
                </p>
              </div>
            )}
          </div>
          {camera && (
            <div className="rounded-xl border border-bezel/70 bg-console px-4 pt-4 pb-3">
              <Timeline dayStart={dayStart} dayEnd={dayEnd} spans={spans} events={events} playhead={playhead} onSeek={seek} />
              {message && <p className="mt-3 text-sm text-sodium">{message}</p>}
              {canBuildFaces && playhead && !picking && (
                <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-bezel/60 pt-3 text-sm">
                  <Button size="sm" onClick={() => { videoRef.current?.pause(); setPicking(playhead); }}>
                    <PersonIcon size={16} />Build face image
                  </Button>
                  <span className="text-haze">Pause where the person is clearly in view, then draw a box around them.</span>
                </div>
              )}
            </div>
          )}
        </section>

        {showEvents && camera && (
          <aside className="w-full rounded-xl border border-bezel/70 bg-console xl:w-[340px]">
            <h2 className="border-b border-bezel/70 px-4 py-3 font-display text-lg font-semibold tracking-wide">Events on this day</h2>
            {sortedEvents.length === 0 ? (
              <p className="px-4 py-6 text-sm text-haze">Nothing happened on this camera that day.</p>
            ) : (
              <ol className="max-h-[60vh] overflow-y-auto p-2">
                {sortedEvents.map((event) => {
                  const { title, icon: Icon, color } = eventDisplay(event);
                  return (
                    <li key={event.id} className="flex items-center gap-2 rounded-lg pr-2 hover:bg-console-raised">
                      <button onClick={() => seek(new Date(new Date(event.occurred_at).getTime() - 10_000))}
                              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-left">
                        <time className="tabular w-16 shrink-0 text-sm text-haze">{formatTime(event.occurred_at, true)}</time>
                        <span className={color}><Icon size={16} /></span>
                        <span className="truncate text-sm">{title}</span>
                      </button>
                      <SnapshotThumb event={event} className="h-9 w-16" />
                    </li>
                  );
                })}
              </ol>
            )}
          </aside>
        )}
      </div>
    </>
  );
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return hours ? `${hours} h ${minutes} min` : `${minutes} min`;
}
