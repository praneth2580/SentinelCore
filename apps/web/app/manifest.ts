import type { MetadataRoute } from "next";

// What phones and computers use when SentinelCore is installed as an app.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "SentinelCore",
    short_name: "SentinelCore",
    description: "Your cameras, recordings and alerts, from your own server",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#0f1923",
    theme_color: "#0f1923",
    categories: ["security", "utilities"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    // Long-press the app icon to jump straight to these.
    shortcuts: [
      { name: "Live", url: "/live", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Recordings", url: "/recordings", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Alerts", url: "/alerts", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
    // Opening the app again (or tapping an alert) reuses the open window instead of starting another.
    launch_handler: { client_mode: ["navigate-existing", "auto"] },
  };
}
