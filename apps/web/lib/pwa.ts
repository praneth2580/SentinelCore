"use client";

// Installing SentinelCore as an app, and knowing whether this device is online.

import { useSyncExternalStore } from "react";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/**
 * - installed: running as the installed app (or just installed)
 * - available: the browser can install it; call install()
 * - ios: Safari on iPhone/iPad, installed by hand from the Share menu
 * - manual: the browser's own menu has Install / Add to Home screen
 * - insecure: browsers install only from HTTPS (or this computer's localhost)
 * - unsupported: this browser can't install apps
 * - pending: not known yet (first render)
 */
export type InstallState = "installed" | "available" | "ios" | "manual" | "insecure" | "unsupported" | "pending";

export function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Phones and tablets, as opposed to computers with a mouse. */
export function isTouchDevice(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let justInstalled = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

// The browser offers installing once, early, so listen as soon as this module loads.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    // Show our own Install button instead of the browser's banner.
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    justInstalled = true;
    notify();
  });
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function installState(): InstallState {
  if (justInstalled || isStandalone()) return "installed";
  if (!window.isSecureContext) return "insecure";
  if (deferredPrompt) return "available";
  if (isIos()) return "ios";
  const ua = navigator.userAgent;
  // Firefox on computers has no way to install sites; on Android it has, in its menu.
  if (/Firefox\//.test(ua) && !/Android/.test(ua)) return "unsupported";
  return "manual";
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, installState, () => "pending");
}

/** Shows the browser's install dialog. True if the person accepted. */
export async function install(): Promise<boolean> {
  const prompt = deferredPrompt;
  if (!prompt) return false;
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  // The same prompt can't be shown twice.
  deferredPrompt = null;
  notify();
  return outcome === "accepted";
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
}

/** Registers the service worker that makes the portal installable and shows the offline page. */
export function registerServiceWorker(): void {
  // In development Next.js file names don't change with their content, so nothing may be kept.
  if (process.env.NODE_ENV !== "production") return;
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
    // Not fatal: the portal works without it, just not offline or as an installed app.
  });
}
