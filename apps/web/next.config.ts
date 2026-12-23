import path from "node:path";
import type { NextConfig } from "next";

// The backend, as reached from the web server (not the browser). Fixed at build time.
const apiUrl = (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/$/, "");
// MediaMTX's WebRTC server (live player + WHEP), as reached from the web server. Fixed at build time.
const mediamtxUrl = (process.env.MEDIAMTX_INTERNAL_URL ?? "http://localhost:8889").replace(/\/$/, "");

const nextConfig: NextConfig = {
  output: "standalone",
  // Trace from the monorepo root so hoisted node_modules end up in the standalone build.
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  // No ESLint config yet; remove once linting is set up.
  eslint: { ignoreDuringBuilds: true },
  // MediaMTX's player lives at /media/<camera>/ and loads "whep" relative to that, so the
  // trailing slash must survive instead of being redirected away.
  skipTrailingSlashRedirect: true,
  // Browsers call /api and /media on this origin; the web server forwards them. One origin means
  // the session cookie stays first-party, there's no CORS, and remote access (e.g. tailscale serve
  // over HTTPS) needs only this one port.
  // The service worker must always be fetched fresh, or a fix to it could take a day to arrive.
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${apiUrl}/api/:path*` },
      { source: "/media/:path*/", destination: `${mediamtxUrl}/:path*/` },
      { source: "/media/:path*", destination: `${mediamtxUrl}/:path*` },
      // After the player starts a session, MediaMTX gives its address as /<camera>/whep/<session>,
      // from its own root rather than under /media; the player's follow-up requests go there.
      { source: "/:camera/whep/:session", destination: `${mediamtxUrl}/:camera/whep/:session` },
    ];
  },
};

export default nextConfig;
