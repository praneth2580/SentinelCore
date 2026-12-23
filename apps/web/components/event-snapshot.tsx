"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { can, useAuth } from "@/lib/auth";
import { eventDisplay, formatDay, formatTime } from "@/lib/event-display";
import type { SentinelEvent } from "@/lib/types";
import { FacePick } from "./face-pick";
import { CloseIcon, PersonIcon } from "./icons";

export function snapshotUrl(event: Pick<SentinelEvent, "id">): string {
  return `/api/events/${event.id}/snapshot`;
}

/** A small picture of the moment an event was detected; opens larger when clicked. */
export function SnapshotThumb({ event, className = "h-10 w-[4.5rem]" }: { event: SentinelEvent; className?: string }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!event.snapshot_path || failed) return null;
  return (
    <>
      <button onClick={() => setOpen(true)} aria-label={`Show the picture of ${eventDisplay(event).title.toLowerCase()}`}
              className={`shrink-0 overflow-hidden rounded-md bg-night ring-1 ring-bezel transition hover:ring-sodium ${className}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={snapshotUrl(event)} alt="" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
      </button>
      {open && <SnapshotViewer event={event} onClose={() => setOpen(false)} />}
    </>
  );
}

function SnapshotViewer({ event, onClose }: { event: SentinelEvent; onClose: () => void }) {
  const { user } = useAuth();
  const imageRef = useRef<HTMLImageElement>(null);
  const [picking, setPicking] = useState(false);
  const canBuild = event.type === "person" && !!event.camera_id && can(user, "faces.build");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const { title } = eventDisplay(event);
  const recording = event.camera_id && can(user, "recordings.view")
    ? `/recordings?${new URLSearchParams({ camera: event.camera_id, at: event.occurred_at })}`
    : null;
  return (
    <div role="dialog" aria-modal="true" aria-label={title}
         className="fixed inset-0 z-[2000] flex items-center justify-center bg-night/90 p-4 backdrop-blur-sm" onClick={onClose}>
      <figure className="relative w-full max-w-4xl" onClick={(e) => e.stopPropagation()}>
        <div className="relative overflow-hidden rounded-xl bg-black ring-1 ring-bezel">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img ref={imageRef} src={snapshotUrl(event)} alt={`${title}${event.camera_name ? ` at ${event.camera_name}` : ""}`} className="max-h-[75dvh] w-full object-contain" />
          {picking && event.camera_id && (
            <FacePick mediaRef={imageRef} cameraId={event.camera_id} at={new Date(event.occurred_at)} eventId={event.id}
                      onCancel={() => setPicking(false)} />
          )}
          <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-between bg-gradient-to-b from-black/70 to-transparent px-4 pt-3 pb-8 text-sm">
            <span className="font-display text-base font-semibold tracking-wide">{event.camera_name}</span>
            <span className="tabular text-phosphor/90">{formatDay(event.occurred_at)} {formatTime(event.occurred_at, true)}</span>
          </div>
        </div>
        <figcaption className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <span className="font-medium">{title}</span>
          {recording && <Link href={recording} className="text-sodium hover:underline">Watch the recording</Link>}
          {canBuild && !picking && (
            <button onClick={() => setPicking(true)} className="inline-flex items-center gap-1.5 text-sodium hover:underline">
              <PersonIcon size={16} />Build face image
            </button>
          )}
          <button onClick={onClose} className="ml-auto inline-flex items-center gap-1.5 text-haze hover:text-phosphor"><CloseIcon size={16} />Close</button>
        </figcaption>
      </figure>
    </div>
  );
}
