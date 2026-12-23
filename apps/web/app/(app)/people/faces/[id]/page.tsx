"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { FaceStatus } from "@/components/face-status";
import { ChevronLeftIcon, PersonIcon, TrashIcon } from "@/components/icons";
import { Button, Card, ErrorText, PageHeader, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { can, Gate, useAuth } from "@/lib/auth";
import { FACE_REASONS, progressText } from "@/lib/faces";
import type { FaceSheet } from "@/lib/types";

export default function FaceSheetPage() {
  return (
    <Gate anyOf={["faces.build"]}>
      <Sheet />
    </Gate>
  );
}

type Progress = Pick<FaceSheet, "id" | "status" | "stage" | "progress_done" | "progress_total" | "waiting_before">;

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function Sheet() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const [sheet, setSheet] = useState<FaceSheet | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(() => api<FaceSheet>(`/face-sheets/${id}`).then(setSheet).catch((e: Error) => setError(e.message)), [id]);
  useEffect(() => {
    void load();
  }, [load]);

  // While the engine works, only the progress is fetched; the finished sheet once it's done.
  const working = sheet && (sheet.status === "queued" || sheet.status === "running")
    && (!progress || progress.status === "queued" || progress.status === "running");
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(async () => {
      try {
        const p = await api<Progress>(`/face-sheets/${id}/progress`);
        setProgress(p);
        if (p.status === "done" || p.status === "failed") void load();
      } catch (err) {
        setError((err as Error).message);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [working, id, load]);

  async function setKept(kept: boolean) {
    try {
      setSheet(await api<FaceSheet>(`/face-sheets/${id}`, { method: "PATCH", body: { kept } }));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    try {
      await api(`/face-sheets/${id}`, { method: "DELETE", body: {} });
      router.push("/people#faces");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!sheet) return error ? <ErrorText>{error}</ErrorText> : <p className="text-sm text-haze">Loading…</p>;

  const live = progress && working ? { ...sheet, ...progress } : sheet;
  const finished = sheet.status === "done" || sheet.status === "failed";
  const reason = sheet.reason ? FACE_REASONS[sheet.reason] : null;
  const usable = sheet.frames.some((f) => f.usable);
  const canDelete = user.is_administrator || sheet.created_by === user.id;
  const recording = can(user, "recordings.view")
    ? `/recordings?${new URLSearchParams({ camera: sheet.camera_id, at: sheet.at })}` : null;
  const percent = live.progress_total ? Math.round((live.progress_done / live.progress_total) * 100) : 0;
  const stageShare = { clip: 0, people: 0.05, faces: 0.65, combining: 0.95 } as const;
  const overall = live.status === "queued" ? 0
    : Math.round(((stageShare[live.stage ?? "clip"] ?? 0) + (live.stage === "people" ? 0.6 : live.stage === "faces" ? 0.3 : 0) * percent / 100) * 100);

  return (
    <div className="max-w-5xl">
      <Link href="/people#faces" className="mb-3 inline-flex items-center gap-1 text-sm text-haze hover:text-phosphor">
        <ChevronLeftIcon size={16} />Face images
      </Link>
      <PageHeader
        title={`Face image, ${sheet.camera_name}`}
        context={<span className="tabular">
          {new Date(sheet.at).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" })}
          {" "}· built by {sheet.created_by_full_name || sheet.created_by_name || "a deleted user"}
        </span>}
        actions={finished && (
          <>
            {recording && <Link href={recording}><Button variant="ghost">Watch the recording</Button></Link>}
            <a href={`/api/face-sheets/${sheet.id}/pdf`} download><Button>Download PDF</Button></a>
          </>
        )}
      />
      <ErrorText>{error}</ErrorText>

      {!finished && (
        <Card>
          <div className="flex items-center gap-3">
            <FaceStatus sheet={live} />
            <p className="text-sm">{progressText(live)}</p>
          </div>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-night" role="progressbar" aria-valuenow={overall} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-sodium transition-[width] duration-700" style={{ width: `${Math.max(3, overall)}%` }} />
          </div>
          <p className="mt-3 text-xs text-haze">
            The AI engine looks at the {Math.round(sheet.clip_seconds)} seconds around this moment. You can leave this page; the face image keeps building.
          </p>
        </Card>
      )}

      {finished && reason && (
        <div className={`mb-5 rounded-lg border px-4 py-3 text-sm ${sheet.status === "failed" ? "border-tally/40 bg-tally-wash" : "border-bezel bg-console-raised"}`}>
          <p className="font-medium text-phosphor">{reason.title}</p>
          <p className="mt-0.5 text-haze">{reason.help}</p>
        </div>
      )}

      {finished && (
        <div className="flex flex-col gap-5">
          {sheet.combined_count > 0 && (
            <Card title="Combined image">
              <div className="flex flex-col gap-5 sm:flex-row">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/face-sheets/${sheet.id}/images/combined`} alt="The face, merged from several frames"
                     className="h-64 w-64 shrink-0 rounded-lg bg-night object-contain" />
                <div className="flex max-w-prose flex-col gap-3 text-sm text-haze">
                  <p>
                    Merged from {sheet.combined_count} of the real frames below, lined up on one another. It is
                    steadier than any one frame, but adds no detail and invents nothing.
                  </p>
                  <p>Use the real frames as the evidence; this image helps people recognise the face.</p>
                  <a href={`/api/face-sheets/${sheet.id}/images/combined?download`} download className="self-start text-sodium hover:underline">Download this image</a>
                </div>
              </div>
            </Card>
          )}

          {sheet.frames.length > 0 && (
            <Card title={usable ? "Best real frames" : "Clearest views found"}>
              {!usable && <p className="mb-3 text-sm text-haze">None of these is clear enough to use as a face, for the reason above.</p>}
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
                {sheet.frames.map((f) => (
                  <li key={f.name} className="flex flex-col gap-1.5">
                    <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-night">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/face-sheets/${sheet.id}/images/${f.name}`} alt={`Frame at ${time(f.at)}`} className="h-full w-full object-contain" />
                    </div>
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="tabular text-phosphor">{time(f.at)}</span>
                      <span className="text-haze">{Math.round(f.quality * 100)}%</span>
                    </div>
                    <div className="flex items-baseline justify-between text-xs text-haze">
                      <span>{f.width_px} px wide</span>
                      <a href={`/api/face-sheets/${sheet.id}/images/${f.name}?download`} download className="text-sodium hover:underline">Download</a>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-haze">
                Frames from the recording, unchanged, at the camera&apos;s own resolution. The percentage is how clear the face is:
                its size, sharpness, how directly it faces the camera and the light.
              </p>
            </Card>
          )}

          {sheet.frames.length === 0 && sheet.status === "failed" && (
            <div className="flex items-center gap-3 text-sm text-haze"><PersonIcon size={20} />No frames to show.</div>
          )}

          <div className="flex flex-wrap items-center gap-4 border-t border-bezel/60 pt-4 text-sm">
            {user.is_administrator && (
              <div className="flex items-center gap-3">
                <Toggle label="Keep" checked={sheet.kept} onChange={(on) => void setKept(on)} />
                <span className="text-haze">
                  {sheet.kept ? "Kept until someone deletes it." : "Deleted with the other sightings after the retention period. Keep it for an incident."}
                </span>
              </div>
            )}
            {canDelete && (
              confirmDelete ? (
                <span className="ml-auto flex items-center gap-2">
                  <span className="text-haze">Delete this face image for everyone?</span>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Keep it</Button>
                  <Button size="sm" variant="danger" onClick={() => void remove()}>Delete</Button>
                </span>
              ) : (
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setConfirmDelete(true)}><TrashIcon size={16} />Delete</Button>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
