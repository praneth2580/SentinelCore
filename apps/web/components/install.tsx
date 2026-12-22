"use client";

import { useEffect, useState } from "react";
import { install, isTouchDevice, registerServiceWorker, useInstallState, useOnline, type InstallState } from "@/lib/pwa";
import { CloseIcon, InstallIcon, OfflineIcon, ShareIcon } from "./icons";
import { Button, Card } from "./ui";

const BANNER_KEY = "sentinelcore.install-banner";

/** Registers the service worker once the page has loaded. Renders nothing. */
export function ServiceWorker() {
  useEffect(() => registerServiceWorker(), []);
  return null;
}

function useTouch(): boolean {
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(isTouchDevice()), []);
  return touch;
}

/** Safari on iPhone and iPad has no Install button; this is the way in. */
function IosSteps() {
  return (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-haze marker:text-haze-dim">
      <li>
        Tap <span className="inline-flex translate-y-[3px] text-phosphor" aria-label="the Share button"><ShareIcon size={17} /></span>{" "}
        <span className="text-phosphor">Share</span> in Safari&apos;s toolbar.
      </li>
      <li>Scroll down and tap <span className="text-phosphor">Add to Home Screen</span>.</li>
      <li>Open SentinelCore from your Home Screen.</li>
    </ol>
  );
}

function useInstall() {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      await install();
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

/** A one-time suggestion on the Overview; once dismissed it stays away on this device. */
export function InstallBanner() {
  const state = useInstallState();
  const touch = useTouch();
  const { busy, run } = useInstall();
  const [dismissed, setDismissed] = useState(true);
  const [showSteps, setShowSteps] = useState(false);
  useEffect(() => setDismissed(localStorage.getItem(BANNER_KEY) === "dismissed"), []);

  if (dismissed || (state !== "available" && state !== "ios")) return null;

  function dismiss() {
    localStorage.setItem(BANNER_KEY, "dismissed");
    setDismissed(true);
  }

  const title = touch ? "Add SentinelCore to your home screen" : "Install SentinelCore as an app";
  const body = touch
    ? state === "ios"
      ? "It opens full screen, like any other app, and it's how phone notifications reach an iPhone."
      : "It opens full screen, like any other app."
    : "It opens in its own window and stays in your dock or taskbar.";

  return (
    <section aria-label="Install the app" className="mb-5 flex gap-4 rounded-xl border border-bezel/70 bg-console p-4 sm:items-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/icon-192.png" alt="" width={44} height={44} className="h-11 w-11 shrink-0 rounded-[10px]" />
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <h2 className="font-medium text-phosphor">{title}</h2>
          <p className="mt-0.5 text-sm text-haze">{body}</p>
          {showSteps && <div className="mt-3"><IosSteps /></div>}
        </div>
        <div className="flex items-center gap-2">
          {state === "available" ? (
            <Button variant="primary" onClick={() => void run()} disabled={busy}><InstallIcon size={17} />Install</Button>
          ) : (
            !showSteps && <Button variant="primary" onClick={() => setShowSteps(true)}>Show me how</Button>
          )}
          <Button variant="ghost" onClick={dismiss}>{showSteps ? "Got it" : "Not now"}</Button>
        </div>
      </div>
      <button onClick={dismiss} aria-label="Dismiss" className="-mt-1 -mr-1 hidden self-start rounded-md p-1.5 text-haze-dim hover:text-phosphor sm:block">
        <CloseIcon size={16} />
      </button>
    </section>
  );
}

const STATE_TEXT: Record<Exclude<InstallState, "pending">, string> = {
  installed: "You're using SentinelCore as an installed app on this device.",
  available: "Install SentinelCore on this device. It opens in its own window, without the browser around it, and you can start it from your home screen, dock or taskbar.",
  ios: "On iPhone and iPad, SentinelCore is added from Safari. Installed, it opens full screen and can show phone notifications.",
  manual: "Open your browser's menu and choose Install app or Add to Home screen.",
  insecure: "Browsers install apps only from a secure address. Open SentinelCore through its HTTPS address, such as its Tailscale address, and install it from there.",
  unsupported: "This browser can't install apps. Chrome, Edge or Safari can, or keep using it here in the browser.",
};

/** The always-available way to install, on the Account page. */
export function InstallCard() {
  const state = useInstallState();
  const { busy, run } = useInstall();
  if (state === "pending") return null;
  return (
    <Card title="App">
      <p className="max-w-prose text-sm text-haze">{STATE_TEXT[state]}</p>
      {state === "available" && (
        <Button variant="primary" className="mt-4" onClick={() => void run()} disabled={busy}><InstallIcon size={17} />Install app</Button>
      )}
      {state === "ios" && <div className="mt-4"><IosSteps /></div>}
      {state === "insecure" && (
        <p className="mt-3 text-sm text-haze-dim">You&apos;re on {typeof window === "undefined" ? "" : window.location.origin}.</p>
      )}
    </Card>
  );
}

/** A slim bar across the top of every page while this device has no connection. */
export function OfflineBar() {
  const online = useOnline();
  if (online) return null;
  return (
    <div role="status" className="mb-5 flex items-center gap-3 rounded-lg border border-bezel bg-console-raised px-4 py-2.5 text-sm text-haze">
      <span className="text-sodium"><OfflineIcon size={18} /></span>
      <span>This device is offline. Live video, events and alerts come back when it reconnects.</span>
    </div>
  );
}
