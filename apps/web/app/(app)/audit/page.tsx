"use client";

import { useCallback, useEffect, useState } from "react";
import { AuditIcon, RefreshIcon } from "@/components/icons";
import { Button, EmptyState, ErrorText, PageHeader, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { Gate } from "@/lib/auth";
import { formatDay } from "@/lib/event-display";
import type { AuditEntry } from "@/lib/types";

const CATEGORIES = [
  { value: "", label: "Everything" },
  { value: "auth", label: "Sign-ins and passwords" },
  { value: "user", label: "Users" },
  { value: "user_type", label: "User types" },
  { value: "camera", label: "Cameras" },
  { value: "recording", label: "Recording views" },
  { value: "map", label: "Map settings" },
  { value: "sightings", label: "Searches for people" },
  { value: "face_sheet", label: "Face images" },
];

// Read as "<who> <action> <target>", e.g. "admin added camera Front gate". {target} places it mid-sentence.
const ACTIONS: Record<string, string> = {
  "auth.login": "signed in",
  "auth.login_failed": "failed to sign in as",
  "auth.login_refused": "was refused sign-in",
  "auth.logout": "signed out",
  "auth.password_changed": "changed their password",
  "user.created": "added user",
  "user.updated": "changed user",
  "user.password_reset": "reset the password of",
  "user.deleted": "deleted user",
  "user.profile_updated": "updated their profile",
  "user_type.created": "added user type",
  "user_type.updated": "changed user type",
  "user_type.deleted": "deleted user type",
  "alert_settings.updated": "changed the alert channels",
  "system.update_started": "started an update",
  "system.update_uploaded": "uploaded an update file",
  "system.update_settings": "changed the update settings",
  "camera.created": "added camera",
  "camera.updated": "changed camera",
  "camera.deleted": "deleted camera",
  "camera.calibrated": "placed {target} on the map",
  "camera.calibration_removed": "removed {target} from the map",
  "recording.viewed": "watched a recording of",
  "map.settings_updated": "changed the map settings",
  "alert.acknowledged": "said they're on the alert",
  "sightings.searched": "searched what people wore",
  "sightings.similar_viewed": "looked for people who looked like someone seen at",
  "memory_settings.updated": "changed how long people's descriptions are kept",
  "describer_settings.updated": "changed the AI clothing description settings",
  "describer_model.downloaded": "downloaded the local AI model",
  "face_sheet.requested": "started a face image on",
  "face_sheet.viewed": "looked at a face image from",
  "face_sheet.downloaded": "downloaded a face image from",
  "face_sheet.kept": "chose to keep a face image from",
  "face_sheet.unkept": "stopped keeping a face image from",
  "face_sheet.deleted": "deleted a face image from",
};

function describeDetails(entry: AuditEntry): string {
  const d = entry.details;
  if (entry.action === "recording.viewed" && typeof d.start === "string") {
    const minutes = Math.round(Number(d.duration_seconds ?? 0) / 60);
    return `from ${new Date(d.start).toLocaleString()} (${minutes} min)`;
  }
  if (entry.action === "sightings.searched") {
    const filters = [d.top && `${d.top} top`, d.bottom && `${d.bottom} bottoms`, d.item, d.height_cm && `about ${d.height_cm} cm`]
      .filter(Boolean).join(", ");
    return `${filters || "everyone"} on ${new Date(String(d.from)).toLocaleDateString()}: ${d.results} found`;
  }
  if (entry.action === "face_sheet.downloaded" && typeof d.file === "string") return d.file === "pdf" ? "as a PDF" : d.file;
  if (typeof d.reason === "string") return d.reason === "disabled" ? "The account is disabled" : "The account has expired";
  if (Array.isArray(d.fields) && d.fields.length) return `changed: ${d.fields.join(", ")}`;
  return "";
}

function Phrase({ phrase, target, muted }: { phrase: string; target: string | null; muted: boolean }) {
  const tone = muted ? "text-neutral-200" : "";
  const bold = target && <span className="font-semibold">{target}</span>;
  if (phrase.includes("{target}")) {
    const [before, after] = phrase.split("{target}");
    return <><span className={tone}>{before}</span>{bold ?? "a camera"}<span className={tone}>{after}</span></>;
  }
  return <><span className={tone}>{phrase}</span>{bold && <> {bold}</>}</>;
}

function AuditLog() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [category, setCategory] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async (before: string | null) => {
    setError("");
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (category) params.set("category", category);
      if (before) params.set("before", before);
      const page = await api<{ entries: AuditEntry[]; next_before: string | null }>(`/audit?${params}`);
      setEntries((prev) => (before ? [...prev, ...page.entries] : page.entries));
      setNextBefore(page.next_before);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [category]);

  useEffect(() => void load(null), [load]);

  let lastDay = "";
  return (
    <main className="max-w-5xl">
      <PageHeader
        title="Audit log"
        context="Sign-ins, changes and recording views, newest first."
        actions={
          <>
            <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Show">
              {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </Select>
            <Button onClick={() => void load(null)}><RefreshIcon size={16} />Refresh</Button>
          </>
        }
      />
      <ErrorText>{error}</ErrorText>
      {entries.length === 0 && !error ? (
        <EmptyState icon={<AuditIcon size={32} />} title="Nothing recorded yet">
          Entries appear here as people sign in, change settings and watch recordings.
        </EmptyState>
      ) : (
        <ol className="rounded-xl border border-bezel/70 bg-console">
          {entries.map((e) => {
            const day = formatDay(e.at);
            const showDay = day !== lastDay;
            lastDay = day;
            const failed = e.action.endsWith("_failed") || e.action.endsWith("_refused");
            const details = describeDetails(e);
            return (
              <li key={e.id}>
                {showDay && (
                  <div className="sticky top-0 border-b border-bezel/60 bg-console px-5 pt-4 pb-2 font-display text-base font-semibold tracking-wide text-haze first:rounded-t-xl">
                    {day}
                  </div>
                )}
                <div className="flex items-start gap-4 border-b border-bezel/40 px-5 py-3 last:border-0">
                  <time className="tabular w-16 shrink-0 pt-0.5 text-sm text-haze">
                    {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                  </time>
                  <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${failed ? "bg-tally" : e.action.startsWith("recording.") ? "bg-sodium" : "bg-bezel-strong"}`} />
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm ${failed ? "text-[#ff8d90]" : "text-phosphor"}`}>
                      <span className="font-semibold">{e.username ?? "Someone"}</span>{" "}
                      <Phrase phrase={ACTIONS[e.action] ?? e.action}
                              target={e.target_label && e.target_label !== e.username ? e.target_label : null} muted={!failed} />
                    </p>
                    {details && <p className="mt-0.5 text-xs text-haze">{details}</p>}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {nextBefore && <Button onClick={() => void load(nextBefore)} className="mt-4">Show older entries</Button>}
    </main>
  );
}

export default function AuditPage() {
  return (
    <Gate anyOf={["audit.view"]}>
      <AuditLog />
    </Gate>
  );
}
