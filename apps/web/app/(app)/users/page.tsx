"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Button, Card, ErrorText, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { Gate, useAuth } from "@/lib/auth";
import type { Camera, ManagedUser, Permission, PermissionInfo, UserType } from "@/lib/types";

// ---- dates: the expiry is picked as a day and lasts until the end of it (local time) ----

function toDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fromDateInput(value: string): string | null {
  return value ? new Date(`${value}T23:59:59`).toISOString() : null;
}

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never";
}

function Badge({ tone, children }: { tone: "red" | "amber" | "green" | "neutral"; children: React.ReactNode }) {
  const tones = {
    red: "bg-red-950 text-red-300",
    amber: "bg-amber-950 text-amber-300",
    green: "bg-green-950 text-green-300",
    neutral: "bg-neutral-800 text-neutral-300",
  };
  return <span className={`rounded px-1.5 py-0.5 text-xs ${tones[tone]}`}>{children}</span>;
}

function StatusBadge({ user }: { user: ManagedUser }) {
  if (user.disabled) return <Badge tone="red">Disabled</Badge>;
  if (user.expired) return <Badge tone="red">Expired</Badge>;
  if (user.expires_at && new Date(user.expires_at).getTime() - Date.now() < 7 * 86_400_000) {
    return <Badge tone="amber">Expires {new Date(user.expires_at).toLocaleDateString()}</Badge>;
  }
  return <Badge tone="green">Active</Badge>;
}

// ---- users ----

type UserForm = {
  username: string; full_name: string; email: string; phone: string;
  user_type_id: string; expires: string; disabled: boolean; password: string;
};

function initialForm(user: ManagedUser | null, types: UserType[]): UserForm {
  return {
    username: user?.username ?? "",
    full_name: user?.full_name ?? "",
    email: user?.email ?? "",
    phone: user?.phone ?? "",
    user_type_id: user?.user_type_id ?? types.find((t) => t.name === "Viewer")?.id ?? types[0]?.id ?? "",
    expires: toDateInput(user?.expires_at ?? null),
    disabled: user?.disabled ?? false,
    password: "",
  };
}

function UserEditor({ user, types, isSelf, onDone }:
  { user: ManagedUser | null; types: UserType[]; isSelf: boolean; onDone: (changed: boolean) => void }) {
  const original = useMemo(() => initialForm(user, types), [user, types]);
  const [form, setForm] = useState(original);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof UserForm>(key: K, value: UserForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      if (!user) {
        await api("/users", {
          method: "POST",
          body: {
            username: form.username, password: form.password, user_type_id: form.user_type_id,
            full_name: form.full_name, email: form.email, phone: form.phone,
            disabled: form.disabled, expires_at: fromDateInput(form.expires),
          },
        });
      } else {
        // Send only what changed, so e.g. an already-passed expiry isn't re-validated.
        const body: Record<string, unknown> = {};
        for (const key of ["username", "full_name", "email", "phone", "user_type_id", "disabled"] as const) {
          if (form[key] !== original[key]) body[key] = form[key];
        }
        if (form.expires !== original.expires) body.expires_at = fromDateInput(form.expires);
        if (form.password) body.password = form.password;
        if (Object.keys(body).length) await api(`/users/${user.id}`, { method: "PATCH", body });
      }
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    try {
      await api(`/users/${user!.id}`, { method: "DELETE" });
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border border-neutral-700 bg-neutral-950 p-4">
      <h3 className="font-medium">{user ? `Edit ${user.username}` : "Add a user"}</h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Username">
          <Input value={form.username} onChange={(e) => set("username", e.target.value)} required autoComplete="off" />
        </Field>
        <Field label="User type">
          <Select value={form.user_type_id} onChange={(e) => set("user_type_id", e.target.value)} disabled={isSelf}>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label={user ? "New password (leave empty to keep)" : "Password (10+ characters)"}>
          <Input type="password" value={form.password} onChange={(e) => set("password", e.target.value)}
                 autoComplete="new-password" minLength={10} required={!user} />
        </Field>
        <Field label="Full name"><Input value={form.full_name} onChange={(e) => set("full_name", e.target.value)} maxLength={100} /></Field>
        <Field label="Email"><Input type="email" value={form.email} onChange={(e) => set("email", e.target.value)} /></Field>
        <Field label="Phone"><Input type="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
        <Field label="Account expires (optional)">
          <div className="flex gap-2">
            <Input type="date" value={form.expires} onChange={(e) => set("expires", e.target.value)} className="flex-1" />
            {form.expires && <Button type="button" onClick={() => set("expires", "")}>Never</Button>}
          </div>
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={form.disabled} disabled={isSelf}
                 onChange={(e) => set("disabled", e.target.checked)} />
          Disabled (can&apos;t sign in)
        </label>
      </div>
      {isSelf && <p className="text-xs text-neutral-500">You can&apos;t change your own user type or disable yourself.</p>}
      {user && form.password && <p className="text-xs text-amber-400">Setting a password signs {user.username} out everywhere.</p>}
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary">{user ? "Save" : "Add user"}</Button>
        <Button type="button" onClick={() => onDone(false)}>Cancel</Button>
        {user && !isSelf && (
          <span className="ml-auto flex gap-2">
            {confirmDelete ? (
              <>
                <Button type="button" variant="danger" onClick={() => void remove()}>Delete {user.username} for good</Button>
                <Button type="button" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </>
            ) : (
              <Button type="button" onClick={() => setConfirmDelete(true)}>Delete…</Button>
            )}
          </span>
        )}
      </div>
    </form>
  );
}

function UsersTab({ types }: { types: UserType[] }) {
  const { user: me, reload: reloadMe } = useAuth();
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<ManagedUser[]>("/users").then(setUsers).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  const shown = (users ?? []).filter((u) =>
    !filter || `${u.username} ${u.full_name ?? ""} ${u.email ?? ""}`.toLowerCase().includes(filter.toLowerCase()));

  function done(changed: boolean) {
    setEditing(null);
    if (changed) {
      load();
      reloadMe();
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input placeholder="Search users" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-64" />
        <Button variant="primary" className="ml-auto" onClick={() => setEditing("new")}>Add user</Button>
      </div>
      {editing === "new" && <UserEditor user={null} types={types} isSelf={false} onDone={done} />}
      <ErrorText>{error}</ErrorText>
      <div className="overflow-x-auto rounded-lg border border-neutral-800">
        <table className="w-full text-left text-sm">
          <thead className="bg-neutral-900 text-neutral-400">
            <tr>
              <th className="px-3 py-2 font-medium">User</th>
              <th className="px-3 py-2 font-medium">Type</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Contact</th>
              <th className="px-3 py-2 font-medium">Last sign-in</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {shown.map((u) => (
              editing === u.id ? (
                <tr key={u.id}><td colSpan={6} className="p-2">
                  <UserEditor user={u} types={types} isSelf={u.id === me.id} onDone={done} />
                </td></tr>
              ) : (
                <tr key={u.id} className="border-t border-neutral-800">
                  <td className="px-3 py-2">
                    <div className="font-medium">{u.username} {u.id === me.id && <span className="text-neutral-500">(you)</span>}</div>
                    {u.full_name && <div className="text-xs text-neutral-500">{u.full_name}</div>}
                  </td>
                  <td className="px-3 py-2">{u.user_type_name}</td>
                  <td className="px-3 py-2"><StatusBadge user={u} /></td>
                  <td className="px-3 py-2 text-xs text-neutral-400">
                    {u.email && <div>{u.email}</div>}
                    {u.phone && <div>{u.phone}</div>}
                  </td>
                  <td className="px-3 py-2 text-xs text-neutral-400">{formatDate(u.last_login_at)}</td>
                  <td className="px-3 py-2 text-right"><Button onClick={() => setEditing(u.id)}>Edit</Button></td>
                </tr>
              )
            ))}
            {users && shown.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-4 text-neutral-500">No users match.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- user types ----

function TypeEditor({ type, permissions, cameras, onDone }:
  { type: UserType | null; permissions: PermissionInfo[]; cameras: Camera[]; onDone: (changed: boolean) => void }) {
  const [name, setName] = useState(type?.name ?? "");
  const [description, setDescription] = useState(type?.description ?? "");
  const [granted, setGranted] = useState<Set<Permission>>(new Set(type?.permissions ?? ["live.view", "events.view"]));
  const [allCameras, setAllCameras] = useState(type?.all_cameras ?? true);
  const [cameraIds, setCameraIds] = useState<Set<string>>(new Set(type?.camera_ids ?? []));
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const groups = useMemo(() => {
    const map = new Map<string, PermissionInfo[]>();
    for (const p of permissions) map.set(p.group, [...(map.get(p.group) ?? []), p]);
    return [...map.entries()];
  }, [permissions]);

  function toggle<T>(set: Set<T>, value: T, on: boolean): Set<T> {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const body = { name, description, permissions: [...granted], all_cameras: allCameras, camera_ids: [...cameraIds] };
    try {
      await api(type ? `/user-types/${type.id}` : "/user-types", { method: type ? "PATCH" : "POST", body });
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    try {
      await api(`/user-types/${type!.id}`, { method: "DELETE" });
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border border-neutral-700 bg-neutral-950 p-4">
      <h3 className="font-medium">{type ? `Edit ${type.name}` : "New user type"}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={50} required /></Field>
        <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} /></Field>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {groups.map(([group, items]) => (
          <fieldset key={group} className="flex flex-col gap-2">
            <legend className="mb-1 text-sm text-neutral-400">{group}</legend>
            {items.map((p) => (
              <label key={p.key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={granted.has(p.key)}
                       onChange={(e) => setGranted((s) => toggle(s, p.key, e.target.checked))} />
                {p.label}
              </label>
            ))}
          </fieldset>
        ))}
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm text-neutral-400">Cameras</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" checked={allCameras} onChange={() => setAllCameras(true)} />
          All cameras, including ones added later
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" checked={!allCameras} onChange={() => setAllCameras(false)} />
          Only these cameras:
        </label>
        {!allCameras && (
          <div className="ml-6 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {cameras.length === 0 && <p className="text-sm text-neutral-500">No cameras yet.</p>}
            {cameras.map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={cameraIds.has(c.id)}
                       onChange={(e) => setCameraIds((s) => toggle(s, c.id, e.target.checked))} />
                {c.name}
              </label>
            ))}
          </div>
        )}
        <p className="text-xs text-neutral-500">
          Applies to live video, recordings, events and people on the map.
        </p>
      </fieldset>

      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary">{type ? "Save" : "Create type"}</Button>
        <Button type="button" onClick={() => onDone(false)}>Cancel</Button>
        {type && (
          <span className="ml-auto flex gap-2">
            {confirmDelete ? (
              <>
                <Button type="button" variant="danger" onClick={() => void remove()}>Delete {type.name}</Button>
                <Button type="button" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </>
            ) : (
              <Button type="button" onClick={() => setConfirmDelete(true)}>Delete…</Button>
            )}
          </span>
        )}
      </div>
    </form>
  );
}

function TypesTab({ types, onChanged }: { types: UserType[]; onChanged: () => void }) {
  const [permissions, setPermissions] = useState<PermissionInfo[]>([]);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<PermissionInfo[]>("/permissions").then(setPermissions).catch((err: Error) => setError(err.message));
    api<Camera[]>("/cameras").then(setCameras).catch((err: Error) => setError(err.message));
  }, []);

  const label = (key: Permission) => permissions.find((p) => p.key === key)?.label ?? key;
  const cameraName = (id: string) => cameras.find((c) => c.id === id)?.name ?? "deleted camera";

  function done(changed: boolean) {
    setEditing(null);
    if (changed) onChanged();
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center">
        <p className="text-sm text-neutral-400">A user type is a set of rights and cameras. Each user has one type.</p>
        <Button variant="primary" className="ml-auto" onClick={() => setEditing("new")}>New user type</Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {editing === "new" && <TypeEditor type={null} permissions={permissions} cameras={cameras} onDone={done} />}
      {types.map((t) => editing === t.id ? (
        <TypeEditor key={t.id} type={t} permissions={permissions} cameras={cameras} onDone={done} />
      ) : (
        <Card key={t.id}>
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex-1">
              <div className="flex items-center gap-2 font-medium">
                {t.name}
                {t.is_administrator && <Badge tone="neutral">Built in</Badge>}
                <span className="text-xs font-normal text-neutral-500">
                  {t.user_count} user{t.user_count === 1 ? "" : "s"}
                </span>
              </div>
              {t.description && <p className="text-sm text-neutral-400">{t.description}</p>}
            </div>
            {!t.is_administrator && <Button onClick={() => setEditing(t.id)}>Edit</Button>}
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {t.is_administrator
              ? <Badge tone="green">Everything, including users, user types and the audit log</Badge>
              : t.permissions.length
                ? t.permissions.map((p) => <Badge key={p} tone="neutral">{label(p)}</Badge>)
                : <span className="text-sm text-neutral-500">No rights</span>}
          </div>
          <p className="mt-2 text-xs text-neutral-500">
            Cameras: {t.is_administrator || t.all_cameras ? "all" : t.camera_ids.map(cameraName).join(", ") || "none"}
          </p>
        </Card>
      ))}
    </div>
  );
}

// ---- page ----

function UsersAdmin() {
  const [tab, setTab] = useState<"users" | "types">("users");
  const [types, setTypes] = useState<UserType[]>([]);
  const [error, setError] = useState("");

  const loadTypes = useCallback(() => {
    api<UserType[]>("/user-types").then(setTypes).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(loadTypes, [loadTypes]);

  const tabClass = (active: boolean) =>
    `border-b-2 px-1 pb-2 text-sm ${active ? "border-green-500 text-white" : "border-transparent text-neutral-400 hover:text-neutral-200"}`;

  return (
    <main className="flex flex-col gap-4">
      <div className="flex gap-6 border-b border-neutral-800">
        <button className={tabClass(tab === "users")} onClick={() => setTab("users")}>Users</button>
        <button className={tabClass(tab === "types")} onClick={() => setTab("types")}>User types</button>
      </div>
      <ErrorText>{error}</ErrorText>
      {tab === "users" ? <UsersTab types={types} /> : <TypesTab types={types} onChanged={loadTypes} />}
    </main>
  );
}

export default function UsersPage() {
  return (
    <Gate administrator>
      <UsersAdmin />
    </Gate>
  );
}
