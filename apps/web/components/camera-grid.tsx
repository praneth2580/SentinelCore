"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { can, useAuth } from "@/lib/auth";
import { mediamtxWebrtcUrl } from "@/lib/config";
import { useSocketEvent } from "@/lib/socket";
import type { Camera, CameraStatus, CameraView } from "@/lib/types";
import { useClock } from "@/lib/use-clock";
import { CameraIcon, ChevronLeftIcon, ExpandIcon, Grid1Icon, Grid4Icon, Grid9Icon, LiveIcon, NoSignalIcon } from "./icons";
import { Button, EmptyState, ErrorText, IconButton, PageHeader } from "./ui";

// Who each camera sees, from the AI engine; dropped if updates stop (the engine went away).
const VIEW_STALE_MS = 3000;
// The tiles are 16:9; a picture of another shape is shown letterboxed inside.
const TILE_ASPECT = 16 / 9;

function useLivePeople(): Record<string, CameraView> {
  const [views, setViews] = useState<Record<string, { view: CameraView; at: number }>>({});
  useSocketEvent<{ cameras: CameraView[] }>("live:people", ({ cameras }) => {
    const at = Date.now();
    setViews((prev) => {
      const next = { ...prev };
      for (const view of cameras) {
        if (view.people > 0) next[view.camera_id] = { view, at };
        else delete next[view.camera_id];
      }
      return next;
    });
  });
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setViews((prev) => {
        const stale = Object.keys(prev).filter((id) => now - prev[id].at > VIEW_STALE_MS);
        if (!stale.length) return prev;
        const next = { ...prev };
        for (const id of stale) delete next[id];
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return Object.fromEntries(Object.entries(views).map(([id, v]) => [id, v.view]));
}

// Time from the AI's check to the box being drawn (sending, relaying), roughly.
const BOX_DELAY_S = 0.15;
// Never move a box further ahead than this share of the picture on prediction alone.
const MAX_LEAD = 0.15;

/**
 * Boxes around the people the AI is following, over the live picture. Each update says where a
 * person was and how fast they are moving; the box glides, at that speed, to where they should be
 * when the next update comes, so it keeps up with them instead of trailing behind.
 */
function PeopleBoxes({ view, focused }: { view: CameraView; focused: boolean }) {
  const interval = Math.min(2, Math.max(0.1, view.interval ?? 0.5));
  const lead = (v: number) => Math.max(-MAX_LEAD, Math.min(MAX_LEAD, v * (interval + BOX_DELAY_S)));
  // Where the picture sits inside the 16:9 tile (letterboxed if its shape differs), in tile percent.
  const wide = view.aspect >= TILE_ASPECT;
  const w = wide ? 100 : (view.aspect / TILE_ASPECT) * 100;
  const h = wide ? (TILE_ASPECT / view.aspect) * 100 : 100;
  const left = (100 - w) / 2;
  const top = (100 - h) / 2;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {view.boxes.map(({ id, box, vx, vy }) => {
        const [x1, y1, x2, y2] = [box[0] + lead(vx), box[1] + lead(vy), box[2] + lead(vx), box[3] + lead(vy)];
        return (
        <div key={id}
             className="absolute rounded-[3px] border-2 border-sodium shadow-[0_0_0_1px_rgb(0_0_0/.45)] transition-[left,top,width,height] ease-linear motion-reduce:transition-none"
             style={{
               transitionDuration: `${Math.round(interval * 1000)}ms`,
               left: `${left + Math.max(0, x1) * w}%`, top: `${top + Math.max(0, y1) * h}%`,
               width: `${(Math.min(1, x2) - Math.max(0, x1)) * w}%`, height: `${(Math.min(1, y2) - Math.max(0, y1)) * h}%`,
             }}>
          {/* Above the box, or just inside it when the box reaches the top of the picture. */}
          <span className={`absolute left-[-2px] bg-sodium px-1.5 font-display font-semibold leading-tight text-night ${focused ? "text-sm" : "text-[11px]"}
                            ${y1 < 0.08 ? "top-0 rounded-br-[3px]" : "-top-px -translate-y-full rounded-t-[3px]"}`}>
            Person
          </span>
        </div>
        );
      })}
    </div>
  );
}

// Media tokens last 12 hours; refresh well before so a player that reconnects still works.
const TOKEN_REFRESH_MS = 6 * 60 * 60 * 1000;
const LAYOUT_KEY = "sentinelcore.wall-layout";

type Layout = "auto" | 1 | 2 | 3;

function liveUrl(camera: Camera): string {
  const query = new URLSearchParams({ st: camera.media_token ?? "", muted: "true", autoplay: "true", controls: "false" });
  return `${mediamtxWebrtcUrl()}/${camera.stream_path}/?${query}`;
}

function columnsFor(layout: Layout, count: number): number {
  if (layout !== "auto") return layout;
  return count <= 1 ? 1 : count <= 4 ? 2 : count <= 9 ? 3 : 4;
}

// Faint analogue "snow" behind cameras with no picture.
const SNOW = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.16'/%3E%3C/svg%3E")`;

/** The burned-in overlay a real camera draws on its picture: status, name and clock. */
function Osd({ camera, now, onFocus, focused, people }: { camera: Camera; now: Date; onFocus?: () => void; focused: boolean; people: number }) {
  const live = camera.enabled && camera.status === "online";
  const shadow = { textShadow: "0 1px 2px rgb(0 0 0 / .9), 0 0 8px rgb(0 0 0 / .5)" };
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
      <div className="flex items-start justify-between bg-gradient-to-b from-black/55 to-transparent px-3 pt-2.5 pb-6" style={shadow}>
        <span className="flex items-center gap-1.5 font-display text-sm font-semibold tracking-wide text-white">
          {live ? (
            <><span className="h-2 w-2 animate-tally rounded-full bg-tally" />Live</>
          ) : (
            <span className="text-white/70">{camera.enabled ? "No signal" : "Turned off"}</span>
          )}
          {live && people > 0 && (
            <span role="status" className="ml-1.5 rounded bg-sodium px-1.5 py-px text-xs font-semibold text-night [text-shadow:none]">
              {people === 1 ? "Person" : `${people} people`}
            </span>
          )}
        </span>
        <time className="tabular font-display text-sm font-medium text-white/85">
          {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
        </time>
      </div>
      <div className="flex items-end justify-between gap-3 bg-gradient-to-t from-black/60 to-transparent px-3 pt-8 pb-2.5">
        <span className={`truncate font-display font-semibold tracking-wide text-white ${focused ? "text-xl" : "text-base"}`} style={shadow}>
          {camera.name}
        </span>
        {onFocus && (
          <button onClick={onFocus} aria-label={`Show ${camera.name} large`} title="Show large"
                  className="pointer-events-auto rounded-md bg-black/40 p-1.5 text-white/80 opacity-0 transition-opacity
                             group-hover:opacity-100 hover:bg-black/60 hover:text-white focus-visible:opacity-100">
            <ExpandIcon size={18} />
          </button>
        )}
      </div>
    </div>
  );
}

function Tile({ camera, now, focused, onFocus, view }: { camera: Camera; now: Date; focused: boolean; onFocus?: () => void; view?: CameraView }) {
  const live = camera.enabled && camera.status === "online" && camera.media_token;
  const people = live && view ? view.people : 0;
  return (
    <figure className="group relative aspect-video overflow-hidden bg-black">
      {live ? (
        // MediaMTX's WebRTC player; MediaMTX checks the media token with the backend.
        <iframe key={camera.media_token} src={liveUrl(camera)} title={camera.name}
                className="absolute inset-0 h-full w-full border-0" allow="autoplay; fullscreen" />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/30"
             style={{ backgroundImage: SNOW, backgroundColor: "#0c131b" }}>
          <NoSignalIcon size={focused ? 40 : 26} />
          {focused && (
            <span className="text-sm text-white/55">
              {!camera.enabled ? "This camera is turned off" : camera.status === "unknown" ? "Connecting" : "No picture from this camera"}
            </span>
          )}
        </div>
      )}
      {people > 0 && view?.tracked && <PeopleBoxes view={view} focused={focused} />}
      {/* Someone in view: the whole screen gets an amber edge, visible even in a crowded wall. */}
      {people > 0 && <div className="pointer-events-none absolute inset-0 ring-2 ring-inset ring-sodium" aria-hidden="true" />}
      <Osd camera={camera} now={now} onFocus={onFocus} focused={focused} people={people} />
    </figure>
  );
}

/** The live video wall. `aside` (e.g. the activity log) sits beside the wall, below the shared header. */
export function CameraGrid({ aside }: { aside?: React.ReactNode }) {
  const { user } = useAuth();
  const now = useClock();
  const [cameras, setCameras] = useState<Camera[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout>("auto");
  const [focusId, setFocusId] = useState<string | null>(null);
  const views = useLivePeople();

  useEffect(() => {
    const saved = localStorage.getItem(LAYOUT_KEY);
    if (saved === "1" || saved === "2" || saved === "3") setLayout(Number(saved) as Layout);
  }, []);
  function chooseLayout(next: Layout) {
    setLayout(next);
    setFocusId(null);
    localStorage.setItem(LAYOUT_KEY, String(next));
  }

  const load = useCallback(() => {
    api<Camera[]>("/cameras").then(setCameras).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, TOKEN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useSocketEvent<{ id: string; status: CameraStatus }>("camera:status", ({ id, status }) => {
    setCameras((prev) => prev?.map((c) => (c.id === id ? { ...c, status } : c)) ?? prev);
  });

  useEffect(() => {
    if (!focusId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFocusId(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusId]);

  const online = cameras?.filter((c) => c.enabled && c.status === "online").length ?? 0;
  const focused = cameras?.find((c) => c.id === focusId) ?? null;
  const cols = columnsFor(layout, cameras?.length ?? 0);

  const header = (
    <PageHeader
      title="Live"
      context={cameras && cameras.length > 0 && (
        <span className="tabular">{online} of {cameras.length} camera{cameras.length === 1 ? "" : "s"} showing a picture</span>
      )}
      actions={cameras && cameras.length > 1 && (
        <div role="group" aria-label="Wall layout" className="hidden items-center sm:flex gap-0.5 rounded-lg border border-bezel bg-console p-0.5">
          <IconButton label="Fit to cameras" active={layout === "auto" && !focused} onClick={() => chooseLayout("auto")}>
            <span className="text-xs font-semibold">Auto</span>
          </IconButton>
          <IconButton label="One per row" active={layout === 1 && !focused} onClick={() => chooseLayout(1)}><Grid1Icon size={18} /></IconButton>
          <IconButton label="Two per row" active={layout === 2 && !focused} onClick={() => chooseLayout(2)}><Grid4Icon size={18} /></IconButton>
          <IconButton label="Three per row" active={layout === 3 && !focused} onClick={() => chooseLayout(3)}><Grid9Icon size={18} /></IconButton>
        </div>
      )}
    />
  );

  const frame = (body: React.ReactNode) => (
    <>
      {header}
      <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
        <section className="min-w-0 flex-1">{body}</section>
        {aside && <aside className="w-full xl:sticky xl:top-7 xl:w-[340px]">{aside}</aside>}
      </div>
    </>
  );

  if (error) return frame(<ErrorText>Couldn&apos;t load cameras: {error}</ErrorText>);
  if (!cameras) return frame(<div className="aspect-video animate-pulse rounded-xl bg-console" />);
  if (cameras.length === 0) {
    return frame(
        <EmptyState icon={<LiveIcon size={32} />} title="No cameras yet"
                    action={can(user, "cameras.manage") && <Link href="/cameras"><Button variant="primary">Add a camera</Button></Link>}>
          {can(user, "cameras.manage")
            ? "Add your first camera and its live picture appears here."
            : "When an Administrator gives your user type access to cameras, they appear here."}
        </EmptyState>,
    );
  }

  return frame(
    focused ? (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-xl ring-1 ring-bezel">
            <Tile camera={focused} now={now} focused view={views[focused.id]} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setFocusId(null)}><ChevronLeftIcon size={16} />All cameras</Button>
            {cameras.filter((c) => c.id !== focused.id).map((c) => (
              <Button key={c.id} size="sm" onClick={() => setFocusId(c.id)}>
                <CameraIcon size={15} />{c.name}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        // Cameras sit edge to edge like a monitor wall, with thin dark seams between screens.
        <div className="grid grid-cols-1 gap-[3px] overflow-hidden rounded-xl sm:grid-cols-(--cols)"
             style={{ "--cols": `repeat(${cols}, minmax(0, 1fr))` } as React.CSSProperties}>
          {cameras.map((camera) => (
            <Tile key={camera.id} camera={camera} now={now} focused={false} view={views[camera.id]}
                  onFocus={cameras.length > 1 ? () => setFocusId(camera.id) : undefined} />
          ))}
        </div>
      ),
  );
}
