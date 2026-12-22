"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { EditIcon, PlusIcon, SearchIcon, ShieldIcon } from "@/components/icons";
import { Badge, Button, Card, ErrorText, Field, IconButton, Input, PageHeader, Select, table, Toggle } from "@/components/ui";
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

function StatusBadge({ user }: { user: ManagedUser }) {
  if (user.disabled) return <Badge tone="tally">Disabled</Badge>;
  if (user.expired) return <Badge tone="tally">Expired</Badge>;
  if (user.expires_at && new Date(user.expires_at).getTime() - Date.now() < 7 * 86_400_000) {
    return <Badge tone="sodium">Expires {new Date(user.expires_at).toLocaleDateString()}</Badge>;
  }
  return <Badge tone="signal">Active</Badge>;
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
    <form onSubmit={submit} className="flex animate-sheet flex-col gap-5 rounded-xl border border-bezel bg-console-raised/50 p-5">
      <h3 className="font-display text-lg font-semibold tracking-wide">{user ? `Edit ${user.username}` : "Add a user"}</h3>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
        <div className="self-end pb-2">
          <Toggle label="Disabled (can't sign in)" checked={form.disabled} disabled={isSelf} onChange={(v) => set("disabled", v)} />
        </div>
      </div>
      {isSelf && <p className="text-xs text-haze">You can&apos;t change your own user type or disable yourself.</p>}
      {user && form.password && <p className="text-xs text-sodium">Setting a password signs {user.username} out everywhere.</p>}
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary">{user ? "Save changes" : "Add user"}</Button>
        <Button type="button" variant="ghost" onClick={() => onDone(false)}>Cancel</Button>
        {user && !isSelf && (
          <span className="ml-auto flex gap-2">
            {confirmDelete ? (
              <>
                <Button type="button" variant="danger" onClick={() => void remove()}>Delete {user.username} for good</Button>
                <Button type="button" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </>
            ) : (
              <Button type="button" variant="ghost" className="hover:text-[#ff8d90]" onClick={() => setConfirmDelete(true)}>Delete user</Button>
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
        <div className="relative">
          <SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-haze-dim" />
          <Input placeholder="Search by name or email" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-72 pl-9" aria-label="Search users" />
        </div>
        {editing !== "new" && (
          <Button variant="primary" className="ml-auto" onClick={() => setEditing("new")}><PlusIcon size={17} />Add user</Button>
        )}
      </div>
      {editing === "new" && <UserEditor user={null} types={types} isSelf={false} onDone={done} />}
      <ErrorText>{error}</ErrorText>
      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>User</th>
              <th className={table.th}>Type</th>
              <th className={table.th}>Status</th>
              <th className={table.th}>Contact</th>
              <th className={table.th}>Last sign-in</th>
              <th className={table.th}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((u) => (
              editing === u.id ? (
                <tr key={u.id}><td colSpan={6} className="p-3">
                  <UserEditor user={u} types={types} isSelf={u.id === me.id} onDone={done} />
                </td></tr>
              ) : (
                <tr key={u.id} className={table.row}>
                  <td className={table.td}>
                    <div className="flex items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-console-raised font-display font-semibold ring-1 ring-bezel-strong">
                        {(u.full_name || u.username).slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <div className="font-medium text-phosphor">{u.full_name || u.username} {u.id === me.id && <span className="font-normal text-haze">(you)</span>}</div>
                        <div className="text-xs text-haze">{u.username}</div>
                      </div>
                    </div>
                  </td>
                  <td className={table.td}>
                    <span className="inline-flex items-center gap-1.5">
                      {u.is_administrator && <ShieldIcon size={15} className="text-sodium" />}{u.user_type_name}
                    </span>
                  </td>
                  <td className={table.td}><StatusBadge user={u} /></td>
                  <td className={`${table.td} text-xs text-haze`}>
                    {u.email && <div>{u.email}</div>}
                    {u.phone && <div className="tabular">{u.phone}</div>}
                    {!u.email && !u.phone && <span className="text-haze-dim">None</span>}
                  </td>
                  <td className={`${table.td} tabular text-xs whitespace-nowrap text-haze`}>{formatDate(u.last_login_at)}</td>
                  <td className={`${table.td} text-right`}>
                    <IconButton label={`Edit ${u.username}`} onClick={() => setEditing(u.id)}><EditIcon size={17} /></IconButton>
                  </td>
                </tr>
              )
            ))}
            {users && shown.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-6 text-haze">No users match that search.</td></tr>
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
    <form onSubmit={submit} className="flex animate-sheet flex-col gap-5 rounded-xl border border-bezel bg-console-raised/50 p-5">
      <h3 className="font-display text-lg font-semibold tracking-wide">{type ? `Edit ${type.name}` : "New user type"}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={50} required /></Field>
        <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} /></Field>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {groups.map(([group, items]) => (
          <fieldset key={group} className="flex flex-col gap-3 rounded-lg border border-bezel/70 bg-console p-4">
            <legend className="px-1 text-sm font-medium text-haze">{group}</legend>
            {items.map((p) => (
              <Toggle key={p.key} label={p.label} checked={granted.has(p.key)}
                      onChange={(on) => setGranted((s) => toggle(s, p.key, on))} />
            ))}
          </fieldset>
        ))}
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium text-haze">Cameras</legend>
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
            {cameras.length === 0 && <p className="text-sm text-haze">No cameras yet.</p>}
            {cameras.map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={cameraIds.has(c.id)}
                       onChange={(e) => setCameraIds((s) => toggle(s, c.id, e.target.checked))} />
                {c.name}
              </label>
            ))}
          </div>
        )}
        <p className="text-xs text-haze-dim">
          Applies to live video, recordings, events and people on the map.
        </p>
      </fieldset>

      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary">{type ? "Save changes" : "Create user type"}</Button>
        <Button type="button" variant="ghost" onClick={() => onDone(false)}>Cancel</Button>
        {type && (
          <span className="ml-auto flex gap-2">
            {confirmDelete ? (
              <>
                <Button type="button" variant="danger" onClick={() => void remove()}>Delete {type.name}</Button>
                <Button type="button" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </>
            ) : (
              <Button type="button" variant="ghost" className="hover:text-[#ff8d90]" onClick={() => setConfirmDelete(true)}>Delete user type</Button>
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
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-haze">A user type is a set of rights and cameras. Each user has one type.</p>
        {editing !== "new" && (
          <Button variant="primary" className="ml-auto" onClick={() => setEditing("new")}><PlusIcon size={17} />New user type</Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
      {editing === "new" && <TypeEditor type={null} permissions={permissions} cameras={cameras} onDone={done} />}
      {types.map((t) => editing === t.id ? (
        <TypeEditor key={t.id} type={t} permissions={permissions} cameras={cameras} onDone={done} />
      ) : (
        <Card key={t.id}>
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-2.5">
                {t.is_administrator && <ShieldIcon size={18} className="text-sodium" />}
                <span className="font-display text-lg font-semibold tracking-wide">{t.name}</span>
                {t.is_administrator && <Badge tone="neutral">Built in</Badge>}
                <span className="tabular text-sm text-haze">
                  {t.user_count} user{t.user_count === 1 ? "" : "s"}
                </span>
              </div>
              {t.description && <p className="mt-0.5 text-sm text-haze">{t.description}</p>}
            </div>
            {!t.is_administrator && <IconButton label={`Edit ${t.name}`} onClick={() => setEditing(t.id)}><EditIcon size={17} /></IconButton>}
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {t.is_administrator
              ? <Badge tone="signal">Everything, including users, user types and the audit log</Badge>
              : t.permissions.length
                ? t.permissions.map((p) => <Badge key={p} tone="neutral">{label(p)}</Badge>)
                : <span className="text-sm text-haze">No rights</span>}
          </div>
          <p className="mt-3 text-sm text-haze">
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
    `-mb-px border-b-2 px-1 pb-3 text-base font-medium transition-colors ${active ? "border-sodium text-phosphor" : "border-transparent text-haze hover:text-phosphor"}`;

  return (
    <main className="flex max-w-6xl flex-col gap-5">
      <PageHeader title="Users" context="Who can sign in, and what each kind of user can see and do." />
      <div role="tablist" className="-mt-2 flex gap-7 border-b border-bezel">
        <button role="tab" aria-selected={tab === "users"} className={tabClass(tab === "users")} onClick={() => setTab("users")}>People</button>
        <button role="tab" aria-selected={tab === "types"} className={tabClass(tab === "types")} onClick={() => setTab("types")}>User types</button>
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
