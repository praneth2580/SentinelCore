"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityChart, SERIES_COLOURS } from "@/components/activity-chart";
import { SnapshotThumb } from "@/components/event-snapshot";
import { ArrowDownIcon, ArrowUpIcon, ChipIcon, DiskIcon, PersonIcon, ShieldIcon, UsersIcon } from "@/components/icons";
import { InstallBanner } from "@/components/install";
import { Card, EmptyState, ErrorText, PageHeader, StatusDot } from "@/components/ui";
import { api } from "@/lib/api";
import { can, useAuth } from "@/lib/auth";
import { formatTime } from "@/lib/event-display";
import { formatBytes, formatCount, timeAgo } from "@/lib/format";
import { useSocketConnected, useSocketEvent } from "@/lib/socket";
import type { Dashboard, DashboardCamera, DashboardRange } from "@/lib/types";

const RANGES: { value: DashboardRange; label: string; period: string }[] = [
  { value: "24h", label: "24 hours", period: "the last 24 hours" },
  { value: "7d", label: "7 days", period: "the last 7 days" },
  { value: "30d", label: "30 days", period: "the last 30 days" },
];
const RANGE_KEY = "sentinelcore.overview-range";
// The AI engine sends a frame from each camera about every 30 seconds; older than this means it stopped.
const AI_STALE_MS = 3 * 60_000;

function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export default function OverviewPage() {
  const { user } = useAuth();
  const connected = useSocketConnected();
  const [range, setRange] = useState<DashboardRange>("24h");
  const [data, setData] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [, tick] = useState(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const saved = localStorage.getItem(RANGE_KEY);
    if (saved === "24h" || saved === "7d" || saved === "30d") setRange(saved);
  }, []);

  const load = useCallback(async (r: DashboardRange) => {
    setLoading(true);
    try {
      setData(await api<Dashboard>(`/dashboard?range=${r}&tz=${encodeURIComponent(timeZone())}`));
      setError("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range);
    const timer = setInterval(() => void load(range), 60_000);
    return () => clearInterval(timer);
  }, [range, load]);

  // "12 s ago" labels stay current between refreshes.
  useEffect(() => {
    const timer = setInterval(() => tick((t) => t + 1), 15_000);
    return () => clearInterval(timer);
  }, []);

  // New activity or a camera changing state: refresh shortly after (batched).
  const soon = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => void load(range), 2500);
  }, [load, range]);
  useSocketEvent("event:new", soon);
  useSocketEvent("camera:status", soon);

  function choose(value: DashboardRange) {
    setRange(value);
    localStorage.setItem(RANGE_KEY, value);
  }

  const period = RANGES.find((r) => r.value === range)!.period;
  const events = can(user, "events.view");

  return (
    <div className="max-w-[1400px]">
      <PageHeader
        title="Overview"
        context={<span className="inline-flex items-center gap-2">
          <span className={`h-1.5 w-1.5 rounded-full ${connected ? "bg-signal" : "bg-haze-dim"}`} />
          {connected ? `Updating live. Showing ${period}.` : `Reconnecting. Showing ${period}.`}
        </span>}
      />

      <InstallBanner />

      {/* One filter row; it scopes everything below. */}
      <div role="radiogroup" aria-label="Period" className="mb-5 inline-flex rounded-lg border border-bezel bg-console p-1">
        {RANGES.map((r) => (
          <button key={r.value} role="radio" aria-checked={range === r.value} onClick={() => choose(r.value)}
                  className={`rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors ${range === r.value ? "bg-console-raised text-phosphor ring-1 ring-bezel-strong" : "text-haze hover:text-phosphor"}`}>
            {r.label}
          </button>
        ))}
      </div>

      <ErrorText>{error}</ErrorText>
      {!data ? (
        !error && <p className="text-sm text-haze">Loading the overview…</p>
      ) : (
        <div className={`flex flex-col gap-5 transition-opacity ${loading ? "opacity-70" : ""}`}>
          <Readouts data={data} period={period} />

          {events && data.series && (
            <div className="flex flex-col gap-5 xl:flex-row">
              <Card title="Activity" className="min-w-0 flex-1">
                <ActivityChart series={data.series} range={data.range} />
              </Card>
              <RecentPeople data={data} />
            </div>
          )}

          <Cameras data={data} />
          {data.system && <System data={data} period={period} />}
        </div>
      )}
    </div>
  );
}

// ---- the readout strip ----

function Change({ now, before, period }: { now: number; before: number; period: string }) {
  const previous = period.replace("the last", "the previous");
  if (now === before) return <span className="text-haze-dim">Same as {previous}</span>;
  const up = now > before;
  return (
    <span className="inline-flex items-center gap-1 text-haze">
      {up ? <ArrowUpIcon size={13} /> : <ArrowDownIcon size={13} />}
      {Math.abs(now - before).toLocaleString("en-US")} {up ? "more" : "fewer"} than {previous}
    </span>
  );
}

function Readout({ label, value, detail, swatch }: { label: string; value: ReactNode; detail?: ReactNode; swatch?: string }) {
  return (
    <div className="min-w-0 px-5 py-4">
      <p className="flex items-center gap-2 text-sm text-haze">
        {swatch && <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: swatch }} />}
        {label}
      </p>
      <p className="mt-1 text-[2rem] leading-tight font-semibold text-phosphor">{value}</p>
      {detail && <p className="mt-0.5 text-xs">{detail}</p>}
    </div>
  );
}

/** "Driveway is offline", "Driveway and Back garden are offline", "Driveway, Back garden and 2 more are offline". */
function offlineSummary(names: string[]): string {
  if (names.length === 1) return `${names[0]} is offline`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are offline`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more are offline`;
}

function Readouts({ data, period }: { data: Dashboard; period: string }) {
  const cameras = data.cameras.filter((c) => c.enabled);
  const online = cameras.filter((c) => c.status === "online").length;
  const offline = cameras.filter((c) => c.status === "offline");
  const t = data.totals;
  return (
    <section aria-label="Summary"
             className="grid gap-px overflow-hidden rounded-xl border border-bezel/70 bg-bezel/70 sm:grid-cols-2 lg:grid-cols-4 [&>*]:bg-console">
      <Readout
        label="Cameras online"
        value={cameras.length === 0 ? "None" : <>{online}<span className="text-xl font-medium text-haze"> of {cameras.length}</span></>}
        detail={offline.length > 0
          ? <span className="inline-flex items-center gap-1.5 text-[#ff8d90]"><StatusDot status="offline" />{offlineSummary(offline.map((c) => c.name))}</span>
          : cameras.length > 0 ? <span className="inline-flex items-center gap-1.5 text-haze"><StatusDot status="online" />All showing a picture</span> : <span className="text-haze">No cameras are turned on</span>}
      />
      {t ? (
        <>
          <Readout label="People seen" swatch={SERIES_COLOURS.people} value={formatCount(t.people)} detail={<Change now={t.people} before={t.previous_people} period={period} />} />
          <Readout label="Motion" swatch={SERIES_COLOURS.motion} value={formatCount(t.motion)} detail={<Change now={t.motion} before={t.previous_motion} period={period} />} />
          <Readout
            label="Alerts sent to you"
            value={formatCount(data.my_alerts?.sent ?? 0)}
            detail={data.my_alerts?.failed
              ? <Link href="/alerts" className="text-[#ff8d90] hover:underline">{data.my_alerts.failed} failed to send</Link>
              : <Link href="/alerts" className="text-haze hover:text-phosphor hover:underline">Alert settings</Link>}
          />
        </>
      ) : (
        <Readout label="Cameras went offline" value={formatCount(data.cameras.reduce((n, c) => n + c.went_offline, 0))} detail={<span className="text-haze">In {period}</span>} />
      )}
    </section>
  );
}

// ---- recent people ----

function RecentPeople({ data }: { data: Dashboard }) {
  const people = data.recent_people ?? [];
  return (
    <Card title="Latest people seen" className="xl:w-[380px]">
      {people.length === 0 ? (
        <p className="text-sm text-haze">
          Pictures of people the cameras see show up here. Person detection needs the AI engine running.
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3">
          {people.slice(0, 6).map((event) => (
            <li key={event.id} className="min-w-0">
              <SnapshotThumb event={event} className="aspect-video w-full" />
              <p className="mt-1.5 truncate text-sm text-phosphor">{event.camera_name}</p>
              <p className="tabular text-xs text-haze">{formatTime(event.occurred_at)}, {timeAgo(event.occurred_at)}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---- cameras ----

function Cameras({ data }: { data: Dashboard }) {
  const { user } = useAuth();
  const events = data.totals !== undefined;
  const admin = data.system !== undefined;
  const maxPeople = Math.max(1, ...data.cameras.map((c) => c.people ?? 0));

  if (data.cameras.length === 0) {
    return (
      <EmptyState icon={<PersonIcon size={22} />} title="No cameras yet"
                  action={can(user, "cameras.manage") ? <Link href="/cameras" className="text-sm font-medium text-sodium hover:underline">Add a camera</Link> : undefined}>
        Once cameras are added, their health and activity are summarised here.
      </EmptyState>
    );
  }

  return (
    <Card title="Cameras" padded={false}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-y border-bezel text-haze">
            <tr>
              <th className="px-5 py-2.5 font-medium">Camera</th>
              {events && <th className="px-4 py-2.5 font-medium">People seen</th>}
              {events && <th className="px-4 py-2.5 text-right font-medium">Motion</th>}
              <th className="px-4 py-2.5 text-right font-medium">Went offline</th>
              {events && <th className="px-4 py-2.5 font-medium">Last activity</th>}
              <th className="px-4 py-2.5 font-medium">Analysed</th>
              <th className="px-5 py-2.5 font-medium">Recording</th>
            </tr>
          </thead>
          <tbody>
            {data.cameras.map((camera) => (
              <CameraRow key={camera.id} camera={camera} events={events} admin={admin} maxPeople={maxPeople} />
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function CameraRow({ camera, events, admin, maxPeople }: { camera: DashboardCamera; events: boolean; admin: boolean; maxPeople: number }) {
  const status = !camera.enabled ? "unknown" : camera.status;
  const statusText = !camera.enabled ? "Turned off" : camera.status === "online" ? "Online" : camera.status === "offline" ? "Offline" : "Checking";
  const analysedFresh = camera.analysed_at && Date.now() - new Date(camera.analysed_at).getTime() < AI_STALE_MS;
  const people = camera.people ?? 0;
  return (
    <tr className="border-b border-bezel/50 last:border-0">
      <td className="px-5 py-3">
        <div className="flex items-center gap-2.5 whitespace-nowrap">
          <StatusDot status={status} />
          <span className="font-medium text-phosphor">{camera.name}</span>
          <span className={`text-xs ${camera.status === "offline" && camera.enabled ? "text-[#ff8d90]" : "text-haze-dim"}`}>{statusText}</span>
        </div>
      </td>
      {events && (
        <td className="px-4 py-3">
          {/* A meter list: one hue, bars aligned, the figure beside. */}
          <div className="flex items-center gap-2.5">
            <span className="h-2 w-28 overflow-hidden rounded-full bg-console-raised">
              <span className="block h-full rounded-full" style={{ width: `${(people / maxPeople) * 100}%`, background: SERIES_COLOURS.people }} />
            </span>
            <span className="tabular w-10 text-phosphor">{people.toLocaleString("en-US")}</span>
          </div>
        </td>
      )}
      {events && <td className="tabular px-4 py-3 text-right">{(camera.motion ?? 0).toLocaleString("en-US")}</td>}
      <td className={`tabular px-4 py-3 text-right ${camera.went_offline > 0 ? "text-[#ff8d90]" : ""}`}>
        <span title={camera.last_offline_at ? `Last time ${timeAgo(camera.last_offline_at)}` : undefined}>{camera.went_offline}</span>
      </td>
      {events && <td className="px-4 py-3 text-haze">{camera.last_activity_at ? timeAgo(camera.last_activity_at) : "None"}</td>}
      <td className="px-4 py-3">
        {!camera.enabled ? <span className="text-haze-dim">No</span>
          : analysedFresh ? <span className="text-haze">{timeAgo(camera.analysed_at!)}</span>
          : <span className="text-sodium" title="The AI engine hasn't sent a frame from this camera recently">Not being analysed</span>}
      </td>
      <td className="px-5 py-3 text-haze">
        {camera.record && camera.enabled ? "On" : "Off"}
        {admin && camera.recorded_bytes !== undefined && camera.recorded_bytes > 0 && <span className="text-haze-dim">, {formatBytes(camera.recorded_bytes)}</span>}
      </td>
    </tr>
  );
}

// ---- system (Administrators) ----

function SystemPanel({ icon, title, children, href }: { icon: ReactNode; title: string; children: ReactNode; href?: string }) {
  return (
    <section className="rounded-xl border border-bezel/70 bg-console p-5">
      <h3 className="mb-3 flex items-center gap-2.5 font-display text-lg font-semibold tracking-wide">
        <span className="text-haze">{icon}</span>
        {href ? <Link href={href} className="hover:text-sodium">{title}</Link> : title}
      </h3>
      {children}
    </section>
  );
}

function Line({ label, value, tone }: { label: string; value: ReactNode; tone?: "warn" | "bad" }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-bezel/40 py-1.5 text-sm last:border-0">
      <span className="text-haze">{label}</span>
      <span className={`tabular ${tone === "bad" ? "text-[#ff8d90]" : tone === "warn" ? "text-sodium" : "text-phosphor"}`}>{value}</span>
    </div>
  );
}

function System({ data, period }: { data: Dashboard; period: string }) {
  const s = data.system!;
  const disk = s.storage?.disk;
  const used = disk ? disk.total - disk.free : 0;
  const share = disk ? used / disk.total : 0;
  // Meter fill carries severity; the track is a lighter step of the same family.
  const fill = share >= 0.95 ? "#e5484d" : share >= 0.85 ? "#f5a524" : "#8fb3d4";
  const aiFresh = s.ai_seen_at && Date.now() - new Date(s.ai_seen_at).getTime() < AI_STALE_MS;
  const enabledCameras = data.cameras.filter((c) => c.enabled).length;

  return (
    <div>
      <h2 className="mb-3 font-display text-xl font-semibold tracking-wide">System</h2>
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        <SystemPanel icon={<DiskIcon size={18} />} title="Storage">
          {disk ? (
            <>
              <div className="mb-1 flex items-baseline justify-between text-sm">
                <span className="text-phosphor"><span className="text-2xl font-semibold">{formatBytes(disk.free)}</span> free</span>
                <span className="tabular text-haze">{Math.round(share * 100)}% used</span>
              </div>
              <div className="mb-3 h-2 overflow-hidden rounded-full bg-bezel" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label="Disk used">
                <div className="h-full rounded-full" style={{ width: `${share * 100}%`, background: fill }} />
              </div>
              <Line label="Recordings" value={formatBytes(s.storage?.recordings_bytes ?? 0)} />
              <Line label="Event pictures" value={formatBytes(s.storage?.snapshots_bytes ?? 0)} />
              <Line label="Disk size" value={formatBytes(disk.total)} />
              {share >= 0.85 && <p className="mt-2 text-xs text-sodium">The disk is nearly full. Shorten how long recordings are kept, or add a disk.</p>}
            </>
          ) : (
            <p className="text-sm text-haze">The recordings folder isn&apos;t visible to the server, so disk use can&apos;t be measured.</p>
          )}
        </SystemPanel>

        <SystemPanel icon={<ChipIcon size={18} />} title="AI engine">
          {aiFresh ? (
            <>
              <p className="mb-2 inline-flex items-center gap-2 text-sm text-signal"><StatusDot status="online" />Running</p>
              <Line label="Last frame" value={timeAgo(s.ai_seen_at!)} />
              <Line label="Cameras analysed" value={`${data.cameras.filter((c) => c.analysed_at && Date.now() - new Date(c.analysed_at).getTime() < AI_STALE_MS).length} of ${enabledCameras}`} />
            </>
          ) : (
            <>
              <p className="mb-2 inline-flex items-center gap-2 text-sm text-sodium"><StatusDot status="unknown" />Not reporting</p>
              <p className="text-sm text-haze">
                {s.ai_seen_at ? `Last heard from ${timeAgo(s.ai_seen_at)}. ` : ""}
                Person and motion detection, pictures and the live map need it running.
              </p>
            </>
          )}
        </SystemPanel>

        <SystemPanel icon={<UsersIcon size={18} />} title="People" href="/users">
          <Line label="Active accounts" value={s.users.active} />
          <Line label="Disabled" value={s.users.disabled} />
          <Line label="Expiring within 7 days" value={s.users.expiring_soon} tone={s.users.expiring_soon ? "warn" : undefined} />
          <Line label="Expired" value={s.users.expired} />
        </SystemPanel>

        <SystemPanel icon={<ShieldIcon size={18} />} title="Sign-ins and alerts" href="/audit">
          <Line label="Sign-ins" value={s.sign_ins.sign_ins} />
          <Line label="Failed sign-ins" value={s.sign_ins.failed} tone={s.sign_ins.failed ? "bad" : undefined} />
          <Line label="Alerts delivered" value={s.alerts.sent} />
          <Line label="Alerts that failed" value={s.alerts.failed} tone={s.alerts.failed ? "bad" : undefined} />
          <p className="mt-2 text-xs text-haze-dim">In {period}.</p>
        </SystemPanel>
      </div>
    </div>
  );
}
