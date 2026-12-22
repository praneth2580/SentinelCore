/**
 * Where the browser opens MediaMTX's live player. Defaults to /media on this origin, which the
 * web server forwards to MediaMTX, so it works the same over LAN, Tailscale and HTTPS.
 */
export function mediamtxWebrtcUrl(): string {
  const configured = process.env.NEXT_PUBLIC_MEDIAMTX_WEBRTC_URL;
  if (configured) return configured.replace(/\/$/, "");
  return `${window.location.origin}/media`;
}
