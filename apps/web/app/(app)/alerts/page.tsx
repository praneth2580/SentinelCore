"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChannelSettings } from "@/components/alert-channels";
import {
  CheckIcon, CloseIcon, CopyIcon, MailIcon, MoonIcon, MotionIcon, NoSignalIcon, PersonIcon, PhoneIcon, RadioIcon, SendIcon,
} from "@/components/icons";
import { Badge, Button, Card, ErrorText, Notice, PageHeader, Select, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { Gate, useAuth } from "@/lib/auth";
import { eventDisplay, formatTime } from "@/lib/event-display";
import { currentSubscription, deviceLabel, pushSupport, subscribe, unsubscribe, type PushSupport } from "@/lib/push";
import { currentPosition, locationAvailable, LOCATION_SETTING_EVENT, sendPosition } from "@/lib/location";
import type { AlertChannel, AlertPreferences, AlertsOverview, Camera, WakingWindow } from "@/lib/types";

const CHANNEL_NAMES: Record<AlertChannel, string> = { push: "Phone notification", telegram: "Telegram", ntfy: "ntfy", email: "Email" };
// Monday first; values are JavaScript day numbers (0 = Sunday).
const DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]] as const;
const COOLDOWNS = [0, 1, 2, 5, 15, 30, 60];

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Whether two zone names are the same zone (e.g. Asia/Kolkata and its old name Asia/Calcutta). */
function sameZone(a: string, b: string): boolean {
  try {
    const canonical = (zone: string) => new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
    return canonical(a) === canonical(b);
  } catch {
    return a === b;
  }
}

/** A one-sentence summary of what the user will be told about. */
function summary(p: AlertPreferences, channels: AlertChannel[]): string {
  if (!p.enabled) return "Off. Turn alerts on to be told when a camera sees something.";
  if (p.paused_until && new Date(p.paused_until) > new Date()) {
    return `Paused until ${new Date(p.paused_until).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}.`;
  }
  const kinds = [p.on_person && "people", p.on_motion && "motion", p.on_camera_offline && "cameras going offline"].filter(Boolean);
  if (kinds.length === 0) return "On, but nothing is picked to be told about.";
  if (channels.length === 0) return "On, but there's nowhere to send alerts yet.";
  const what = kinds.length === 1 ? kinds[0] : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;
  const where = p.all_cameras ? "on any camera" : `on ${p.camera_ids.length} camera${p.camera_ids.length === 1 ? "" : "s"}`;
  const when = p.waking_hours.length ? "in your waking hours (the rest wait for the morning)" : "at any time";
  const via = channels.map((c) => CHANNEL_NAMES[c].toLowerCase().replace("phone notification", "phone notifications"));
  return `Telling you about ${what} ${where}, ${when}, by ${via.join(" and ")}.`;
}

export default function AlertsPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<"mine" | "channels">("mine");
  return (
    <Gate anyOf={["events.view"]}>
      <div className="max-w-6xl">
        {user.is_administrator && (
          <div role="tablist" className="mb-5 flex gap-6 border-b border-bezel">
            {([["mine", "My alerts"], ["channels", "Channels"]] as const).map(([key, label]) => (
              <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
                      className={`-mb-px border-b-2 pb-2.5 text-sm font-medium ${tab === key ? "border-sodium text-phosphor" : "border-transparent text-haze hover:text-phosphor"}`}>
                {label}
              </button>
            ))}
          </div>
        )}
        {tab === "mine" ? <MyAlerts onOpenChannels={() => setTab("channels")} /> : <ChannelSettings />}
      </div>
    </Gate>
  );
}

function MyAlerts({ onOpenChannels }: { onOpenChannels: () => void }) {
  const { user } = useAuth();
  const [data, setData] = useState<AlertsOverview | null>(null);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ channel: AlertChannel; ok: boolean; error: string | null }[] | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(async () => {
    try {
      setData(await api<AlertsOverview>("/alerts"));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    api<Camera[]>("/cameras").then(setCameras).catch(() => {});
  }, [load]);

  // New users get this device's time zone the first time they look.
  useEffect(() => {
    if (data && data.preferences.timezone === "UTC" && browserTimeZone() !== "UTC" && !data.preferences.enabled) {
      void save({ timezone: browserTimeZone() }, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.preferences.timezone]);

  async function save(changes: Partial<AlertPreferences> & { ntfy_topic?: string | null }, quiet = false) {
    setError("");
    if (data) setData({ ...data, preferences: { ...data.preferences, ...changes } as AlertPreferences });
    try {
      setData(await api<AlertsOverview>("/alerts", { method: "PUT", body: changes }));
      if (!quiet) {
        setSaved(true);
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(false), 1800);
      }
    } catch (err) {
      setError((err as Error).message);
      void load();
    }
  }

  async function test(channel?: AlertChannel) {
    setTesting(true);
    setTestResult(null);
    setError("");
    try {
      const { results } = await api<{ results: { channel: AlertChannel; ok: boolean; error: string | null }[] }>(
        "/alerts/test", { method: "POST", body: channel ? { channel } : {} });
      setTestResult(results);
      void load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setTesting(false);
    }
  }

  if (!data) {
    return error ? <ErrorText>{error}</ErrorText> : <p className="text-sm text-haze">Loading alerts…</p>;
  }
  const p = data.preferences;
  const activeChannels = (["push", "telegram", "ntfy", "email"] as const).filter((c) => p[`${c}_enabled`]
    && (c !== "push" || data.devices.length > 0) && (c !== "email" || !!data.channels.email.address));
  const paused = !!p.paused_until && new Date(p.paused_until) > new Date();

  return (
    <>
      <PageHeader
        title="Alerts"
        context={<span>{saved ? <span className="text-signal">Saved</span> : summary(p, activeChannels)}</span>}
        actions={
          <Button onClick={() => test()} disabled={testing || activeChannels.length === 0}>
            <SendIcon size={16} />{testing ? "Sending…" : "Send test alert"}
          </Button>
        }
      />
      <div className="mb-4 flex flex-col gap-2">
        <ErrorText>{error}</ErrorText>
        {testResult && <TestResults results={testResult} onClose={() => setTestResult(null)} />}
        {!data.portal_url_set && user.is_administrator && (
          <Notice>
            Alerts won&apos;t include a link to open the portal until you set its address in{" "}
            <button className="font-medium text-sodium underline-offset-2 hover:underline" onClick={onOpenChannels}>Channels</button>.
          </Notice>
        )}
      </div>

      <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {/* The master switch. */}
          <section className={`flex flex-wrap items-center gap-4 rounded-xl border p-5 ${p.enabled && !paused ? "border-sodium/40 bg-sodium-wash" : "border-bezel/70 bg-console"}`}>
            <span className={`flex h-12 w-12 items-center justify-center rounded-full ring-1 ${p.enabled && !paused ? "bg-sodium text-night ring-sodium" : "bg-console-raised text-haze ring-bezel-strong"}`}>
              {paused ? <MoonIcon size={22} /> : <RadioIcon size={22} />}
            </span>
            <div className="min-w-[12rem] flex-1">
              <p className="font-display text-xl font-semibold tracking-wide">
                {!p.enabled ? "Alerts are off" : paused ? "Alerts are paused" : "Alerts are on"}
              </p>
              <p className="mt-0.5 text-sm text-haze">
                {paused
                  ? `Back on ${new Date(p.paused_until!).toLocaleString([], { weekday: "long", hour: "2-digit", minute: "2-digit" })}.`
                  : p.enabled ? "You'll be told the moment a camera sees something you picked." : "Nothing will be sent to you."}
              </p>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {p.enabled && (paused
                ? <Button size="sm" onClick={() => save({ paused_until: null })}>Resume now</Button>
                : <PauseMenu onPause={(until) => save({ paused_until: until })} />)}
              <Toggle label={p.enabled ? "On" : "Off"} checked={p.enabled} onChange={(enabled) => save({ enabled, paused_until: null })} />
            </div>
          </section>

          <div className={`flex flex-col gap-5 transition-opacity ${p.enabled ? "" : "opacity-60"}`}>
            <Card title="Tell me about">
              <div className="divide-y divide-bezel/60">
                <KindRow icon={<PersonIcon size={18} />} colour="text-sodium" title="People"
                         hint="When the AI engine sees a person. The alert includes the picture."
                         checked={p.on_person} onChange={(on_person) => save({ on_person })} />
                <KindRow icon={<MotionIcon size={18} />} colour="text-haze" title="Motion"
                         hint="Any movement, including trees, cars and changing light. Can be frequent."
                         checked={p.on_motion} onChange={(on_motion) => save({ on_motion })} />
                <KindRow icon={<NoSignalIcon size={18} />} colour="text-tally" title="Camera offline"
                         hint="When a camera stops sending a picture, and when it comes back."
                         checked={p.on_camera_offline} onChange={(on_camera_offline) => save({ on_camera_offline })} />
              </div>
            </Card>

            <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
              <CameraChoice prefs={p} cameras={cameras} onSave={save} />
              <WakingHours prefs={p} awake={data.status.awake} onSave={save} />
            </div>

            <WhereIAm data={data} onSave={save} onError={setError} />

            <Card title="Where alerts arrive">
              <div className="divide-y divide-bezel/60">
                <PushRow data={data} onSave={save} onChanged={setData} onTest={() => test("push")} testing={testing} />
                <TelegramRow data={data} onSave={save} onChanged={setData} reload={load} onTest={() => test("telegram")} testing={testing}
                             onOpenChannels={user.is_administrator ? onOpenChannels : undefined} />
                <NtfyRow data={data} onSave={save} onTest={() => test("ntfy")} testing={testing} />
                <EmailRow data={data} onSave={save} onTest={() => test("email")} testing={testing}
                          onOpenChannels={user.is_administrator ? onOpenChannels : undefined} />
              </div>
            </Card>
          </div>
        </div>

        <aside className="xl:sticky xl:top-5 xl:w-[340px]">
          <RecentAlerts recent={data.recent} />
        </aside>
      </div>
    </>
  );
}

function TestResults({ results, onClose }: { results: { channel: AlertChannel; ok: boolean; error: string | null }[]; onClose: () => void }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-lg border border-bezel bg-console-raised px-4 py-3 text-sm">
      <ul className="flex flex-1 flex-col gap-1">
        {results.map((r) => (
          <li key={r.channel} className={r.ok ? "text-signal" : "text-[#ff8d90]"}>
            {r.ok ? `Test sent by ${CHANNEL_NAMES[r.channel].toLowerCase()}.` : `${CHANNEL_NAMES[r.channel]} failed: ${r.error}`}
          </li>
        ))}
      </ul>
      <button aria-label="Dismiss" onClick={onClose} className="text-haze hover:text-phosphor"><CloseIcon size={16} /></button>
    </div>
  );
}

function PauseMenu({ onPause }: { onPause: (until: string) => void }) {
  const options: [string, () => Date][] = [
    ["Pause for 1 hour", () => new Date(Date.now() + 3_600_000)],
    ["Pause for 8 hours", () => new Date(Date.now() + 8 * 3_600_000)],
    ["Pause until tomorrow, 7:00", () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(7, 0, 0, 0);
      return d;
    }],
  ];
  return (
    <Select aria-label="Pause alerts" value="" className="h-8 !w-28 py-0 text-sm"
            onChange={(e) => {
              const option = options[Number(e.target.value)];
              if (option) onPause(option[1]().toISOString());
            }}>
      <option value="" disabled>Pause…</option>
      {options.map(([label], i) => <option key={label} value={i}>{label}</option>)}
    </Select>
  );
}

function KindRow({ icon, colour, title, hint, checked, onChange }:
  { icon: ReactNode; colour: string; title: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-console-raised ${colour}`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-haze">{hint}</p>
      </div>
      <Toggle label={title} hideLabel checked={checked} onChange={onChange} />
    </div>
  );
}

function CameraChoice({ prefs, cameras, onSave }:
  { prefs: AlertPreferences; cameras: Camera[]; onSave: (c: Partial<AlertPreferences>) => void }) {
  const chosen = new Set(prefs.camera_ids);
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id); else next.add(id);
    onSave({ camera_ids: [...next] });
  };
  return (
    <Card title="Cameras">
      <div className="flex flex-col gap-2">
        <Choice checked={prefs.all_cameras} onSelect={() => onSave({ all_cameras: true })}
                label="Every camera I can see" hint="Including cameras added later." />
        <Choice checked={!prefs.all_cameras} onSelect={() => onSave({ all_cameras: false })}
                label="Only the cameras I pick" />
      </div>
      {!prefs.all_cameras && (
        cameras.length === 0
          ? <p className="mt-3 text-sm text-haze">There are no cameras yet.</p>
          : (
            <div className="mt-3 flex flex-wrap gap-2">
              {cameras.map((camera) => {
                const on = chosen.has(camera.id);
                return (
                  <button key={camera.id} onClick={() => toggle(camera.id)} aria-pressed={on}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm ring-1 ring-inset transition-colors ${on ? "bg-sodium-wash text-sodium ring-sodium/40" : "bg-console-raised text-haze ring-bezel hover:text-phosphor"}`}>
                    {on && <CheckIcon size={14} />}{camera.name}
                  </button>
                );
              })}
            </div>
          )
      )}
      {!prefs.all_cameras && prefs.camera_ids.length === 0 && cameras.length > 0 && (
        <p className="mt-3 text-sm text-sodium">Pick at least one camera, or no alerts will be sent.</p>
      )}
    </Card>
  );
}

function Choice({ checked, onSelect, label, hint }: { checked: boolean; onSelect: () => void; label: string; hint?: string }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-2.5 ${checked ? "border-sodium/50 bg-console-raised" : "border-bezel/70 hover:border-bezel-strong"}`}>
      <input type="radio" checked={checked} onChange={onSelect} className="mt-1 accent-[var(--color-sodium)]" />
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-haze">{hint}</span>}
      </span>
    </label>
  );
}

// Suggested the first time someone sets waking hours.
const DEFAULT_WAKING: WakingWindow[] = [
  { days: [1, 2, 3, 4, 5], start: "06:30", end: "23:00" },
  { days: [0, 6], start: "08:00", end: "23:30" },
];

function WakingHours({ prefs, awake, onSave }: { prefs: AlertPreferences; awake: boolean; onSave: (c: Partial<AlertPreferences>) => void }) {
  const deviceZone = browserTimeZone();
  const windows = prefs.waking_hours;
  const set = (next: WakingWindow[]) => onSave({ waking_hours: next });
  const change = (i: number, patch: Partial<WakingWindow>) => set(windows.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  return (
    <Card title="When I'm awake">
      <div className="flex flex-col gap-2">
        <Choice checked={windows.length === 0} onSelect={() => set([])} label="Any time"
                hint="Alerts come whenever they happen." />
        <Choice checked={windows.length > 0} onSelect={() => windows.length === 0 && set(DEFAULT_WAKING)}
                label="I have waking hours" hint="Outside them, alerts wait and come together when you wake up." />
      </div>
      {windows.length > 0 && (
        <div className="mt-4 flex flex-col gap-3">
          {windows.map((w, i) => {
            const days = new Set(w.days);
            const toggleDay = (day: number) => {
              const next = new Set(days);
              if (next.has(day)) next.delete(day); else next.add(day);
              if (next.size) change(i, { days: [...next] });
            };
            return (
              <div key={i} className="flex flex-col gap-2 rounded-lg border border-bezel/70 p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-haze">From</span>
                  <input type="time" aria-label="Wake up" value={w.start}
                         onChange={(e) => e.target.value && change(i, { start: e.target.value })}
                         className="tabular h-9 rounded-lg border border-bezel bg-night px-2.5 text-phosphor" />
                  <span className="text-haze">to</span>
                  <input type="time" aria-label="Go to sleep" value={w.end}
                         onChange={(e) => e.target.value && change(i, { end: e.target.value })}
                         className="tabular h-9 rounded-lg border border-bezel bg-night px-2.5 text-phosphor" />
                  {w.end < w.start && <span className="text-haze-dim">next day</span>}
                  {windows.length > 1 && (
                    <button aria-label="Remove these hours" title="Remove these hours" onClick={() => set(windows.filter((_, j) => j !== i))}
                            className="ml-auto rounded-md p-1.5 text-haze hover:bg-console-raised hover:text-phosphor">
                      <CloseIcon size={16} />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1" role="group" aria-label="Days">
                  {DAYS.map(([day, label]) => (
                    <button key={day} aria-pressed={days.has(day)} onClick={() => toggleDay(day)}
                            className={`h-7 w-10 rounded-md text-xs font-medium ring-1 ring-inset ${days.has(day) ? "bg-sodium text-night ring-sodium" : "bg-console-raised text-haze ring-bezel hover:text-phosphor"}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          {windows.length < 14 && (
            <Button size="sm" variant="ghost" className="self-start"
                    onClick={() => set([...windows, { days: [1, 2, 3, 4, 5], start: "18:00", end: "23:00" }])}>
              Add more hours
            </Button>
          )}
          <div className="flex flex-col gap-2 border-t border-bezel/60 pt-3">
            <p className="text-sm font-medium">While I&apos;m asleep</p>
            <Choice checked={prefs.urgent_while_asleep} onSelect={() => onSave({ urgent_while_asleep: true })}
                    label="Urgent alerts still wake me" hint="Such as someone on the terrace at night. Others wait for the morning." />
            <Choice checked={!prefs.urgent_while_asleep} onSelect={() => onSave({ urgent_while_asleep: false })}
                    label="Everything waits for the morning" hint="Nothing comes until you wake up, urgent alerts included." />
          </div>
          <p className="text-xs text-haze-dim">
            {awake ? "You're in your waking hours now." : "You're outside your waking hours now: alerts are waiting for you."}{" "}
            Times are in {prefs.timezone.replace(/_/g, " ")}.{" "}
            {!sameZone(prefs.timezone, deviceZone) && (
              <button className="text-sodium hover:underline" onClick={() => onSave({ timezone: deviceZone })}>
                Use this device&apos;s time zone ({deviceZone.replace(/_/g, " ")})
              </button>
            )}
          </p>
        </div>
      )}
      <label className="mt-4 flex flex-wrap items-center gap-2 border-t border-bezel/60 pt-4 text-sm">
        <span className="text-haze">Repeat alerts from the same camera at most every</span>
        <Select value={prefs.cooldown_minutes} onChange={(e) => onSave({ cooldown_minutes: Number(e.target.value) })} className="h-8 !w-auto py-0">
          {COOLDOWNS.map((m) => <option key={m} value={m}>{m === 0 ? "time (no limit)" : m === 60 ? "hour" : `${m} min`}</option>)}
        </Select>
      </label>
    </Card>
  );
}

const NEARBY_TEXT: Record<AlertsOverview["status"]["reason"], string> = {
  on_duty: "You're on duty, so you count as nearby.",
  away: "You're set as away.",
  home_network: "SentinelCore is open on the site's own network.",
  location: "Your phone's location is near the site.",
  unknown: "Nothing says you're near the site right now.",
};

function distanceText(metres: number): string {
  return metres >= 1000 ? `${Math.round(metres / 100) / 10} km` : `${metres} m`;
}

function WhereIAm({ data, onSave, onError }: { data: AlertsOverview; onSave: (c: Partial<AlertPreferences>) => Promise<void> | void; onError: (m: string) => void }) {
  const p = data.preferences;
  const s = data.status;
  const [locating, setLocating] = useState(false);
  const canLocate = locationAvailable();

  async function shareLocation(on: boolean) {
    if (!on) {
      await onSave({ share_location: false });
      window.dispatchEvent(new CustomEvent(LOCATION_SETTING_EVENT, { detail: false }));
      return;
    }
    setLocating(true);
    try {
      // Asked here, on the tap, so the browser shows its permission prompt.
      const position = await currentPosition();
      await onSave({ share_location: true });
      await sendPosition(position).catch(() => null);
      window.dispatchEvent(new CustomEvent(LOCATION_SETTING_EVENT, { detail: true }));
      await onSave({});
    } catch (err) {
      const denied = (err as GeolocationPositionError).code === 1;
      onError(denied ? "The browser is blocking location for this site. Allow it in the site's settings, then try again."
                     : "Couldn't get this phone's location. Try again outside or near a window.");
    } finally {
      setLocating(false);
    }
  }

  return (
    <Card title="Where I am">
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${s.nearby ? "bg-signal" : "bg-haze-dim"}`} aria-hidden="true" />
          <p className="text-sm">
            <span className="font-medium">{s.nearby ? "Nearby" : "Not nearby"}.</span>{" "}
            <span className="text-haze">{NEARBY_TEXT[s.reason]}</span>
          </p>
        </div>
        <p className="max-w-prose text-sm text-haze">
          {s.escalate_after_minutes > 0
            ? <>Alerts go first to people within {distanceText(s.nearby_metres)} of the site. If nobody taps &ldquo;I&apos;m on it&rdquo; within {s.escalate_after_minutes} {s.escalate_after_minutes === 1 ? "minute" : "minutes"}, everyone is told.</>
            : <>Everyone is told about alerts at the same time.</>}
        </p>
        <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label="Where I am">
          <Choice checked={p.presence === "auto"} onSelect={() => onSave({ presence: "auto" })}
                  label="Work it out" hint="Nearby while SentinelCore is open on the site's Wi-Fi, or your phone is close." />
          <Choice checked={p.presence === "on_duty"} onSelect={() => onSave({ presence: "on_duty" })}
                  label="On duty" hint="Always counted as nearby. For guards on a shift." />
          <Choice checked={p.presence === "away"} onSelect={() => onSave({ presence: "away" })}
                  label="Away" hint="Told only if nobody nearby takes it on." />
        </div>
        {p.presence === "auto" && (
          <div className="flex flex-wrap items-center gap-3 border-t border-bezel/60 pt-4">
            <div className="min-w-[14rem] flex-1">
              <p className="text-sm font-medium">Use this phone&apos;s location</p>
              <p className="text-xs text-haze">
                {!s.site_located ? "Needs the site's location, set on the Map page."
                  : !canLocate ? "Needs SentinelCore opened over https, for example through remote access."
                  : "Only while SentinelCore is open. Only whether you're near the site is kept, never where you are."}
              </p>
            </div>
            <Toggle label={locating ? "Finding you…" : p.share_location ? "On" : "Off"} checked={p.share_location}
                    disabled={locating || (!p.share_location && (!s.site_located || !canLocate))}
                    onChange={(on) => void shareLocation(on)} />
          </div>
        )}
      </div>
    </Card>
  );
}

// ---- channels ----

function ChannelRow({ icon, title, status, children, actions }:
  { icon: ReactNode; title: string; status?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-3 py-4 first:pt-0 last:pb-0">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-console-raised text-phosphor">{icon}</span>
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">{title}</p>
          {status}
        </div>
        <div className="mt-1 text-sm text-haze">{children}</div>
      </div>
      {actions && <div className="flex w-full shrink-0 flex-wrap items-center gap-2 pl-12 sm:w-auto sm:justify-end sm:pl-0">{actions}</div>}
    </div>
  );
}

const PUSH_PROBLEMS: Record<Exclude<PushSupport, { ok: true }>["reason"], string> = {
  insecure: "Phone notifications need the portal opened over HTTPS, such as its Tailscale address. They can't be turned on from this address.",
  "ios-not-installed": "On iPhone and iPad, first add SentinelCore to your Home Screen (Share, then Add to Home Screen; the steps are under Account), then open it from there.",
  unsupported: "This browser can't receive notifications.",
  denied: "Notifications are blocked for this site. Allow them in your browser's site settings, then reload.",
};

function PushRow({ data, onSave, onChanged, onTest, testing }:
  { data: AlertsOverview; onSave: (c: Partial<AlertPreferences>) => void; onChanged: (d: AlertsOverview) => void; onTest: () => void; testing: boolean }) {
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [thisEndpoint, setThisEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setSupport(pushSupport());
    currentSubscription().then((s) => setThisEndpoint(s?.endpoint ?? null)).catch(() => {});
  }, []);

  async function turnOn() {
    if (!data.channels.push.public_key) return;
    setBusy(true);
    setError("");
    try {
      const sub = await subscribe(data.channels.push.public_key);
      onChanged(await api<AlertsOverview>("/alerts/devices", { method: "POST", body: { ...sub, device_label: deviceLabel() } }));
      setThisEndpoint(sub.endpoint ?? null);
    } catch (err) {
      setError((err as Error).message);
      setSupport(pushSupport());
    } finally {
      setBusy(false);
    }
  }

  async function turnOffHere() {
    setBusy(true);
    try {
      const endpoint = await unsubscribe();
      if (endpoint) onChanged(await api<AlertsOverview>("/alerts/devices/forget", { method: "POST", body: { endpoint } }));
      setThisEndpoint(null);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    onChanged(await api<AlertsOverview>(`/alerts/devices/${id}`, { method: "DELETE" }));
  }

  const p = data.preferences;
  const subscribedHere = !!thisEndpoint;
  return (
    <ChannelRow
      icon={<PhoneIcon size={18} />}
      title="Phone notifications"
      status={data.devices.length > 0 && (p.push_enabled ? <Badge tone="signal">On</Badge> : <Badge>Off</Badge>)}
      actions={<>
        {data.devices.length > 0 && p.push_enabled && <Button size="sm" variant="ghost" onClick={onTest} disabled={testing}>Test</Button>}
        {data.devices.length > 0 && <Toggle label="Phone notifications" hideLabel checked={p.push_enabled} onChange={(push_enabled) => onSave({ push_enabled })} />}
      </>}
    >
      <p>Notifications from SentinelCore itself on your phone or computer, with no other app needed.</p>
      {support && !support.ok && !subscribedHere && <p className="mt-2 text-sodium">{PUSH_PROBLEMS[support.reason]}</p>}
      {support?.ok && !subscribedHere && (
        <Button size="sm" variant="primary" className="mt-3" onClick={turnOn} disabled={busy || !data.channels.push.available}>
          {busy ? "Turning on…" : "Turn on for this device"}
        </Button>
      )}
      <ErrorText>{error}</ErrorText>
      {data.devices.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {data.devices.map((d) => (
            <li key={d.id} className="flex items-center gap-2 rounded-lg bg-console-raised/60 px-3 py-2 text-phosphor">
              <span className="flex-1">{d.device_label}</span>
              <span className="text-xs text-haze-dim">
                {d.last_used_at ? `Last alert ${new Date(d.last_used_at).toLocaleDateString([], { day: "numeric", month: "short" })}` : "No alerts yet"}
              </span>
              <button aria-label={`Remove ${d.device_label}`} title="Remove this device"
                      onClick={() => void remove(d.id)} className="text-haze hover:text-[#ff8d90]"><CloseIcon size={15} /></button>
            </li>
          ))}
        </ul>
      )}
      {subscribedHere && (
        <button onClick={turnOffHere} disabled={busy} className="mt-2 text-sm text-haze underline-offset-2 hover:text-phosphor hover:underline">
          Turn off for this device
        </button>
      )}
    </ChannelRow>
  );
}

function TelegramRow({ data, onSave, onChanged, reload, onTest, testing, onOpenChannels }:
  { data: AlertsOverview; onSave: (c: Partial<AlertPreferences>) => void; onChanged: (d: AlertsOverview) => void;
    reload: () => Promise<void>; onTest: () => void; testing: boolean; onOpenChannels?: () => void }) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const p = data.preferences;

  // After opening Telegram, check back until the bot reports the chat.
  useEffect(() => {
    if (!waiting) return;
    if (p.telegram_connected) {
      setWaiting(false);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > 15 * 60_000) setWaiting(false);
      else void reload();
    }, 3000);
    return () => clearInterval(timer);
  }, [waiting, p.telegram_connected, reload]);

  async function connect() {
    setError("");
    // Open the window first, so the browser doesn't treat it as an unwanted popup.
    const win = window.open("about:blank", "_blank");
    try {
      const { url } = await api<{ url: string }>("/alerts/telegram/link", { method: "POST" });
      if (win) win.location.href = url; else window.location.href = url;
      setWaiting(true);
    } catch (err) {
      win?.close();
      setError((err as Error).message);
    }
  }

  async function disconnect() {
    onChanged(await api<AlertsOverview>("/alerts/telegram", { method: "DELETE" }));
  }

  if (!data.channels.telegram.available) {
    return (
      <ChannelRow icon={<SendIcon size={18} />} title="Telegram" status={<Badge>Not set up</Badge>}>
        {onOpenChannels
          ? <p>Messages from your own Telegram bot, with the camera&apos;s picture. <button className="text-sodium hover:underline" onClick={onOpenChannels}>Set up a bot</button> (takes two minutes).</p>
          : <p>Your Administrator hasn&apos;t set up Telegram.</p>}
      </ChannelRow>
    );
  }
  return (
    <ChannelRow
      icon={<SendIcon size={18} />}
      title="Telegram"
      status={p.telegram_connected ? (p.telegram_enabled ? <Badge tone="signal">On</Badge> : <Badge>Off</Badge>) : undefined}
      actions={p.telegram_connected ? <>
        {p.telegram_enabled && <Button size="sm" variant="ghost" onClick={onTest} disabled={testing}>Test</Button>}
        <Toggle label="Telegram" hideLabel checked={p.telegram_enabled} onChange={(telegram_enabled) => onSave({ telegram_enabled })} />
      </> : <Button size="sm" variant="primary" onClick={connect} disabled={waiting}>{waiting ? "Waiting for Telegram…" : "Connect Telegram"}</Button>}
    >
      {p.telegram_connected ? (
        <p>
          Messages from @{data.channels.telegram.bot_username}, with the camera&apos;s picture.{" "}
          <button className="text-haze underline-offset-2 hover:text-phosphor hover:underline" onClick={disconnect}>Disconnect</button>
        </p>
      ) : waiting ? (
        <p className="text-sodium">In Telegram, tap Start in the chat with @{data.channels.telegram.bot_username}. This page updates by itself.</p>
      ) : (
        <p>Messages from @{data.channels.telegram.bot_username}, with the camera&apos;s picture. Opens Telegram to connect.</p>
      )}
      <ErrorText>{error}</ErrorText>
    </ChannelRow>
  );
}

function NtfyRow({ data, onSave, onTest, testing }:
  { data: AlertsOverview; onSave: (c: Partial<AlertPreferences> & { ntfy_topic?: string | null }) => void; onTest: () => void; testing: boolean }) {
  const p = data.preferences;
  const [topic, setTopic] = useState(p.ntfy_topic ?? "");
  const [copied, setCopied] = useState(false);
  useEffect(() => setTopic(p.ntfy_topic ?? ""), [p.ntfy_topic]);
  const server = data.channels.ntfy.server.replace(/^https?:\/\//, "");

  return (
    <ChannelRow
      icon={<BellRing />}
      title="ntfy"
      status={p.ntfy_enabled ? <Badge tone="signal">On</Badge> : undefined}
      actions={<>
        {p.ntfy_enabled && <Button size="sm" variant="ghost" onClick={onTest} disabled={testing}>Test</Button>}
        <Toggle label="ntfy" hideLabel checked={p.ntfy_enabled} onChange={(ntfy_enabled) => onSave({ ntfy_enabled })} />
      </>}
    >
      <p>A free, open-source notification app for Android and iPhone.</p>
      {p.ntfy_enabled && (
        <div className="mt-3 flex flex-col gap-2">
          <p>In the ntfy app, tap +, and subscribe to this topic{server !== "ntfy.sh" ? <> on <span className="text-phosphor">{server}</span></> : null}:</p>
          <div className="flex flex-wrap items-center gap-2">
            <input value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="ntfy topic"
                   onBlur={() => topic && topic !== p.ntfy_topic && onSave({ ntfy_topic: topic })}
                   className="h-9 min-w-0 flex-1 rounded-lg border border-bezel bg-night px-3 text-phosphor sm:max-w-xs" />
            <Button size="sm" onClick={() => {
              void navigator.clipboard?.writeText(topic).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}>{copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}{copied ? "Copied" : "Copy"}</Button>
          </div>
          <p className="text-xs text-haze-dim">Anyone who knows the topic name can read its alerts, so keep it hard to guess.</p>
        </div>
      )}
    </ChannelRow>
  );
}

function BellRing() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 10a6 6 0 0 1 12 0c0 4.5 1.8 6 1.8 6H4.2S6 14.5 6 10Z" /><path d="M10 19.5a2.2 2.2 0 0 0 4 0" /><path d="M2.5 8.5a9 9 0 0 1 2.5-4.5M21.5 8.5A9 9 0 0 0 19 4" />
    </svg>
  );
}

function EmailRow({ data, onSave, onTest, testing, onOpenChannels }:
  { data: AlertsOverview; onSave: (c: Partial<AlertPreferences>) => void; onTest: () => void; testing: boolean; onOpenChannels?: () => void }) {
  const p = data.preferences;
  const { available, address } = data.channels.email;
  if (!available) {
    return (
      <ChannelRow icon={<MailIcon size={18} />} title="Email" status={<Badge>Not set up</Badge>}>
        {onOpenChannels
          ? <p>Needs an email account to send from. <button className="text-sodium hover:underline" onClick={onOpenChannels}>Set up email</button></p>
          : <p>Your Administrator hasn&apos;t set up email.</p>}
      </ChannelRow>
    );
  }
  return (
    <ChannelRow
      icon={<MailIcon size={18} />}
      title="Email"
      status={p.email_enabled && address ? <Badge tone="signal">On</Badge> : undefined}
      actions={address ? <>
        {p.email_enabled && <Button size="sm" variant="ghost" onClick={onTest} disabled={testing}>Test</Button>}
        <Toggle label="Email" hideLabel checked={p.email_enabled} onChange={(email_enabled) => onSave({ email_enabled })} />
      </> : undefined}
    >
      {address
        ? <p>To <span className="text-phosphor">{address}</span>, with the picture attached. <Link href="/account" className="text-haze underline-offset-2 hover:text-phosphor hover:underline">Change address</Link></p>
        : <p>Add an email address on your <Link href="/account" className="text-sodium hover:underline">Account</Link> page first.</p>}
    </ChannelRow>
  );
}

function RecentAlerts({ recent }: { recent: AlertsOverview["recent"] }) {
  return (
    <Card title="Recently sent">
      {recent.length === 0 ? (
        <p className="text-sm text-haze">Nothing sent yet. Alerts you receive, and any that fail, show up here.</p>
      ) : (
        <ol className="flex flex-col">
          {recent.map((r, i) => {
            const display = r.event_type ? eventDisplay({ type: r.event_type, label: null }) : null;
            return (
              <li key={i} className="flex gap-3 border-b border-bezel/50 py-2.5 text-sm last:border-0">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${r.ok ? "bg-signal" : "bg-tally"}`} aria-label={r.ok ? "Sent" : "Failed"} role="img" />
                <div className="min-w-0 flex-1">
                  <p className="text-phosphor">
                    {display ? `${display.title}${r.camera_name ? ` at ${r.camera_name}` : ""}` : "Test alert"}
                  </p>
                  <p className="text-xs text-haze">
                    {CHANNEL_NAMES[r.channel]}, {new Date(r.at).toLocaleDateString([], { day: "numeric", month: "short" })} {formatTime(r.at, false)}
                  </p>
                  {!r.ok && r.error && <p className="mt-0.5 text-xs text-[#ff8d90]">{r.error}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
