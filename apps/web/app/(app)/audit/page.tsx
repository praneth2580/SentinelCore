"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, ErrorText, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { Gate } from "@/lib/auth";
import type { AuditEntry } from "@/lib/types";

const CATEGORIES = [
  { value: "", label: "Everything" },
  { value: "auth", label: "Sign-ins and passwords" },
  { value: "user", label: "Users" },
  { value: "user_type", label: "User types" },
  { value: "camera", label: "Cameras" },
  { value: "recording", label: "Recording views" },
  { value: "map", label: "Map settings" },
];

const ACTIONS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.login_failed": "Failed sign-in",
  "auth.login_refused": "Sign-in refused",
  "auth.logout": "Signed out",
  "auth.password_changed": "Changed own password",
  "user.created": "Added user",
  "user.updated": "Changed user",
  "user.password_reset": "Reset password of",
  "user.deleted": "Deleted user",
  "user.profile_updated": "Updated own profile",
  "user_type.created": "Added user type",
  "user_type.updated": "Changed user type",
  "user_type.deleted": "Deleted user type",
  "camera.created": "Added camera",
  "camera.updated": "Changed camera",
  "camera.deleted": "Deleted camera",
  "camera.calibrated": "Calibrated camera",
  "camera.calibration_removed": "Removed calibration of",
  "recording.viewed": "Watched recording of",
  "map.settings_updated": "Changed map settings",
};

function describeDetails(entry: AuditEntry): string {
  const d = entry.details;
  if (entry.action === "recording.viewed" && typeof d.start === "string") {
    const minutes = Math.round(Number(d.duration_seconds ?? 0) / 60);
    return `from ${new Date(d.start).toLocaleString()} (${minutes} min)`;
  }
  if (typeof d.reason === "string") return d.reason;
  if (Array.isArray(d.fields) && d.fields.length) return `changed: ${d.fields.join(", ")}`;
  return "";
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

  return (
    <main className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-medium">Audit log</h1>
        <Select value={category} onChange={(e) => setCategory(e.target.value)} className="ml-auto">
          {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
        <Button onClick={() => void load(null)}>Refresh</Button>
      </div>
      <ErrorText>{error}</ErrorText>
      <div className="overflow-x-auto rounded-lg border border-neutral-800">
        <table className="w-full text-left text-sm">
          <thead className="bg-neutral-900 text-neutral-400">
            <tr>
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Who</th>
              <th className="px-3 py-2 font-medium">What</th>
              <th className="px-3 py-2 font-medium">Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className="border-t border-neutral-800">
                <td className="whitespace-nowrap px-3 py-2 text-neutral-400">{new Date(e.at).toLocaleString()}</td>
                <td className="px-3 py-2">{e.username ?? <span className="text-neutral-500">unknown</span>}</td>
                <td className={`px-3 py-2 ${e.action.endsWith("_failed") || e.action.endsWith("_refused") ? "text-red-400" : ""}`}>
                  {ACTIONS[e.action] ?? e.action} {e.target_label && <b>{e.target_label}</b>}
                </td>
                <td className="px-3 py-2 text-xs text-neutral-400">{describeDetails(e)}</td>
              </tr>
            ))}
            {entries.length === 0 && !error && (
              <tr><td colSpan={4} className="px-3 py-4 text-neutral-500">Nothing recorded yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {nextBefore && <Button onClick={() => void load(nextBefore)} className="self-start">Load older</Button>}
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
