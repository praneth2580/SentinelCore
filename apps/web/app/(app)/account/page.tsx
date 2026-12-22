"use client";

import { useState, type FormEvent } from "react";
import { KeyIcon, ShieldIcon } from "@/components/icons";
import { InstallCard } from "@/components/install";
import { Badge, Button, Card, ErrorText, Field, Input, PageHeader, SuccessText } from "@/components/ui";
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
      setStatus("Profile saved");
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card title="Profile">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Full name"><Input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={100} /></Field>
        <Field label="Email" hint="Where email alerts go, if you turn them on under Alerts">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Phone"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary">Save profile</Button>
          <SuccessText>{status}</SuccessText>
        </div>
        <ErrorText>{error}</ErrorText>
      </form>
    </Card>
  );
}

function Access() {
  const { user } = useAuth();
  const name = user.full_name || user.username;
  return (
    <section className="mb-5 flex flex-wrap items-center gap-5 rounded-xl border border-bezel/70 bg-console p-5">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-console-raised font-display text-2xl font-semibold ring-1 ring-bezel-strong">
        {name.slice(0, 1).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-display text-xl font-semibold tracking-wide">{name}</p>
        <p className="mt-0.5 text-sm text-haze">Signed in as {user.username}</p>
      </div>
      <div className="flex flex-col items-start gap-1.5 sm:items-end">
        <Badge tone={user.is_administrator ? "sodium" : "neutral"}>
          {user.is_administrator && <ShieldIcon size={13} />}{user.type_name}
        </Badge>
        <p className="text-sm text-haze">
          {user.is_administrator || user.camera_ids === null
            ? "Sees every camera"
            : `Sees ${user.camera_ids.length} camera${user.camera_ids.length === 1 ? "" : "s"}`}
        </p>
        {user.expires_at && (
          <p className="text-sm text-sodium">Account expires {new Date(user.expires_at).toLocaleDateString([], { dateStyle: "medium" })}</p>
        )}
      </div>
    </section>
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
      setStatus("Password changed. Your other devices are signed out.");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card title="Password">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Current password">
          <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        </Field>
        <Field label="New password" hint="At least 10 characters. Changing it signs you out on other devices.">
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={10} required />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary"><KeyIcon size={16} />Change password</Button>
        </div>
        <SuccessText>{status}</SuccessText>
        <ErrorText>{error}</ErrorText>
      </form>
    </Card>
  );
}

export default function AccountPage() {
  return (
    <main className="max-w-4xl">
      <PageHeader title="Account" />
      <Access />
      <div className="grid gap-5 md:grid-cols-2">
        <Profile />
        <ChangePassword />
      </div>
      <div className="mt-5">
        <InstallCard />
      </div>
    </main>
  );
}
