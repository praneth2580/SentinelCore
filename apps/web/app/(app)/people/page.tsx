"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CloseIcon, PersonIcon } from "@/components/icons";
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Select, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { bottomPhrase, capitalise, garment, SWATCHES, topPhrase } from "@/lib/appearance";
import { DescriberCard } from "@/components/describer-card";
import { can, Gate, useAuth } from "@/lib/auth";
import { FaceStatus } from "@/components/face-status";
import { progressText } from "@/lib/faces";
import type { Camera, FaceSheet, MemorySettings, Sighting, SightingSearch } from "@/lib/types";

export default function PeoplePage() {
  return (
    <Gate anyOf={["people.search", "faces.build"]}>
      <People />
    </Gate>
  );
}

function People() {
  const { user } = useAuth();
  const canSearch = can(user, "people.search");
  const canFaces = can(user, "faces.build");
  const [tab, setTab] = useState<"sightings" | "faces">(canSearch ? "sightings" : "faces");
  useEffect(() => {
    if (window.location.hash === "#faces" && canFaces) setTab("faces");
  }, [canFaces]);
  return (
    <div className="max-w-6xl">
      {canSearch && canFaces && (
        <div role="tablist" className="mb-5 flex gap-6 border-b border-bezel">
          {([["sightings", "What people wore"], ["faces", "Face images"]] as const).map(([key, label]) => (
            <button key={key} role="tab" aria-selected={tab === key} onClick={() => { setTab(key); history.replaceState(null, "", key === "faces" ? "#faces" : "#"); }}
                    className={`-mb-px border-b-2 pb-2.5 text-sm font-medium ${tab === key ? "border-sodium text-phosphor" : "border-transparent text-haze hover:text-phosphor"}`}>
              {label}
            </button>
          ))}
        </div>
      )}
      {tab === "sightings" ? <Sightings /> : <FaceSheets />}
    </div>
  );
}

// ---- sightings ----

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function timeRange(s: Pick<Sighting, "first_seen" | "last_seen">): string {
  const t = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const [a, b] = [t(s.first_seen), t(s.last_seen)];
  return a === b ? a : `${a}–${b}`;
}

function Swatch({ colour }: { colour: string }) {
  return <span aria-hidden="true" className="inline-block h-3 w-3 shrink-0 rounded-full ring-1 ring-white/25" style={{ background: SWATCHES[colour] ?? "transparent" }} />;
}

/** The facts noted about one person, as short labelled pieces. */
function Facts({ s, compact = false }: { s: Sighting; compact?: boolean }) {
  const pieces: React.ReactNode[] = [];
  if (topPhrase(s)) pieces.push(<span key="t" className="inline-flex items-center gap-1.5">{s.top && <Swatch colour={s.top} />}{topPhrase(s)}</span>);
  if (bottomPhrase(s)) pieces.push(<span key="b" className="inline-flex items-center gap-1.5">{s.bottom && <Swatch colour={s.bottom} />}{bottomPhrase(s)}</span>);
  if (s.headwear) pieces.push(<span key="hw">{s.headwear}</span>);
  if (s.face_covered) pieces.push(<span key="fc" className="text-sodium">face covered</span>);
  if (s.shoes && !compact) pieces.push(<span key="sh">{s.shoes}</span>);
  for (const item of s.items) pieces.push(<span key={item}>{item}</span>);
  if (s.height_min_cm && s.height_max_cm) pieces.push(<span key="h">about {s.height_min_cm}–{s.height_max_cm} cm</span>);
  if (s.build && !compact) pieces.push(<span key="w">{s.build} build</span>);
  if (s.colourless && !s.top && !s.bottom) pieces.push(<span key="n" className="text-haze-dim">night picture, no colours</span>);
  if (!pieces.length) return <span className="text-haze-dim">Nothing clear enough to note</span>;
  return <span className="flex flex-wrap gap-x-3 gap-y-1">{pieces}</span>;
}

function Sightings() {
  const { user } = useAuth();
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [day, setDay] = useState(today);
  const [camera, setCamera] = useState("");
  const [top, setTop] = useState("");
  const [bottom, setBottom] = useState("");
  const [item, setItem] = useState("");
  const [height, setHeight] = useState("");
  const [topType, setTopType] = useState("");
  const [bottomType, setBottomType] = useState("");
  const [headwear, setHeadwear] = useState("");
  const [result, setResult] = useState<SightingSearch | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Sighting | null>(null);

  useEffect(() => {
    api<Camera[]>("/cameras").then(setCameras).catch(() => setCameras([]));
  }, []);

  const search = useCallback(async () => {
    const [y, m, d] = day.split("-").map(Number);
    const from = new Date(y, m - 1, d), to = new Date(y, m - 1, d + 1);
    const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), limit: "200" });
    if (camera) query.set("camera", camera);
    if (top) query.set("top", top);
    if (bottom) query.set("bottom", bottom);
    if (item) query.set("item", item);
    if (/^\d{3}$/.test(height)) query.set("height", height);
    if (topType) query.set("top_type", topType);
    if (bottomType) query.set("bottom_type", bottomType);
    if (headwear) query.set("headwear", headwear);
    setError("");
    try {
      setResult(await api<SightingSearch>(`/sightings?${query}`));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [day, camera, top, bottom, item, height, topType, bottomType, headwear]);

  useEffect(() => {
    const timer = setTimeout(() => void search(), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const colours = result?.colours ?? [];
  const plainColours = colours.filter((c) => !c.startsWith("dark ") || c === "dark grey");
  const filtered = !!(camera || top || bottom || item || height || topType || bottomType || headwear);

  return (
    <>
      <PageHeader
        title="What people wore"
        context={result && (result.settings.appearance
          ? `Clothing colours, bags and heights the cameras noted. Kept for ${result.settings.retention_days} days.`
          : "Noting what people wear is switched off. Earlier sightings stay until they're deleted.")}
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-6">
        <Field label="Day">
          <Input type="date" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} className="tabular" />
        </Field>
        <Field label="Camera">
          <Select value={camera} onChange={(e) => setCamera(e.target.value)}>
            <option value="">All cameras</option>
            {cameras.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Top">
          <Select value={top} onChange={(e) => setTop(e.target.value)}>
            <option value="">Any colour</option>
            {plainColours.map((c) => <option key={c} value={c}>{capitalise(c)}</option>)}
          </Select>
        </Field>
        <Field label="Bottoms">
          <Select value={bottom} onChange={(e) => setBottom(e.target.value)}>
            <option value="">Any colour</option>
            {plainColours.map((c) => <option key={c} value={c}>{capitalise(c)}</option>)}
          </Select>
        </Field>
        <Field label="Carrying">
          <Select value={item} onChange={(e) => setItem(e.target.value)}>
            <option value="">Anything or nothing</option>
            {(result?.items ?? []).map((i) => <option key={i} value={i}>{capitalise(i)}</option>)}
          </Select>
        </Field>
        <Field label="Height (cm)">
          <Input inputMode="numeric" placeholder="e.g. 170" value={height} onChange={(e) => setHeight(e.target.value.replace(/\D/g, "").slice(0, 3))} className="tabular" />
        </Field>
        <Field label="Top is a">
          <Select value={topType} onChange={(e) => setTopType(e.target.value)}>
            <option value="">Anything</option>
            {(result?.top_types ?? []).map((t) => <option key={t} value={t}>{capitalise(garment(t))}</option>)}
          </Select>
        </Field>
        <Field label="Bottoms are">
          <Select value={bottomType} onChange={(e) => setBottomType(e.target.value)}>
            <option value="">Anything</option>
            {(result?.bottom_types ?? []).map((t) => <option key={t} value={t}>{capitalise(t)}</option>)}
          </Select>
        </Field>
        <Field label="Head or face">
          <Select value={headwear} onChange={(e) => setHeadwear(e.target.value)}>
            <option value="">Anything</option>
            {(result?.headwear ?? []).map((t) => <option key={t} value={t}>{capitalise(t)}</option>)}
          </Select>
        </Field>
      </div>
      <ErrorText>{error}</ErrorText>

      {result === null ? (
        <p className="text-sm text-haze">Loading…</p>
      ) : result.sightings.length === 0 ? (
        <EmptyState icon={<PersonIcon size={32} />} title={filtered ? "Nobody matches" : "Nobody was seen on this day"}>
          {filtered ? "Try fewer filters. Colours look different in different light, so a nearby colour may find them."
            : "People the cameras follow show up here with what they wore. Following people has to be on for the camera (see System)."}
        </EmptyState>
      ) : (
        <>
          <p className="mb-3 text-sm text-haze">
            {result.sightings.length === 200 ? "The latest 200 sightings" : `${result.sightings.length} ${result.sightings.length === 1 ? "sighting" : "sightings"}`}
          </p>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {result.sightings.map((s) => (
              <li key={s.id}>
                <button onClick={() => setOpen(s)}
                        className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-bezel/70 bg-console text-left transition hover:border-sodium/70">
                  <div className="flex h-44 items-center justify-center bg-night">
                    {s.has_photo
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={`/api/sightings/${s.id}/photo`} alt="" loading="lazy" className="h-full w-full object-contain" />
                      : <PersonIcon size={28} className="text-haze-dim" />}
                  </div>
                  <div className="flex flex-1 flex-col gap-1.5 p-3 text-sm">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="tabular font-medium">{timeRange(s)}</span>
                      <span className="truncate text-xs text-haze">{s.camera_name}</span>
                    </div>
                    <div className="text-xs text-haze"><Facts s={s} compact /></div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="mt-6 max-w-prose text-xs text-haze-dim">
        Only what can be seen is noted: clothes, headwear, shoes, what people carry and, on cameras placed on the
        map, a rough height. Nothing about skin, age or gender is kept. Colours are as the camera sees them and
        change with the light. Garments, headwear and shoes need an AI model (see the settings below). Every search
        is written to the audit log.
      </p>

      {user.is_administrator && result && <MemorySettingsCard settings={result.settings} onSaved={() => void search()} />}
      {user.is_administrator && <DescriberCard />}
      {open && <SightingDetail sighting={open} onOpen={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}

function SightingDetail({ sighting, onOpen, onClose }: { sighting: Sighting; onOpen: (s: Sighting) => void; onClose: () => void }) {
  const { user } = useAuth();
  const [similar, setSimilar] = useState<Sighting[] | null>(null);
  useEffect(() => {
    setSimilar(null);
    api<{ similar: Sighting[] }>(`/sightings/${sighting.id}/similar`).then((r) => setSimilar(r.similar)).catch(() => setSimilar([]));
  }, [sighting.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const recording = can(user, "recordings.view")
    ? `/recordings?${new URLSearchParams({ camera: sighting.camera_id, at: sighting.first_seen })}` : null;
  const date = new Date(sighting.first_seen).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  return (
    <div role="dialog" aria-modal="true" aria-label="Sighting" onClick={onClose}
         className="fixed inset-0 z-[2000] flex items-start justify-center overflow-y-auto bg-night/90 p-4 backdrop-blur-sm sm:items-center">
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-3xl rounded-xl border border-bezel bg-console p-5">
        <div className="flex flex-col gap-5 sm:flex-row">
          <div className="flex h-72 shrink-0 items-center justify-center rounded-lg bg-night sm:w-48">
            {sighting.has_photo
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={`/api/sightings/${sighting.id}/photo`} alt="The person as the camera saw them" className="h-full w-full object-contain" />
              : <PersonIcon size={32} className="text-haze-dim" />}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex items-start gap-3">
              <div>
                <p className="font-display text-xl font-semibold">{sighting.camera_name}</p>
                <p className="tabular text-sm text-haze">{date}, {timeRange(sighting)}</p>
              </div>
              <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md p-1.5 text-haze hover:bg-console-raised hover:text-phosphor"><CloseIcon size={18} /></button>
            </div>
            <div className="text-sm"><Facts s={sighting} /></div>
            <p className="text-xs text-haze-dim">
              {sighting.described_by === "local" ? "Clothes described by the local AI model."
                : sighting.described_by === "external" ? "Clothes described by the external AI service (the face was blurred before sending)."
                : "Colours and bags from the camera's own analysis."}
            </p>
            {recording && <Link href={recording} className="self-start text-sm text-sodium hover:underline">Watch the recording</Link>}
            <div className="mt-2 border-t border-bezel/60 pt-3">
              <p className="text-sm font-medium">Looked the same within 12 hours</p>
              <p className="mb-2 text-xs text-haze">Same colours, bags and height. Looking alike isn&apos;t proof it&apos;s the same person.</p>
              {similar === null ? <p className="text-sm text-haze">Looking…</p>
                : similar.length === 0 ? <p className="text-sm text-haze">Nobody else looked the same.</p>
                : (
                  <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
                    {similar.map((s) => (
                      <li key={s.id}>
                        <button onClick={() => onOpen(s)} className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-console-raised">
                          <span className="flex h-12 w-8 shrink-0 items-center justify-center overflow-hidden rounded bg-night">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {s.has_photo && <img src={`/api/sightings/${s.id}/photo`} alt="" className="h-full w-full object-cover" />}
                          </span>
                          <span className="tabular w-24 shrink-0 text-haze">{timeRange(s)}</span>
                          <span className="truncate">{s.camera_name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const RETENTION = [3, 7, 14, 30, 60, 90];

function MemorySettingsCard({ settings, onSaved }: { settings: MemorySettings; onSaved: () => void }) {
  const [error, setError] = useState("");
  async function save(changes: Partial<MemorySettings>) {
    setError("");
    try {
      await api("/memory-settings", { method: "PUT", body: changes });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Card title="Settings" className="mt-6 max-w-2xl">
      <div className="flex flex-col gap-4 text-sm">
        <div className="flex items-center gap-4">
          <div className="flex-1">
            <p className="font-medium">Note what people wear and carry</p>
            <p className="text-haze">Turned off, nothing new is noted and alerts no longer describe people.</p>
          </div>
          <Toggle label={settings.appearance ? "On" : "Off"} checked={settings.appearance} onChange={(on) => void save({ appearance: on })} />
        </div>
        <label className="flex flex-wrap items-center gap-2 border-t border-bezel/60 pt-4">
          <span className="text-haze">Delete sightings and face images after</span>
          <Select value={settings.retention_days} onChange={(e) => void save({ retention_days: Number(e.target.value) })} className="h-8 !w-auto py-0">
            {[...new Set([...RETENTION, settings.retention_days])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d} days</option>)}
          </Select>
          <span className="text-haze">(face images you choose to keep stay)</span>
        </label>
        <ErrorText>{error}</ErrorText>
      </div>
    </Card>
  );
}

// ---- face images ----

function FaceSheets() {
  const [data, setData] = useState<{ sheets: FaceSheet[]; unavailable: string | null } | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<{ sheets: FaceSheet[]; unavailable: string | null }>("/face-sheets").then(setData).catch((e: Error) => setError(e.message)), []);
  useEffect(() => {
    void load();
  }, [load]);
  const building = data?.sheets.some((s) => s.status === "queued" || s.status === "running");
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [building, load]);

  return (
    <>
      <PageHeader title="Face images" context="The best real frames of one person's face from a recording, and an image merged from them." />
      <ErrorText>{error}</ErrorText>
      {data?.unavailable && (
        <p className="mb-4 rounded-lg border border-sodium-dim/60 bg-sodium-wash px-4 py-3 text-sm text-[#f8cf86]">
          Face images can&apos;t be built right now. {data.unavailable}
        </p>
      )}
      {data === null ? <p className="text-sm text-haze">Loading…</p> : data.sheets.length === 0 ? (
        <EmptyState icon={<PersonIcon size={32} />} title="No face images yet"
                    action={<Link href="/recordings"><Button>Open recordings</Button></Link>}>
          Pause a recording where the person is in view, or open an alert&apos;s picture, and choose Build face image.
        </EmptyState>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.sheets.map((sheet) => {
            const picture = sheet.combined_count ? "combined" : sheet.frames[0]?.name;
            return (
              <li key={sheet.id}>
                <Link href={`/people/faces/${sheet.id}`}
                      className="flex gap-3 rounded-xl border border-bezel/70 bg-console p-3 transition hover:border-sodium/70">
                  <span className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-night">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {picture ? <img src={`/api/face-sheets/${sheet.id}/images/${picture}`} alt="" className="h-full w-full object-cover" />
                      : <PersonIcon size={24} className="text-haze-dim" />}
                  </span>
                  <span className="flex min-w-0 flex-col gap-1 text-sm">
                    <span className="truncate font-medium">{sheet.camera_name}</span>
                    <span className="tabular text-haze">{new Date(sheet.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span>
                    <span className="flex flex-wrap items-center gap-2"><FaceStatus sheet={sheet} />{sheet.kept && <Badge>Kept</Badge>}</span>
                    {(sheet.status === "queued" || sheet.status === "running") && <span className="text-xs text-haze">{progressText(sheet)}</span>}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
