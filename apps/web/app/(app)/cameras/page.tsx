"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button, Card, ErrorText, Field, Input, StatusDot } from "@/components/ui";
import { api } from "@/lib/api";
import { can, Gate, useAuth } from "@/lib/auth";
import { useSocketEvent } from "@/lib/socket";
import type { Camera, CameraStatus } from "@/lib/types";

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
}

function AddCameraForm({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [pathEdited, setPathEdited] = useState(false);
  const [source, setSource] = useState("");
  const [record, setRecord] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/cameras", { method: "POST", body: { name, stream_path: path, source_url: source, record } });
      setName(""); setPath(""); setPathEdited(false); setSource(""); setRecord(false);
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 md:grid-cols-2">
      <Field label="Name">
        <Input value={name} required placeholder="Front door"
               onChange={(e) => { setName(e.target.value); if (!pathEdited) setPath(slugify(e.target.value)); }} />
      </Field>
      <Field label="Stream path (can't be changed later)">
        <Input value={path} required pattern="[a-z0-9][a-z0-9-]*" placeholder="front-door"
               onChange={(e) => { setPath(e.target.value); setPathEdited(true); }} />
      </Field>
      <Field label='Source URL (or "publisher" to push a stream in with FFmpeg)'>
        <Input value={source} required placeholder="rtsp://user:password@192.168.1.10:554/stream1"
               onChange={(e) => setSource(e.target.value)} autoComplete="off" />
      </Field>
      <label className="flex items-center gap-2 self-end pb-2 text-sm">
        <input type="checkbox" checked={record} onChange={(e) => setRecord(e.target.checked)} />
        Record continuously
      </label>
      <div className="flex items-center gap-3 md:col-span-2">
        <Button type="submit" variant="primary" disabled={busy}>Add camera</Button>
        <ErrorText>{error}</ErrorText>
      </div>
    </form>
  );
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
    <li className="flex flex-col gap-2 border-b border-neutral-800 py-3 last:border-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StatusDot status={camera.status} />
        <div className="min-w-48 flex-1">
          <div className="font-medium">{camera.name}</div>
          <div className="text-xs text-neutral-500">
            /{camera.stream_path}{camera.source_url_masked ? ` · ${camera.source_url_masked}` : ""}
          </div>
        </div>
        {manage && <>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={camera.enabled} onChange={(e) => void update({ enabled: e.target.checked })} />
          Enabled
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={camera.record} onChange={(e) => void update({ record: e.target.checked })} />
          Record
        </label>
        </>}
        {calibrate && <Link href={`/cameras/${camera.id}/calibrate`}
              className="rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm font-medium hover:bg-neutral-800">
          Calibrate on map
        </Link>}
        {manage && <Button onClick={() => setEditing((v) => !v)}>{editing ? "Cancel" : "Edit"}</Button>}
        {manage && (confirmDelete ? (
          <span className="flex gap-2">
            <Button variant="danger" onClick={() => void remove()}>Delete camera and its events</Button>
            <Button onClick={() => setConfirmDelete(false)}>Keep</Button>
          </span>
        ) : (
          <Button onClick={() => setConfirmDelete(true)}>Delete</Button>
        ))}
      </div>
      {editing && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void update({ name, ...(source ? { source_url: source } : {}) });
          }}
        >
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
          <Field label="New source URL (leave empty to keep)">
            <Input value={source} onChange={(e) => setSource(e.target.value)} className="w-96" autoComplete="off" />
          </Field>
          <Button type="submit" variant="primary">Save</Button>
        </form>
      )}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

function CamerasManager() {
  const { user } = useAuth();
  // Adding cameras needs the right and access to all cameras (a new camera isn't in any camera list yet).
  const canAdd = can(user, "cameras.manage") && (user.is_administrator || user.camera_ids === null);
  const [cameras, setCameras] = useState<Camera[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<Camera[]>("/cameras").then(setCameras).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  useSocketEvent<{ id: string; status: CameraStatus }>("camera:status", ({ id, status }) => {
    setCameras((prev) => prev?.map((c) => (c.id === id ? { ...c, status } : c)) ?? prev);
  });

  return (
    <div className="flex flex-col gap-4">
      <Card title="Cameras">
        <ErrorText>{error}</ErrorText>
        {cameras?.length === 0 && <p className="text-sm text-neutral-500">No cameras yet.</p>}
        <ul>{cameras?.map((camera) => <CameraRow key={camera.id} camera={camera} onChanged={load} />)}</ul>
      </Card>
      {canAdd && (
        <Card title="Add a camera">
          <AddCameraForm onAdded={load} />
        </Card>
      )}
    </div>
  );
}

export default function CamerasPage() {
  return (
    <Gate anyOf={["cameras.manage", "cameras.calibrate"]}>
      <CamerasManager />
    </Gate>
  );
}
