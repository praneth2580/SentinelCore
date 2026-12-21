/** MediaMTX's WebRTC address as the browser sees it. Defaults to this page's host on port 8889. */
export function mediamtxWebrtcUrl(): string {
  const configured = process.env.NEXT_PUBLIC_MEDIAMTX_WEBRTC_URL;
  if (configured) return configured.replace(/\/$/, "");
  return `${window.location.protocol}//${window.location.hostname}:8889`;
}
