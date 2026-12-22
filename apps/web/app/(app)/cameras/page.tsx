"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CameraIcon, CloseIcon, EditIcon, PinIcon, PlusIcon, TrashIcon } from "@/components/icons";
import {
  Badge, Button, Card, EmptyState, ErrorText, Field, IconButton, Input, PageHeader, StatusDot, Toggle,
} from "@/components/ui";
import { api } from "@/lib/api";
import { can, Gate, useAuth } from "@/lib/auth";
import { useSocketEvent } from "@/lib/socket";
import type { Camera, CameraStatus } from "@/lib/types";

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
}

function AddCameraForm({ onAdded, onCancel }: { onAdded: () => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [pathEdited, setPathEdited] = useState(false);
  const [source, setSource] = useState("");
  const [record, setRecord] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/cameras", { method: "POST", body: { name, stream_path: path, source_url: source, record } });
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Add a camera" actions={<IconButton label="Close" onClick={onCancel}><CloseIcon size={18} /></IconButton>} className="mb-5 animate-sheet">
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-2">
        <Field label="Name" hint="What people will see, e.g. Front gate">
          <Input value={name} required placeholder="Front gate" autoFocus
                 onChange={(e) => { setName(e.target.value); if (!pathEdited) setPath(slugify(e.target.value)); }} />
        </Field>
        <Field label="Stream name" hint="Lowercase letters, digits and dashes. Can't be changed later.">
          <Input value={path} required pattern="[a-z0-9][a-z0-9-]*" placeholder="front-gate"
                 onChange={(e) => { setPath(e.target.value); setPathEdited(true); }} />
        </Field>
        <Field label="Camera address" className="md:col-span-2"
               hint='The RTSP address from the camera, e.g. rtsp://user:password@192.168.1.10:554/stream1. Use "publisher" to push a stream in with FFmpeg.'>
          <Input value={source} required placeholder="rtsp://user:password@192.168.1.10:554/stream1"
                 onChange={(e) => setSource(e.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
        <div className="flex flex-wrap items-center gap-4 md:col-span-2">
          <Toggle label="Record continuously" checked={record} onChange={setRecord} />
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy}>{busy ? "Adding camera" : "Add camera"}</Button>
          </div>
        </div>
        <ErrorText>{error}</ErrorText>
      </form>
    </Card>
  );
}

function Thumbnail({ camera }: { camera: Camera }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="relative hidden aspect-video w-28 shrink-0 overflow-hidden rounded-md bg-black ring-1 ring-bezel sm:block">
      {!failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/cameras/${camera.id}/snapshot`} alt="" className="h-full w-full object-cover"
             onError={() => setFailed(true)} />
      ) : (
        <div className="flex h-full items-center justify-center text-haze-dim"><CameraIcon size={22} /></div>
      )}
    </div>
  );
}

function statusBadge(camera: Camera) {
  if (!camera.enabled) return <Badge>Turned off</Badge>;
  if (camera.status === "online") return <Badge tone="signal"><StatusDot status="online" />Online</Badge>;
  if (camera.status === "offline") return <Badge tone="tally">No signal</Badge>;
  return <Badge>Connecting</Badge>;
}

function CameraRow({ camera, onChanged }: { camera: Camera; onChanged: () => void }) {
  const { user } = useAuth();
  const manage = can(user, "cameras.manage");
  const calibrate = can(user, "cameras.calibrate");
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(camera.name);
  const [source, setSource] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");

  async function update(body: Record<string, unknown>) {
    setError("");
    try {
      await api(`/cameras/${camera.id}`, { method: "PATCH", body });
      setEditing(false);
      setSource("");
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    try {
      await api(`/cameras/${camera.id}`, { method: "DELETE" });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <li className="border-b border-bezel/60 px-5 py-4 last:border-0">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Thumbnail camera={camera} />
        <div className="min-w-48 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-display text-lg font-semibold tracking-wide">{camera.name}</span>
            {statusBadge(camera)}
          </div>
          <div className="mt-0.5 truncate text-sm text-haze">
            {camera.source_url_masked ?? `/${camera.stream_path}`}
          </div>
        </div>
        {manage && (
          <div className="flex items-center gap-5">
            <Toggle label="On" checked={camera.enabled} onChange={(enabled) => void update({ enabled })} />
            <Toggle label="Recording" checked={camera.record} onChange={(record) => void update({ record })} />
          </div>
        )}
        <div className="flex items-center gap-1">
          {calibrate && (
            <Link href={`/cameras/${camera.id}/calibrate`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-haze transition-colors hover:bg-console-raised hover:text-phosphor">
              <PinIcon size={16} />Place on map
            </Link>
          )}
          {manage && (
            <>
              <IconButton label={editing ? "Stop editing" : "Edit"} active={editing} onClick={() => setEditing((v) => !v)}>
                <EditIcon size={17} />
              </IconButton>
              <IconButton label="Delete" onClick={() => setConfirmDelete(true)} className="hover:text-[#ff8d90]">
                <TrashIcon size={17} />
              </IconButton>
            </>
          )}
        </div>
      </div>

      {confirmDelete && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-tally/40 bg-tally-wash px-4 py-3 text-sm">
          <span className="flex-1">Delete {camera.name}? Its events go too. Recordings already on disk are kept until they expire.</span>
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Keep camera</Button>
          <Button size="sm" variant="danger" onClick={() => void remove()}>Delete camera</Button>
        </div>
      )}

      {editing && (
        <form className="mt-4 grid gap-4 rounded-lg bg-console-raised/60 p-4 md:grid-cols-[1fr_2fr_auto] md:items-end"
              onSubmit={(e) => { e.preventDefault(); void update({ name, ...(source ? { source_url: source } : {}) }); }}>
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
          <Field label="New camera address" hint="Leave empty to keep the current one">
            <Input value={source} onChange={(e) => setSource(e.target.value)} autoComplete="off" spellCheck={false}
                   placeholder="rtsp://user:password@192.168.1.10:554/stream1" />
          </Field>
          <Button type="submit" variant="primary">Save changes</Button>
        </form>
      )}
      {error && <div className="mt-2"><ErrorText>{error}</ErrorText></div>}
    </li>
  );
}

function CamerasManager() {
  const { user } = useAuth();
  // Adding cameras needs the right and access to all cameras (a new camera isn't in any camera list yet).
  const canAdd = can(user, "cameras.manage") && (user.is_administrator || user.camera_ids === null);
  const [cameras, setCameras] = useState<Camera[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<Camera[]>("/cameras").then(setCameras).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  useSocketEvent<{ id: string; status: CameraStatus }>("camera:status", ({ id, status }) => {
    setCameras((prev) => prev?.map((c) => (c.id === id ? { ...c, status } : c)) ?? prev);
  });

  const recording = cameras?.filter((c) => c.enabled && c.record).length ?? 0;

  return (
    <>
      <PageHeader
        title="Cameras"
        context={cameras && cameras.length > 0 && (
          <span className="tabular">{cameras.length} camera{cameras.length === 1 ? "" : "s"}, {recording} recording</span>
        )}
        actions={canAdd && !adding && (
          <Button variant="primary" onClick={() => setAdding(true)}><PlusIcon size={17} />Add camera</Button>
        )}
      />
      {adding && <AddCameraForm onAdded={() => { setAdding(false); load(); }} onCancel={() => setAdding(false)} />}
      <ErrorText>{error}</ErrorText>
      {cameras?.length === 0 && !adding && (
        <EmptyState icon={<CameraIcon size={32} />} title="No cameras yet"
                    action={canAdd && <Button variant="primary" onClick={() => setAdding(true)}><PlusIcon size={17} />Add camera</Button>}>
          Add a camera with its RTSP address. SentinelCore keeps the connection up, records it if you want, and shows it on the Live page.
        </EmptyState>
      )}
      {cameras && cameras.length > 0 && (
        <ul className="rounded-xl border border-bezel/70 bg-console">
          {cameras.map((camera) => <CameraRow key={camera.id} camera={camera} onChanged={load} />)}
        </ul>
      )}
    </>
  );
}

export default function CamerasPage() {
  return (
    <Gate anyOf={["cameras.manage", "cameras.calibrate"]}>
      <div className="max-w-6xl"><CamerasManager /></div>
    </Gate>
  );
}
