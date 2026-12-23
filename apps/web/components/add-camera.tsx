"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CameraIcon, CloseIcon, RefreshIcon, SearchIcon } from "@/components/icons";
import { Badge, Button, Card, ErrorText, Field, IconButton, Input, Toggle } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import type { DiscoveryResult, FoundCamera } from "@/lib/types";

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
}

const KIND_HINT: Record<FoundCamera["kind"], string> = {
  onvif: "Network camera",
  ipwebcam: "Phone camera app",
  rtsp: "Network camera",
};

/** Adding one found camera: its name and, if it has one, its login. */
function ConnectForm({ camera, onAdded, onCancel }: { camera: FoundCamera; onAdded: () => void; onCancel: () => void }) {
  const [name, setName] = useState(camera.name === "Camera" ? "" : camera.name);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [record, setRecord] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/cameras/discover/add", { method: "POST", body: { host: camera.host, name: name.trim() || undefined, username, password, record } });
      onAdded();
    } catch (err) {
      setError((err as Error).message);
      if (err instanceof ApiError && (err.reason === "login_needed" || err.reason === "login_wrong")) usernameRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 grid gap-4 rounded-lg border border-bezel bg-night/40 p-4 md:grid-cols-2">
      <Field label="Name" hint="What people will see, e.g. Front gate" className="md:col-span-2">
        <Input value={name} placeholder={camera.name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label="Username" hint="The camera's own login. Leave both empty if it has none.">
        <Input ref={usernameRef} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} placeholder="admin" />
      </Field>
      <Field label="Password">
        <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
      </Field>
      <div className="flex flex-wrap items-center gap-4 md:col-span-2">
        <Toggle label="Record continuously" checked={record} onChange={setRecord} />
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "Connecting…" : "Connect and add"}</Button>
        </div>
      </div>
      {busy && <p className="text-sm text-haze md:col-span-2">Asking the camera for its video. This can take up to half a minute.</p>}
      <div className="md:col-span-2"><ErrorText>{error}</ErrorText></div>
    </form>
  );
}

/** The fallback: the camera's stream address, typed in. */
function ManualForm({ onAdded, onCancel }: { onAdded: () => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [pathEdited, setPathEdited] = useState(false);
  const [source, setSource] = useState("");
  const [smaller, setSmaller] = useState("");
  const [record, setRecord] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/cameras", { method: "POST", body: { name, stream_path: path, source_url: source, analysis_source_url: smaller.trim() || null, record } });
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4 md:grid-cols-2">
      <Field label="Name" hint="What people will see, e.g. Front gate">
        <Input value={name} required placeholder="Front gate" autoFocus
               onChange={(e) => { setName(e.target.value); if (!pathEdited) setPath(slugify(e.target.value)); }} />
      </Field>
      <Field label="Stream name" hint="Lowercase letters, digits and dashes. Can't be changed later.">
        <Input value={path} required pattern="[a-z0-9][a-z0-9-]*" placeholder="front-gate"
               onChange={(e) => { setPath(e.target.value); setPathEdited(true); }} />
      </Field>
      <Field label="Stream address" className="md:col-span-2"
             hint='From the camera maker, e.g. rtsp://user:password@192.168.1.10:554/stream1. Use "publisher" to push a stream in with FFmpeg.'>
        <Input value={source} required placeholder="rtsp://user:password@192.168.1.10:554/stream1"
               onChange={(e) => setSource(e.target.value)} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Smaller stream address (optional)" className="md:col-span-2"
             hint="Most cameras also send a smaller picture, often the same address ending in stream2, 102 or subtype=1. People are looked for in it, which takes far less of this computer's time; recordings keep full quality.">
        <Input value={smaller} placeholder="rtsp://user:password@192.168.1.10:554/stream2"
               onChange={(e) => setSmaller(e.target.value)} autoComplete="off" spellCheck={false} />
      </Field>
      <div className="flex flex-wrap items-center gap-4 md:col-span-2">
        <Toggle label="Record continuously" checked={record} onChange={setRecord} />
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>Back</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "Adding camera" : "Add camera"}</Button>
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export function AddCamera({ onAdded, onCancel }: { onAdded: () => void; onCancel: () => void }) {
  const [result, setResult] = useState<DiscoveryResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [ip, setIp] = useState("");
  const [manual, setManual] = useState(false);

  const search = useCallback(async (address?: string) => {
    setSearching(true);
    setError("");
    try {
      const r = await api<DiscoveryResult>(`/cameras/discover${address ? `?ip=${encodeURIComponent(address)}` : ""}`);
      setResult(r);
      const fresh = r.cameras.filter((c) => !c.added_as);
      if (address) setChosen(r.cameras.find((c) => c.host === address && !c.added_as)?.host ?? null);
      else if (fresh.length === 1) setChosen(fresh[0].host);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => { void search(); }, [search]);

  const close = <IconButton label="Close" onClick={onCancel}><CloseIcon size={18} /></IconButton>;

  if (manual) {
    return (
      <Card title="Add a camera by its address" actions={close} className="mb-5 animate-sheet">
        <ManualForm onAdded={onAdded} onCancel={() => setManual(false)} />
      </Card>
    );
  }

  const cameras = result?.cameras ?? [];
  const searchedIp = ip.trim();

  return (
    <Card title="Add a camera" actions={close} className="mb-5 animate-sheet">
      <div className="flex flex-col gap-4">
        {searching ? (
          <div role="status" className="flex items-center gap-3 text-sm text-haze">
            <span className="h-2 w-2 animate-pulse rounded-full bg-sodium" />
            Looking for cameras on your network. This takes about 10 seconds.
          </div>
        ) : result && (
          <p className="max-w-prose text-sm text-haze">
            {cameras.length === 0
              ? result.searched.length === 0
                ? "SentinelCore doesn't know which network your cameras are on yet. Enter one camera's address below and it will look there."
                : "No cameras found. Check the camera is switched on and connected to the same network as this computer, then search again."
              : `Found ${cameras.length} ${cameras.length === 1 ? "camera" : "cameras"}. Choose one to add.`}
          </p>
        )}

        {cameras.length > 0 && (
          <ul className="flex flex-col gap-2">
            {cameras.map((c) => (
              <li key={c.host} className={`rounded-lg border px-4 py-3 ${chosen === c.host ? "border-sodium/50 bg-console-raised" : "border-bezel/70"}`}>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <CameraIcon size={20} className="shrink-0 text-haze" />
                  <div className="min-w-40 flex-1">
                    <div className="font-medium text-phosphor">{c.name}</div>
                    <div className="tabular text-sm text-haze">{c.host} <span className="text-haze-dim">{KIND_HINT[c.kind]}</span></div>
                  </div>
                  {c.added_as ? (
                    <Badge>Added as {c.added_as}</Badge>
                  ) : chosen !== c.host ? (
                    <Button onClick={() => setChosen(c.host)}>Add</Button>
                  ) : null}
                </div>
                {chosen === c.host && !c.added_as && (
                  <ConnectForm camera={c} onAdded={onAdded} onCancel={() => setChosen(null)} />
                )}
              </li>
            ))}
          </ul>
        )}

        <ErrorText>{error}</ErrorText>

        <div className="flex flex-col gap-3 border-t border-bezel/70 pt-4">
          <form onSubmit={(e) => { e.preventDefault(); if (searchedIp) void search(searchedIp); }}>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Not listed? Enter the camera's address" className="min-w-56 flex-1">
                <Input value={ip} onChange={(e) => setIp(e.target.value)} inputMode="decimal" placeholder="192.168.1.45" spellCheck={false} />
              </Field>
              <Button type="submit" disabled={searching || !searchedIp}><SearchIcon size={16} />Look there</Button>
            </div>
            <p className="mt-1.5 text-xs text-haze-dim">Shown in the camera&apos;s app or your router&apos;s list of devices, e.g. 192.168.1.45</p>
          </form>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" disabled={searching} onClick={() => void search()}><RefreshIcon size={16} />Search again</Button>
            <Button variant="ghost" onClick={() => setManual(true)}>Use a stream address instead</Button>
          </div>
        </div>
      </div>
    </Card>
  );
}
