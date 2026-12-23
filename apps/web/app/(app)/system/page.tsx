"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { AiCapabilitiesCard } from "@/components/ai-capabilities";
import { Badge, Button, Card, ErrorText, PageHeader, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatBytes, timeAgo } from "@/lib/format";
import type { SystemStatus, UpdateJob, UpdateJobState } from "@/lib/types";

const RESULT: Record<UpdateJobState, { tone: "signal" | "sodium" | "tally" | "neutral"; label: string }> = {
  running: { tone: "sodium", label: "Updating" },
  succeeded: { tone: "signal", label: "Updated" },
  rolled_back: { tone: "sodium", label: "Went back" },
  failed: { tone: "tally", label: "Failed" },
  interrupted: { tone: "tally", label: "Stopped" },
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** Release notes are short Markdown: paragraphs and "- " lists. */
function Notes({ text }: { text: string }) {
  if (!text.trim()) return <p className="text-sm text-haze">This release has no notes.</p>;
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={blocks.length} className="list-disc space-y-1 pl-5 marker:text-haze-dim">{list.map((l, i) => <li key={i}>{l}</li>)}</ul>);
    list = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^[-*] /.test(line)) list.push(line.slice(2));
    else {
      flush();
      if (line.startsWith("#")) blocks.push(<p key={blocks.length} className="font-medium text-phosphor">{line.replace(/^#+\s*/, "")}</p>);
      else if (line) blocks.push(<p key={blocks.length}>{line}</p>);
    }
  }
  flush();
  return <div className="flex max-w-prose flex-col gap-2 text-sm text-haze">{blocks}</div>;
}

function Steps({ job }: { job: UpdateJob }) {
  return (
    <ol className="flex flex-col gap-2.5">
      {job.steps.map((s) => (
        <li key={s.id} className={`flex items-center gap-3 text-sm ${s.state === "running" ? "text-phosphor" : s.state === "failed" ? "text-[#ff8d90]" : s.state === "done" ? "text-haze" : "text-haze-dim"}`}>
          <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full border-2
            ${s.state === "running" ? "animate-tally border-sodium bg-sodium" : s.state === "done" ? "border-signal bg-signal" : s.state === "failed" ? "border-tally bg-tally" : "border-bezel-strong"}`} />
          <span className={s.state === "skipped" ? "line-through" : ""}>{s.label}</span>
          <span className="sr-only">({s.state})</span>
        </li>
      ))}
    </ol>
  );
}

export default function SystemPage() {
  const { user } = useAuth();
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [error, setError] = useState("");
  const [unreachable, setUnreachable] = useState(false);
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const loadedVersion = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const s = await api<SystemStatus>("/system");
      setStatus(s);
      setUnreachable(false);
      loadedVersion.current ??= s.version;
    } catch {
      // During an update the backend restarts; keep showing the last state.
      setUnreachable(true);
    }
  }, []);

  const job = status?.job ?? null;
  const updating = job?.state === "running" || unreachable && busy === "apply";
  const working = updating || !!status?.busy || uploadPct !== null;

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), working ? 2500 : 30000);
    return () => clearInterval(timer);
  }, [load, working]);

  // A finished update that changed the version: the portal itself was replaced, so reload it.
  const newVersion = status && loadedVersion.current && status.version !== loadedVersion.current && job?.state === "succeeded";
  useEffect(() => {
    if (newVersion) {
      const t = setTimeout(() => window.location.reload(), 4000);
      return () => clearTimeout(t);
    }
  }, [newVersion]);

  if (!user.is_administrator) return <p className="text-sm text-haze">Only Administrators can see this page.</p>;

  async function act(name: string, fn: () => Promise<unknown>) {
    setBusy(name);
    setError("");
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      if (name !== "apply") setBusy("");
    }
  }

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.name.endsWith(".scbundle")) {
      setError("Choose a SentinelCore update file: its name ends in .scbundle.");
      return;
    }
    setError("");
    setUploadPct(0);
    try {
      // In pieces: the portal forwards at most a few MB per request, and a dropped piece is just sent again.
      const { id, chunk_size } = await api<{ id: string; chunk_size: number }>("/system/update/upload", { method: "POST", body: { size: file.size } });
      let offset = 0;
      let failures = 0;
      while (offset < file.size) {
        const piece = file.slice(offset, offset + chunk_size);
        const res = await fetch(`/api/system/update/upload/${id}?offset=${offset}`, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream", "x-sentinelcore-upload": "1" },
          body: piece,
          credentials: "same-origin",
        }).catch(() => null);
        const data = res ? ((await res.json().catch(() => ({}))) as { received?: number; error?: string }) : {};
        if (res?.ok && typeof data.received === "number") {
          offset = data.received;
          failures = 0;
        } else if (res && res.status !== 409 && res.status !== 400 && res.status !== 502 || ++failures > 5) {
          throw new Error(data.error ?? "The upload was interrupted. Check the connection and try again.");
        } else {
          // Carry on from wherever the updater says it got to.
          if (typeof data.received === "number") offset = data.received;
          await new Promise((r) => setTimeout(r, 1000 * failures));
        }
        setUploadPct(Math.floor((offset / file.size) * 100));
      }
      await api(`/system/update/upload/${id}/done`, { method: "POST" });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploadPct(null);
      void load();
    }
  }

  const versionText = status ? (status.version === "dev" ? "Built from source" : `SentinelCore ${status.version}`) : "";

  return (
    <main className="max-w-4xl">
      <PageHeader title="System" context={versionText} />
      <ErrorText>{error}</ErrorText>
      {!updating && <div className="mb-5"><AiCapabilitiesCard /></div>}
      {!status ? (
        <p className="text-sm text-haze">Loading…</p>
      ) : !status.managed ? (
        <Card title="Updates">
          <p className="max-w-prose text-sm text-haze">
            This copy of SentinelCore runs from its source code, so it&apos;s updated there: get the new version with git, then run{" "}
            <code className="text-phosphor">docker compose up -d --build</code>. Copies set up with SentinelCore Setup update from this page.
          </p>
        </Card>
      ) : (
        <div className="flex flex-col gap-5">
          {status.updater_error && !updating && (
            <p role="status" className="rounded-lg border border-bezel bg-console-raised px-4 py-3 text-sm text-haze">
              {status.updater_error} Updates are unavailable until it&apos;s back; SentinelCore itself keeps working.
            </p>
          )}

          {job && job.kind === "update" && (updating || job.finished_at && Date.now() - new Date(job.finished_at).getTime() < 6 * 3600_000) && (
            <UpdateProgress job={job} unreachable={unreachable} reloading={!!newVersion} />
          )}

          {!updating && (
            <Card title="Updates">
              {status.available ? (
                <div className="flex flex-col gap-4">
                  <div>
                    <h3 className="font-display text-xl font-semibold text-phosphor">Version {status.available.version} is ready to install</h3>
                    <p className="mt-1 text-sm text-haze">
                      Released {formatDate(status.available.released_at)}.{" "}
                      {status.available.source === "file" ? "Loaded from an update file." : "It's downloaded when you start the update."}
                    </p>
                  </div>
                  <Notes text={status.available.notes} />
                  {status.history?.some((h) => h.to === status.available!.version && h.state === "rolled_back") && (
                    <p className="max-w-prose rounded-lg border border-tally/30 bg-tally/10 px-3 py-2 text-sm text-phosphor">
                      This version didn&apos;t start properly last time, and SentinelCore went back to {status.version}. Trying again
                      is safe, but unless something has changed on this computer it&apos;s likely to go back again.
                    </p>
                  )}
                  <p className="max-w-prose text-sm text-haze">
                    Updating takes a few minutes. SentinelCore backs up its database first; live view and recording pause while it restarts.
                    If the new version doesn&apos;t start properly, SentinelCore goes back to version {status.version} by itself.
                  </p>
                  {confirming ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-sodium/30 bg-sodium-wash/40 p-3">
                      <span className="mr-2 text-sm text-phosphor">SentinelCore will be unavailable for a few minutes.</span>
                      <Button variant="primary" disabled={!!busy || !!status.busy}
                              onClick={() => act("apply", () => api("/system/update/apply", { method: "POST", body: { version: status.available!.version } })).then(() => setConfirming(false))}>
                        Update now
                      </Button>
                      <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
                    </div>
                  ) : (
                    <div><Button variant="primary" disabled={!!status.busy} onClick={() => setConfirming(true)}>Update to {status.available.version}</Button></div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-4">
                  <div className="min-w-0 flex-1">
                    <CheckSummary status={status} />
                  </div>
                  <Button disabled={!!busy || !!status.busy || !status.release_source} onClick={() => act("check", () => api("/system/update/check", { method: "POST" }))}>
                    {busy === "check" || status.busy === "checking" ? "Checking…" : "Check for updates"}
                  </Button>
                </div>
              )}
              {status.release_source && (
                <div className="mt-5 border-t border-bezel/70 pt-4">
                  <Toggle label="Check for updates once a day" checked={!!status.auto_check} disabled={busy === "settings"}
                          onChange={(v) => act("settings", () => api("/system/update/settings", { method: "PUT", body: { auto_check: v } }))} />
                  <p className="mt-1.5 pl-[46px] text-xs text-haze-dim">
                    Asks {status.release_source} whether a new version is out. Nothing about your cameras or people is sent.
                  </p>
                </div>
              )}
            </Card>
          )}

          {!updating && (
            <Card title="Update from a file">
              <p className="max-w-prose text-sm text-haze">
                For a computer without internet: download the update file for this computer
                {status.platform ? <> (it ends in <span className="text-phosphor">{status.platform.replace("/", "-")}.scbundle</span>)</> : null} on
                another one, copy it over, and choose it here. It&apos;s checked before anything is installed.
              </p>
              <input ref={fileRef} type="file" accept=".scbundle" className="sr-only" onChange={upload} tabIndex={-1} aria-hidden="true" />
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button disabled={uploadPct !== null || !!status.busy} onClick={() => fileRef.current?.click()}>Choose update file</Button>
                {uploadPct !== null && (
                  <div className="flex min-w-48 flex-1 items-center gap-3" role="status">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-console-raised">
                      <div className="h-full rounded-full bg-sodium transition-[width]" style={{ width: `${uploadPct}%` }} />
                    </div>
                    <span className="tabular text-sm text-haze">Uploading {uploadPct}%</span>
                  </div>
                )}
                {uploadPct === null && status.upload && Date.now() - new Date(status.upload.at).getTime() < 24 * 3600_000 && (
                  <span role="status" className={`text-sm ${status.upload.state === "failed" ? "text-[#ff8d90]" : status.upload.state === "ready" ? "text-signal" : "text-haze"}`}>
                    {status.upload.message}{["receiving", "verifying", "loading"].includes(status.upload.state) ? "…" : ""}
                  </span>
                )}
              </div>
            </Card>
          )}

          {(status.history?.length ?? 0) > 0 && (
            <Card title="Past updates" padded={false}>
              <ul className="divide-y divide-bezel/60 border-t border-bezel/60">
                {status.history!.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                    <span className="tabular font-medium text-phosphor">{h.from} to {h.to}</span>
                    <Badge tone={RESULT[h.state].tone}>{RESULT[h.state].label}</Badge>
                    <span className="text-haze">{formatDate(h.started_at)}</span>
                    <span className="text-haze-dim">{h.source === "file" ? "From a file" : "Downloaded"}</span>
                    {h.error && h.state !== "succeeded" && <span className="w-full text-xs text-haze-dim">{h.error}</span>}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {(status.backups?.length ?? 0) > 0 && (
            <Card title="Database backups">
              <p className="max-w-prose text-sm text-haze">
                SentinelCore backs up its database before each update and keeps the last five, in the updater&apos;s storage on this computer.
                The newest is from {formatDate(status.backups![0].at)} ({formatBytes(status.backups![0].size)}).
              </p>
            </Card>
          )}
        </div>
      )}
    </main>
  );
}

function CheckSummary({ status }: { status: SystemStatus }) {
  const c = status.last_check;
  if (!status.release_source) {
    return <p className="text-sm text-haze">This copy isn&apos;t set up to look for new versions online. Use an update file below.</p>;
  }
  if (!c) return <p className="text-sm text-haze">SentinelCore hasn&apos;t checked for a new version yet.</p>;
  if (!c.ok) {
    return (
      <>
        <p className="font-medium text-phosphor">Couldn&apos;t check for updates</p>
        <p className="mt-0.5 text-sm text-haze">{c.error}. Checked {timeAgo(c.at)}.</p>
      </>
    );
  }
  return (
    <>
      <p className="font-medium text-phosphor">SentinelCore is up to date</p>
      <p className="mt-0.5 text-sm text-haze">Version {status.version} is the newest. Checked {timeAgo(c.at)}.</p>
    </>
  );
}

function UpdateProgress({ job, unreachable, reloading }: { job: UpdateJob; unreachable: boolean; reloading: boolean }) {
  const running = job.state === "running";
  const title = running
    ? `Updating to version ${job.to}`
    : job.state === "succeeded" ? `Updated to version ${job.to}`
    : job.state === "rolled_back" ? `The update to ${job.to} didn't work`
    : `The update to ${job.to} stopped`;
  return (
    <Card title={title} className={job.state === "failed" || job.state === "interrupted" ? "border-tally/40" : running ? "border-sodium/40" : ""}>
      <div className="flex flex-col gap-4">
        {running && (
          <p role="status" className="text-sm text-haze">
            {unreachable
              ? "SentinelCore is restarting. This page reconnects by itself."
              : `${job.message}. SentinelCore restarts during the update; this page reconnects by itself.`}
          </p>
        )}
        {job.state === "succeeded" && (
          <p role="status" className="text-sm text-haze">{reloading ? "Reloading the page to use the new version…" : `Finished ${formatDate(job.finished_at!)}.`}</p>
        )}
        {job.state === "rolled_back" && (
          <p className="max-w-prose text-sm text-haze">
            SentinelCore went back to version {job.from} by itself, with its database as it was before the update. What went wrong: {job.error}
          </p>
        )}
        {(job.state === "failed" || job.state === "interrupted") && (
          <p className="max-w-prose text-sm text-haze">
            {job.message}. {job.error}. If SentinelCore isn&apos;t working, run SentinelCore Setup on this computer and choose Restart.
          </p>
        )}
        <Steps job={job} />
        {job.log.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-haze hover:text-phosphor">Details</summary>
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg border border-bezel bg-night p-3 text-xs leading-relaxed whitespace-pre-wrap text-haze">
              {job.log.join("\n")}
            </pre>
          </details>
        )}
      </div>
    </Card>
  );
}
