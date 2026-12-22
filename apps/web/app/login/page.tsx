"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { Mark } from "@/components/icons";
import { Button, ErrorText, Field, Input } from "@/components/ui";
import { api } from "@/lib/api";
import { useClock } from "@/lib/use-clock";

function safeNext(value: string | null): string {
  // Only same-site paths, never "//evil.example".
  return value && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}

/** The date and time as a camera burns it into its picture. */
function OsdClock() {
  const now = useClock();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return (
    <time className="tabular font-display text-lg font-medium tracking-wide text-phosphor/80 sm:text-xl">
      <span className="hidden sm:inline">{date}&ensp;</span>{now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}
    </time>
  );
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [host, setHost] = useState("");
  useEffect(() => setHost(window.location.hostname), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/auth/login", { method: "POST", body: { username, password } });
      router.replace(safeNext(params.get("next")));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="w-full max-w-sm">
      <h1 className="font-display text-2xl leading-none font-semibold tracking-tight">Sign in</h1>
      <p className="mt-2 text-sm text-haze">{host ? `To SentinelCore on ${host}` : "To SentinelCore"}</p>
      <div className="mt-8 flex flex-col gap-4">
        <Field label="Username">
          <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required
                 autoCapitalize="none" spellCheck={false} className="h-11" />
        </Field>
        <Field label="Password">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                 autoComplete="current-password" required className="h-11" />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" disabled={busy} className="mt-2 h-11 text-base">
          {busy ? "Signing in" : "Sign in"}
        </Button>
      </div>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="relative flex min-h-dvh flex-col overflow-hidden bg-night px-6 py-6 sm:px-10 sm:py-8">
      {/* A lens vignette: the screen reads as a camera's view. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0"
           style={{ background: "radial-gradient(ellipse 85% 75% at 50% 45%, transparent 55%, rgb(5 9 14 / .75) 100%)" }} />

      {/* Viewfinder corners. */}
      {["top-4 left-4 border-t-2 border-l-2", "top-4 right-4 border-t-2 border-r-2", "bottom-4 left-4 border-b-2 border-l-2", "right-4 bottom-4 border-r-2 border-b-2"].map((corner) => (
        <span key={corner} aria-hidden="true" className={`pointer-events-none absolute h-7 w-7 border-phosphor/20 ${corner}`} />
      ))}

      <header className="relative flex items-center justify-between gap-4">
        <span className="flex items-center gap-2.5">
          <Mark size={32} />
          <span className="font-display text-xl font-semibold tracking-wide">SentinelCore</span>
        </span>
        <OsdClock />
      </header>

      <div className="relative flex flex-1 items-center py-12 sm:pl-[12vw]">
        <Suspense>
          <LoginForm />
        </Suspense>
      </div>

      <footer className="relative flex items-center gap-2 text-sm text-haze-dim">
        <span className="h-2 w-2 animate-tally rounded-full bg-tally" />
        Video stays on this server.
      </footer>
    </main>
  );
}
