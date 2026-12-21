import path from "node:path";
import type { NextConfig } from "next";

// The backend, as reached from the web server (not the browser). Fixed at build time.
const apiUrl = (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  output: "standalone",
  // Trace from the monorepo root so hoisted node_modules end up in the standalone build.
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  // No ESLint config yet; remove once linting is set up.
  eslint: { ignoreDuringBuilds: true },
  // Browsers call /api on this origin; the web server forwards it to the backend.
  // Same-origin keeps the session cookie first-party and makes LAN access work without CORS.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
};

export default nextConfig;
