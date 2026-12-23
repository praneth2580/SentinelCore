"use client";

// Sharing this phone's location for "nearby", only while SentinelCore is open and on screen
// (browsers don't share it in the background anyway). The server keeps only whether the phone
// was near the site, never the position.
import { useEffect } from "react";
import { api } from "./api";

const SEND_EVERY_MS = 2 * 60_000;
// Fired by the Alerts page when the user turns sharing on or off.
export const LOCATION_SETTING_EVENT = "sentinelcore:share-location";

/** Whether this page can use the browser's location at all (it needs https or localhost). */
export function locationAvailable(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && "geolocation" in navigator;
}

export function currentPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 60_000 }));
}

export async function sendPosition(position: GeolocationPosition): Promise<boolean | null> {
  const { latitude: lat, longitude: lng, accuracy } = position.coords;
  const result = await api<{ near: boolean | null }>("/alerts/location", { method: "POST", body: { lat, lng, accuracy } });
  return result.near;
}

/** While `enabled`, sends the position every couple of minutes when the page is visible. */
export function useLocationSharing(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !locationAvailable()) return;
    let lastSent = 0;
    const watch = navigator.geolocation.watchPosition((position) => {
      if (document.visibilityState !== "visible" || Date.now() - lastSent < SEND_EVERY_MS) return;
      lastSent = Date.now();
      void sendPosition(position).catch(() => {});
    }, () => {}, { enableHighAccuracy: true, maximumAge: 60_000 });
    return () => navigator.geolocation.clearWatch(watch);
  }, [enabled]);
}
