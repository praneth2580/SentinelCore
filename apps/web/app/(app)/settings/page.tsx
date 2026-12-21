"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button, Card, ErrorText, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { hasRole, useAuth } from "@/lib/auth";
import type { Role, User } from "@/lib/types";

const ROLES: Role[] = ["viewer", "operator", "admin"];
const ROLE_HELP = "Viewer: watch live and recordings. Operator: also manage cameras. Admin: also manage users.";

function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setStatus("");
    try {
      await api("/auth/password", { method: "POST", body: { current_password: current, new_password: next } });
      setCurrent("");
      setNext("");
      setStatus("Password changed. Other devices have been signed out.");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card title="Change your password">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <Field label="Current password">
          <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        </Field>
        <Field label="New password (10+ characters)">
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={10} required />
        </Field>
        <Button type="submit" variant="primary">Change password</Button>
      </form>
      {status && <p className="mt-3 text-sm text-green-400">{status}</p>}
      <div className="mt-3"><ErrorText>{error}</ErrorText></div>
    </Card>
  );
}

function UserRow({ user, isSelf, onChanged }: { user: User; isSelf: boolean; onChanged: () => void }) {
  const [password, setPassword] = useState("");
  const [resetting, setResetting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <li className="flex flex-col gap-2 border-b border-neutral-800 py-3 last:border-0">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-40 flex-1 font-medium">
          {user.username} {isSelf && <span className="text-neutral-500">(you)</span>}
        </span>
        <Select value={user.role}
                onChange={(e) => void run(() => api(`/users/${user.id}`, { method: "PATCH", body: { role: e.target.value } }))}>
          {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
        </Select>
        <Button onClick={() => setResetting((v) => !v)}>{resetting ? "Cancel" : "Reset password"}</Button>
        {!isSelf && (confirmDelete ? (
          <span className="flex gap-2">
            <Button variant="danger" onClick={() => void run(() => api(`/users/${user.id}`, { method: "DELETE" }))}>
              Delete {user.username}
            </Button>
            <Button onClick={() => setConfirmDelete(false)}>Keep</Button>
          </span>
        ) : (
          <Button onClick={() => setConfirmDelete(true)}>Delete</Button>
        ))}
      </div>
      {resetting && (
        <form className="flex items-end gap-3" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api(`/users/${user.id}`, { method: "PATCH", body: { password } });
            setPassword("");
            setResetting(false);
          });
        }}>
          <Field label="New password (10+ characters)">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                   autoComplete="new-password" minLength={10} required />
          </Field>
          <Button type="submit" variant="primary">Set password</Button>
        </form>
      )}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

function AddUserForm({ onAdded }: { onAdded: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await api("/users", { method: "POST", body: { username, password, role } });
      setUsername("");
      setPassword("");
      setRole("viewer");
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <Field label="Username"><Input value={username} onChange={(e) => setUsername(e.target.value)} required /></Field>
      <Field label="Password (10+ characters)">
        <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
               autoComplete="new-password" minLength={10} required />
      </Field>
      <Field label="Role">
        <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        </Select>
      </Field>
      <Button type="submit" variant="primary">Add user</Button>
      <div className="w-full"><ErrorText>{error}</ErrorText></div>
    </form>
  );
}

function UsersAdmin() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<User[]>("/users").then(setUsers).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  return (
    <Card title="Users">
      <p className="mb-2 text-sm text-neutral-500">{ROLE_HELP}</p>
      <ErrorText>{error}</ErrorText>
      <ul>{users.map((u) => <UserRow key={u.id} user={u} isSelf={u.id === me.id} onChanged={load} />)}</ul>
      <h3 className="mb-2 mt-4 text-sm font-medium">Add a user</h3>
      <AddUserForm onAdded={load} />
    </Card>
  );
}

export default function SettingsPage() {
  const { user } = useAuth();
  return (
    <main className="flex flex-col gap-4">
      <ChangePassword />
      {hasRole(user, "admin") && <UsersAdmin />}
    </main>
  );
}
