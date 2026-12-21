"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, ErrorText, Field, Input } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

function Profile() {
  const { user, reload } = useAuth();
  const [fullName, setFullName] = useState(user.full_name ?? "");
  const [email, setEmail] = useState(user.email ?? "");
  const [phone, setPhone] = useState(user.phone ?? "");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setStatus("");
    try {
      await api("/auth/profile", { method: "PATCH", body: { full_name: fullName, email, phone } });
      setStatus("Saved.");
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card title="Your profile">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <Field label="Full name"><Input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={100} /></Field>
        <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Phone"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Button type="submit" variant="primary">Save</Button>
      </form>
      <p className="mt-3 text-xs text-neutral-500">Email and phone will be used for alerts once notifications are added.</p>
      {status && <p className="mt-2 text-sm text-green-400">{status}</p>}
      <div className="mt-2"><ErrorText>{error}</ErrorText></div>
    </Card>
  );
}

function Access() {
  const { user } = useAuth();
  return (
    <Card title="Your access">
      <p className="text-sm">
        Signed in as <b>{user.username}</b>, user type <b>{user.type_name}</b>.
      </p>
      <p className="mt-1 text-sm text-neutral-400">
        {user.is_administrator
          ? "Administrators can do everything and see every camera."
          : user.camera_ids === null
            ? "You can see all cameras."
            : `You can see ${user.camera_ids.length} camera${user.camera_ids.length === 1 ? "" : "s"}.`}
      </p>
      {user.expires_at && (
        <p className="mt-1 text-sm text-amber-400">Your account expires {new Date(user.expires_at).toLocaleString()}.</p>
      )}
    </Card>
  );
}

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

export default function AccountPage() {
  return (
    <main className="flex max-w-3xl flex-col gap-4">
      <Access />
      <Profile />
      <ChangePassword />
    </main>
  );
}
