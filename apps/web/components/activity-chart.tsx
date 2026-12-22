"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { DashboardRange } from "@/lib/types";

// Stacked columns of people and motion over time. Colours validated for the dark panel (#16222f):
// both inside the dark lightness band, CVD ΔE 28 apart. People sit on the baseline so they compare across columns.
export const SERIES_COLOURS = { people: "#d28e05", motion: "#338ced" } as const;

type Point = { start: string; people: number; motion: number };

const PLOT_HEIGHT = 200;
const AXIS_BAND = 28; // room for the x-axis labels, inside the chart's height
const LEFT = 36;
const TOP = 8;
const GAP = 2; // surface gap between stacked segments

/** "2026-12-22T14:00" → parts, without time zone conversion (the server already bucketed in the user's zone). */
function parts(start: string) {
  const [date, time] = start.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  const month = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
  return { day: d, weekday, month, time };
}

function axisLabel(start: string, range: DashboardRange): string {
  const p = parts(start);
  if (range === "24h") return p.time;
  if (range === "7d") return `${p.weekday} ${p.day}`;
  return `${p.day} ${p.month}`;
}

function longLabel(start: string, range: DashboardRange, last: boolean): string {
  const p = parts(start);
  if (range === "24h") {
    const hour = Number(p.time.slice(0, 2));
    const label = `${p.time} to ${String((hour + 1) % 24).padStart(2, "0")}:00`;
    return last ? `${label} (so far)` : label;
  }
  const label = `${p.weekday} ${p.day} ${p.month}`;
  return last ? `${label} (today so far)` : label;
}

/** A clean maximum and tick step for the y-axis: 0 / 5 / 10 / 15 / 20. */
function niceScale(max: number): { top: number; step: number } {
  if (max <= 4) return { top: 4, step: 1 };
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * magnitude).find((s) => s >= rough) ?? 10 * magnitude;
  return { top: Math.ceil(max / step) * step, step };
}

/** A column segment with a 4px rounded data-end on top and a square base. */
function topRounded(x: number, y: number, w: number, h: number, r = 4): string {
  const radius = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + radius}Q${x},${y} ${x + radius},${y}H${x + w - radius}Q${x + w},${y} ${x + w},${y + radius}V${y + h}Z`;
}

export function ActivityChart({ series, range }: { series: Point[]; range: DashboardRange }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  useEffect(() => {
    if (!wrap.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, entry.contentRect.width)));
    observer.observe(wrap.current);
    return () => observer.disconnect();
  }, []);

  const n = series.length;
  const totals = series.map((p) => p.people + p.motion);
  const { top, step } = niceScale(Math.max(...totals, 0));
  const plotWidth = width - LEFT - 4;
  const band = plotWidth / Math.max(n, 1);
  const barWidth = Math.min(24, Math.max(4, band * 0.62));
  const scale = (v: number) => (v / top) * PLOT_HEIGHT;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const every = range === "24h" ? (width < 520 ? 6 : 3) : range === "7d" ? 1 : width < 520 ? 10 : 5;
  const empty = totals.every((t) => t === 0);
  const point = active === null ? null : series[active];

  function onKey(event: KeyboardEvent) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      setActive((current) => Math.min(n - 1, Math.max(0, (current ?? (delta > 0 ? -1 : n)) + delta)));
    } else if (event.key === "Escape") {
      setActive(null);
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-haze">
        <span className="inline-flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: SERIES_COLOURS.people }} />People</span>
        <span className="inline-flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: SERIES_COLOURS.motion }} />Motion</span>
        <button onClick={() => setTable((t) => !t)} className="ml-auto text-sm text-haze underline-offset-2 hover:text-phosphor hover:underline">
          {table ? "Show as chart" : "Show as table"}
        </button>
      </div>

      {table ? (
        <div className="max-h-[260px] overflow-y-auto rounded-lg border border-bezel/60">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-console text-haze">
              <tr><th className="px-3 py-2 font-medium">{range === "24h" ? "Hour" : "Day"}</th><th className="px-3 py-2 text-right font-medium">People</th><th className="px-3 py-2 text-right font-medium">Motion</th></tr>
            </thead>
            <tbody className="tabular">
              {series.map((p, i) => (
                <tr key={p.start} className="border-t border-bezel/50">
                  <td className="px-3 py-1.5">{longLabel(p.start, range, i === n - 1)}</td>
                  <td className="px-3 py-1.5 text-right">{p.people}</td>
                  <td className="px-3 py-1.5 text-right">{p.motion}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={wrap} className="relative" onPointerLeave={() => setActive(null)}>
          <svg width={width} height={TOP + PLOT_HEIGHT + AXIS_BAND} tabIndex={0} onKeyDown={onKey} onBlur={() => setActive(null)}
               role="group" aria-label={`People and motion per ${range === "24h" ? "hour" : "day"}. Use the arrow keys to read each ${range === "24h" ? "hour" : "day"}.`}
               className="block rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sodium">
            {/* Recessive grid and y-axis ticks. */}
            {ticks.map((t) => {
              const y = TOP + PLOT_HEIGHT - scale(t);
              return (
                <g key={t}>
                  <line x1={LEFT} x2={width - 4} y1={y} y2={y} stroke="#24364a" strokeWidth={1} shapeRendering="crispEdges" />
                  <text x={LEFT - 8} y={y + 4} textAnchor="end" className="tabular fill-haze-dim text-[11px]">{t.toLocaleString("en-US")}</text>
                </g>
              );
            })}
            {series.map((p, i) => {
              const x = LEFT + i * band;
              const barX = x + (band - barWidth) / 2;
              const baseline = TOP + PLOT_HEIGHT;
              const peopleH = scale(p.people);
              const motionH = scale(p.motion);
              const hasMotion = p.motion > 0;
              const hasPeople = p.people > 0;
              const lit = active === null || active === i;
              return (
                <g key={p.start} onPointerEnter={() => setActive(i)} opacity={lit ? 1 : 0.55}>
                  {/* Hit area: the whole column band, bigger than the mark. */}
                  <rect x={x} y={TOP} width={band} height={PLOT_HEIGHT} fill={active === i ? "#1c2a39" : "transparent"} />
                  {hasPeople && (
                    <path d={hasMotion ? `M${barX},${baseline}V${baseline - peopleH}H${barX + barWidth}V${baseline}Z` : topRounded(barX, baseline - peopleH, barWidth, peopleH)}
                          fill={SERIES_COLOURS.people} />
                  )}
                  {hasMotion && (
                    <path d={topRounded(barX, baseline - peopleH - (hasPeople ? GAP : 0) - motionH, barWidth, Math.max(1, motionH))}
                          fill={SERIES_COLOURS.motion} />
                  )}
                  {i % every === 0 && (
                    <text x={x + band / 2} y={baseline + 18} textAnchor="middle" className="tabular fill-haze text-[11px]">{axisLabel(p.start, range)}</text>
                  )}
                </g>
              );
            })}
            <line x1={LEFT} x2={width - 4} y1={TOP + PLOT_HEIGHT} y2={TOP + PLOT_HEIGHT} stroke="#34465a" strokeWidth={1} shapeRendering="crispEdges" />
          </svg>

          {empty && (
            <p className="pointer-events-none absolute inset-x-0 top-[38%] text-center text-sm text-haze">Nothing was detected in this period.</p>
          )}

          {point && active !== null && (
            <div role="status" aria-live="polite"
                 className="pointer-events-none absolute top-0 z-10 min-w-40 rounded-lg border border-bezel bg-console-raised px-3 py-2.5 text-sm shadow-[0_8px_24px_rgb(0_0_0/0.35)]"
                 style={{
                   left: Math.min(Math.max(LEFT + active * band + band / 2 - 80, 0), width - 168),
                 }}>
              <p className="mb-1.5 text-xs text-haze">{longLabel(point.start, range, active === n - 1)}</p>
              {(["people", "motion"] as const).map((key) => (
                <p key={key} className="flex items-center gap-2">
                  <span className="h-0.5 w-3 rounded-full" style={{ background: SERIES_COLOURS[key] }} />
                  <span className="font-semibold text-phosphor">{point[key].toLocaleString("en-US")}</span>
                  <span className="text-haze">{key === "people" ? (point.people === 1 ? "person" : "people") : "motion"}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
