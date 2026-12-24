"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, ErrorText, Field, Input, Select, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import type { DescriberSettings } from "@/lib/types";

// The Administrator's settings for the AI model that describes clothes: a local one first, and an
// external service (with an API key) only for when the local one can't answer.

const LOCAL_MODELS = [
  { id: "qwen3-vl:2b-instruct", label: "Qwen3-VL 2B (quicker)" },
  { id: "qwen3-vl:4b-instruct", label: "Qwen3-VL 4B (more accurate)" },
];

const PROVIDERS = [
  { id: "openai", label: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "openrouter", label: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "" },
  { id: "other", label: "Another service (OpenAI-compatible)", url: "", model: "" },
];

const LOCAL_STATES: Record<string, { tone: "signal" | "sodium" | "tally" | "neutral"; text: string }> = {
  ready: { tone: "signal", text: "Ready" },
  model_missing: { tone: "sodium", text: "Model not downloaded" },
  unreachable: { tone: "tally", text: "Can't be reached" },
  too_slow: { tone: "sodium", text: "Too slow on this computer" },
  off: { tone: "neutral", text: "Off" },
};

/** Ollama's download steps in plain words ("pulling 3f2a…" is a part of the model downloading). */
function pullStep(status: string): string {
  if (status === "pulling manifest" || status === "starting") return "starting";
  if (status.startsWith("pulling")) return "downloading";
  if (status.startsWith("verifying")) return "checking the download";
  if (status === "writing manifest") return "finishing";
  return status;
}

function bytes(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
}

export function DescriberCard() {
  const [s, setS] = useState<DescriberSettings | null>(null);
  const [draft, setDraft] = useState<Partial<DescriberSettings> & { external_key?: string }>({});
  const [error, setError] = useState("");
  const [check, setCheck] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setS(await api<DescriberSettings>("/describer"));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // While the model downloads, or the engine is getting ready, look again every few seconds.
  const downloading = s?.pull && !s.pull.done;
  useEffect(() => {
    const timer = setInterval(() => void load(), downloading ? 2000 : 15000);
    return () => clearInterval(timer);
  }, [load, downloading]);

  if (!s) return null;
  const value = <K extends keyof DescriberSettings>(k: K) => (draft[k] ?? s[k]) as DescriberSettings[K];
  const dirty = Object.keys(draft).length > 0;

  async function save(changes: Record<string, unknown>) {
    setError("");
    try {
      setS(await api<DescriberSettings>("/describer", { method: "PUT", body: changes }));
      setDraft({});
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function runCheck(which: "local" | "external") {
    setCheck((c) => ({ ...c, [which]: "Checking…" }));
    try {
      const r = await api<{ ok: boolean; error?: string; model_found?: boolean }>("/describer/check", { method: "POST", body: { which } });
      const model = which === "local" ? s!.local_model : s!.external_model;
      setCheck((c) => ({ ...c, [which]: !r.ok ? r.error ?? "It didn't answer."
        : r.model_found ? `Working, and ${model} is there.` : `Working, but it doesn't have ${model || "the model"}.` }));
    } catch (err) {
      setCheck((c) => ({ ...c, [which]: (err as Error).message }));
    }
  }
  async function download() {
    setError("");
    try {
      setS(await api<DescriberSettings>("/describer/pull", { method: "POST", body: {} }));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const engine = s.engine;
  const state = LOCAL_STATES[s.local_enabled ? engine?.local ?? "unreachable" : "off"] ?? LOCAL_STATES.unreachable;
  const provider = PROVIDERS.find((p) => p.url && p.url === value("external_url"))?.id ?? "other";
  const pull = s.pull;

  return (
    <Card title="AI descriptions" className="mt-6 max-w-2xl">
      <div className="flex flex-col gap-5 text-sm">
        <p className="text-haze">
          An AI model looks at the clearest picture of each person once and names their clothes (T-shirt, jeans, cap,
          helmet, shoes) and what they carry. It only answers from fixed lists, so nothing about who someone is can be
          stored.
        </p>

        {/* ---- local ---- */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <div className="flex-1">
              <p className="font-medium">Local AI model</p>
              <p className="text-haze">Runs on this computer; pictures never leave it.</p>
            </div>
            <Badge tone={state.tone}>{state.text}</Badge>
            <Toggle label={s.local_enabled ? "On" : "Off"} hideLabel checked={s.local_enabled} onChange={(on) => void save({ local_enabled: on })} />
          </div>
          {s.local_enabled && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Model" hint="2B: about 2 GB, suits most computers. 4B: about 3.5 GB, needs 8 GB of memory.">
                  <Select value={value("local_model")} onChange={(e) => setDraft((d) => ({ ...d, local_model: e.target.value }))}>
                    {[...LOCAL_MODELS, ...(LOCAL_MODELS.some((m) => m.id === value("local_model")) ? [] : [{ id: value("local_model"), label: value("local_model") }])]
                      .map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </Select>
                </Field>
                <Field label="Address" hint="SentinelCore's own local AI service, or an Ollama on your network.">
                  <Input value={value("local_url")} onChange={(e) => setDraft((d) => ({ ...d, local_url: e.target.value }))} spellCheck={false} />
                </Field>
              </div>
              {engine?.local === "ready" && engine.seconds !== null && (
                <p className="text-haze">About {Math.round(engine.seconds)} s per person on this computer. {engine.local_done} described since the AI engine started.</p>
              )}
              {engine?.local === "unreachable" && (
                <p className="text-haze">
                  The local AI service isn&apos;t running at that address. On the server, start it with
                  <code className="mx-1 rounded bg-night px-1.5 py-0.5 text-xs">docker compose --profile local-ai up -d ollama</code>
                  or enter the address of an Ollama elsewhere on your network.
                </p>
              )}
              {engine?.local === "too_slow" && (
                <p className="text-haze">Each answer takes over a minute here. Try the 2B model, or use an external service for when the local one can&apos;t keep up.</p>
              )}
              {pull && !pull.done ? (
                <div className="flex flex-col gap-1.5">
                  <p className="text-haze">Downloading {pull.model}: {pullStep(pull.status)}{pull.total ? ` (${bytes(pull.completed)} of ${bytes(pull.total)})` : ""}</p>
                  <div className="h-1.5 overflow-hidden rounded-full bg-night">
                    <div className="h-full rounded-full bg-sodium transition-[width]" style={{ width: `${pull.total ? (100 * pull.completed) / pull.total : 3}%` }} />
                  </div>
                </div>
              ) : pull?.error ? (
                <p className="text-tally">The download didn&apos;t finish: {pull.error}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {engine?.local === "model_missing" && !downloading && (
                  <Button size="sm" variant="primary" onClick={() => void download()}>Download the model</Button>
                )}
                <Button size="sm" onClick={() => void runCheck("local")}>Check</Button>
                {check.local && <span className="text-haze">{check.local}</span>}
              </div>
            </>
          )}
        </section>

        {/* ---- external ---- */}
        <section className="flex flex-col gap-3 border-t border-bezel/60 pt-4">
          <div className="flex items-center gap-3">
            <div className="flex-1">
              <p className="font-medium">External AI service</p>
              <p className="text-haze">Only when the local model is off, too slow or couldn&apos;t answer. Off unless you turn it on.</p>
            </div>
            <Toggle label={s.external_enabled ? "On" : "Off"} hideLabel checked={s.external_enabled}
                    disabled={!s.has_key && !draft.external_key && !s.external_enabled}
                    onChange={(on) => void save({ external_enabled: on })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Service">
              <Select value={provider} onChange={(e) => {
                const p = PROVIDERS.find((x) => x.id === e.target.value)!;
                setDraft((d) => ({ ...d, external_url: p.url || d.external_url || "", ...(p.model ? { external_model: p.model } : {}) }));
              }}>
                {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </Select>
            </Field>
            <Field label="Model" hint="One that can see pictures.">
              <Input value={value("external_model")} placeholder="e.g. gpt-4o-mini" spellCheck={false}
                     onChange={(e) => setDraft((d) => ({ ...d, external_model: e.target.value }))} />
            </Field>
            {provider === "other" && (
              <Field label="Address" className="sm:col-span-2">
                <Input value={value("external_url")} placeholder="https://…/v1" spellCheck={false}
                       onChange={(e) => setDraft((d) => ({ ...d, external_url: e.target.value }))} />
              </Field>
            )}
            <Field label="API key" hint={s.has_key ? `A key ending in ${s.key_hint} is saved. Enter a new one to replace it.` : "Saved encrypted; it is never shown again."}>
              <Input type="password" autoComplete="off" value={draft.external_key ?? ""} placeholder={s.has_key ? `•••• ${s.key_hint}` : "sk-…"}
                     onChange={(e) => setDraft((d) => ({ ...d, external_key: e.target.value.trim() }))} />
            </Field>
            <Field label="Most uses a day" hint={`Used ${s.used_today} times today.`}>
              <Input inputMode="numeric" value={String(value("external_daily_limit"))} className="tabular"
                     onChange={(e) => setDraft((d) => ({ ...d, external_daily_limit: Number(e.target.value.replace(/\D/g, "").slice(0, 4)) || 0 }))} />
            </Field>
          </div>
          <p className="text-haze">
            Only a small picture of the person is sent (a few hundred pixels), with their face blurred first, once per
            person at most, and people in alerts first.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {s.has_key && (
              <>
                <Button size="sm" onClick={() => void runCheck("external")}>Check</Button>
                <Button size="sm" variant="ghost" onClick={() => void save({ external_key: null, external_enabled: false })}>Remove the key</Button>
              </>
            )}
            {check.external && <span className="text-haze">{check.external}</span>}
          </div>
        </section>

        {dirty && (
          <div className="flex gap-2 border-t border-bezel/60 pt-4">
            <Button variant="primary" onClick={() => void save(draft)}>Save</Button>
            <Button variant="ghost" onClick={() => setDraft({})}>Cancel</Button>
          </div>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
    </Card>
  );
}
