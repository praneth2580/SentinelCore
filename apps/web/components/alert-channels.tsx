"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "@/lib/api";
import type { NotificationSettings } from "@/lib/types";
import { BellIcon, MailIcon, PhoneIcon, RadioIcon, SendIcon } from "./icons";
import { Badge, Button, Card, ErrorText, Field, Input, PageHeader, Select, SuccessText, Toggle } from "./ui";

// The Administrator's side of alerts: how they leave this server.

type Save = (changes: Record<string, unknown>) => Promise<boolean>;

export function ChannelSettings() {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<NotificationSettings>("/notification-settings").then(setSettings).catch((err) => setError((err as Error).message));
  }, []);

  if (!settings) return error ? <ErrorText>{error}</ErrorText> : <p className="text-sm text-haze">Loading…</p>;

  const save: Save = async (changes) => {
    setSettings(await api<NotificationSettings>("/notification-settings", { method: "PUT", body: changes }));
    return true;
  };

  return (
    <>
      <PageHeader title="Alert channels" context="How alerts leave this server. Each person picks their own alerts under My alerts." />
      <div className="grid gap-5 lg:grid-cols-2">
        <PortalAddress settings={settings} save={save} />
        <WhoIsToldFirst settings={settings} save={save} />
        <PhoneNotifications />
        <TelegramBot settings={settings} save={save} />
        <EmailServer settings={settings} save={save} />
        <NtfyServer settings={settings} save={save} />
      </div>
    </>
  );
}

/** A card holding one form, with its own saved/error line. */
function SettingsForm({ title, icon, status, onSubmit, children, submitLabel = "Save" }:
  { title: string; icon: ReactNode; status?: ReactNode; onSubmit: () => Promise<boolean | void>; children: ReactNode; submitLabel?: string }) {
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setSaved("");
    setError("");
    try {
      if ((await onSubmit()) !== false) setSaved("Saved");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={<span className="flex items-center gap-2.5"><span className="text-haze">{icon}</span>{title}</span>} actions={status}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {children}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "Saving…" : submitLabel}</Button>
          <SuccessText>{saved}</SuccessText>
        </div>
        <ErrorText>{error}</ErrorText>
      </form>
    </Card>
  );
}

function PortalAddress({ settings, save }: { settings: NotificationSettings; save: Save }) {
  const [url, setUrl] = useState(settings.portal_url ?? "");
  const here = typeof window === "undefined" ? "" : window.location.origin;
  return (
    <SettingsForm title="Portal address" icon={<BellIcon size={18} />} onSubmit={() => save({ portal_url: url })}>
      <p className="text-sm text-haze">
        Alerts link here, so tapping one opens the right recording. Use an address that works away from home,
        such as this computer&apos;s Tailscale address.
      </p>
      <Field label="Address" hint="Leave empty to send alerts without links">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://tower.example.ts.net" inputMode="url" />
      </Field>
      {here && url !== here && (
        <button type="button" className="self-start text-sm text-sodium hover:underline" onClick={() => setUrl(here)}>
          Use the address you&apos;re on now ({here})
        </button>
      )}
    </SettingsForm>
  );
}

const WAITS = [0, 1, 2, 3, 5, 10, 15];
const DISTANCES = [250, 500, 1000, 2000, 5000];

function WhoIsToldFirst({ settings, save }: { settings: NotificationSettings; save: Save }) {
  const [wait, setWait] = useState(settings.escalate_after_minutes);
  const [metres, setMetres] = useState(settings.nearby_metres);
  return (
    <SettingsForm title="Who is told first" icon={<RadioIcon size={18} />}
                  onSubmit={() => save({ escalate_after_minutes: wait, nearby_metres: metres })}>
      <p className="text-sm text-haze">
        People near the site hear about an alert first. If none of them taps &ldquo;I&apos;m on it&rdquo; in time,
        everyone who gets that alert is told. Nearby means SentinelCore is open on the site&apos;s Wi-Fi, the
        person&apos;s phone is close, or they&apos;re set as on duty.
      </p>
      <Field label="Tell everyone if nobody takes it on within">
        <Select value={wait} onChange={(e) => setWait(Number(e.target.value))}>
          {WAITS.map((m) => <option key={m} value={m}>{m === 0 ? "No wait: tell everyone at once" : `${m} ${m === 1 ? "minute" : "minutes"}`}</option>)}
        </Select>
      </Field>
      <Field label="Nearby means within">
        <Select value={metres} onChange={(e) => setMetres(Number(e.target.value))}>
          {[...new Set([...DISTANCES, settings.nearby_metres])].sort((a, b) => a - b).map((m) => (
            <option key={m} value={m}>{m >= 1000 ? `${m / 1000} km` : `${m} m`} of the site</option>
          ))}
        </Select>
      </Field>
    </SettingsForm>
  );
}

function PhoneNotifications() {
  return (
    <Card title={<span className="flex items-center gap-2.5"><span className="text-haze"><PhoneIcon size={18} /></span>Phone notifications</span>}
          actions={<Badge tone="signal">Ready</Badge>}>
      <div className="flex flex-col gap-2 text-sm text-haze">
        <p>Nothing to set up. Each person turns them on for their own phone or computer under My alerts.</p>
        <p>
          They need the portal opened over HTTPS (for example its Tailscale address). On iPhone and iPad,
          SentinelCore must first be added to the Home Screen.
        </p>
      </div>
    </Card>
  );
}

function TelegramBot({ settings, save }: { settings: NotificationSettings; save: Save }) {
  const [token, setToken] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  return (
    <SettingsForm
      title="Telegram bot"
      icon={<SendIcon size={18} />}
      status={settings.telegram_configured ? <Badge tone="signal">@{settings.telegram_bot_username}</Badge> : <Badge>Not set up</Badge>}
      submitLabel={settings.telegram_configured ? "Replace bot" : "Connect bot"}
      onSubmit={async () => {
        if (!token.trim()) throw new Error("Paste the bot token from @BotFather first");
        await save({ telegram_bot_token: token.trim() });
        setToken("");
      }}
    >
      {settings.telegram_configured ? (
        <p className="text-sm text-haze">
          People connect their own Telegram under My alerts. Replacing the bot disconnects everyone, who then connect again.
        </p>
      ) : (
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm text-haze marker:text-haze-dim">
          <li>In Telegram, open a chat with <a href="https://t.me/BotFather" target="_blank" rel="noreferrer" className="text-sodium hover:underline">@BotFather</a>.</li>
          <li>Send <span className="text-phosphor">/newbot</span> and choose a name, such as &ldquo;Home cameras&rdquo;.</li>
          <li>Paste the token it gives you below.</li>
        </ol>
      )}
      <Field label="Bot token" hint="Kept on this server and never shown again">
        <Input value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" autoComplete="off" spellCheck={false} />
      </Field>
      {settings.telegram_configured && (
        confirmRemove ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-tally-wash px-3 py-2 text-sm">
            <span className="flex-1">Remove the bot? Nobody will get Telegram alerts.</span>
            <Button type="button" size="sm" variant="danger" onClick={() => void save({ telegram_bot_token: null }).then(() => setConfirmRemove(false))}>Remove bot</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>Keep</Button>
          </div>
        ) : (
          <button type="button" className="self-start text-sm text-haze hover:text-[#ff8d90]" onClick={() => setConfirmRemove(true)}>Remove bot</button>
        )
      )}
    </SettingsForm>
  );
}

function EmailServer({ settings, save }: { settings: NotificationSettings; save: Save }) {
  const [host, setHost] = useState(settings.smtp_host ?? "");
  const [port, setPort] = useState(settings.smtp_port ? String(settings.smtp_port) : "");
  const [secure, setSecure] = useState(settings.smtp_secure);
  const [user, setUser] = useState(settings.smtp_user ?? "");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState(settings.smtp_from ?? "");
  return (
    <SettingsForm
      title="Email"
      icon={<MailIcon size={18} />}
      status={settings.smtp_configured ? <Badge tone="signal">Ready</Badge> : <Badge>Not set up</Badge>}
      onSubmit={async () => {
        const changes: Record<string, unknown> = {
          smtp_host: host, smtp_port: port ? Number(port) : null, smtp_secure: secure, smtp_user: user, smtp_from: from,
        };
        if (password) changes.smtp_password = password;
        await save(changes);
        setPassword("");
      }}
    >
      <p className="text-sm text-haze">
        The account alerts are sent from. For Gmail: server smtp.gmail.com, port 587, and an app password
        (Google Account, Security, App passwords) instead of your normal password.
      </p>
      <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
        <Field label="Server"><Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="smtp.gmail.com" spellCheck={false} /></Field>
        <Field label="Port"><Input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} placeholder={secure ? "465" : "587"} inputMode="numeric" /></Field>
      </div>
      <Toggle label="Connect with TLS from the start (usually port 465)" checked={secure} onChange={setSecure} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Username"><Input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
        <Field label="Password" hint={settings.smtp_password_set ? "Saved. Leave empty to keep it." : undefined}>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
      </div>
      <Field label="From" hint={'An address, optionally with a name: SentinelCore <you@gmail.com>'}>
        <Input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="SentinelCore <you@gmail.com>" spellCheck={false} />
      </Field>
    </SettingsForm>
  );
}

function NtfyServer({ settings, save }: { settings: NotificationSettings; save: Save }) {
  const [server, setServer] = useState(settings.ntfy_server);
  const [token, setToken] = useState("");
  return (
    <SettingsForm
      title="ntfy server"
      icon={<BellIcon size={18} />}
      status={<Badge tone="signal">Ready</Badge>}
      onSubmit={async () => {
        const changes: Record<string, unknown> = { ntfy_server: server };
        if (token) changes.ntfy_token = token;
        await save(changes);
        setToken("");
      }}
    >
      <p className="text-sm text-haze">
        Works with the free public server ntfy.sh. If you run your own ntfy server, enter its address instead.
      </p>
      <Field label="Server"><Input value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://ntfy.sh" inputMode="url" /></Field>
      <Field label="Access token" hint={settings.ntfy_token_set ? "Saved. Leave empty to keep it." : "Only if your server requires sign-in"}>
        <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
      </Field>
      {settings.ntfy_token_set && (
        <button type="button" className="self-start text-sm text-haze hover:text-[#ff8d90]" onClick={() => void save({ ntfy_token: null })}>Remove access token</button>
      )}
    </SettingsForm>
  );
}
