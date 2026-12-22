#!/usr/bin/env bash
# Makes SentinelCore reachable from your other devices over Tailscale, from anywhere,
# without a static IP or opening router ports.
#
#   1. Tells MediaMTX which addresses of this machine viewers can reach (LAN, Tailscale, ...),
#      so live video can flow to remote browsers.
#   2. Serves the portal over HTTPS at https://<this-machine>.<your-tailnet>.ts.net
#      (only devices signed in to your tailnet can open it).
#
# Run it from the repository root after `docker compose up -d`. Safe to run again,
# e.g. after this machine's LAN address changes.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=.env
[[ -f $ENV_FILE ]] || { echo "No .env here. Copy .env.example to .env first." >&2; exit 1; }
WEB_PORT=$(grep -E '^WEB_PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
WEB_PORT=${WEB_PORT:-3000}

if ! command -v tailscale >/dev/null; then
  cat >&2 <<'EOF'
Tailscale isn't installed. Install it and sign in, then run this script again:

  curl -fsSL https://tailscale.com/install.sh | sh
  sudo tailscale up
  sudo tailscale set --operator=$USER     # lets this script configure it without sudo

Then install the Tailscale app on your phone and laptop and sign in with the same account.
EOF
  exit 1
fi

TS_IP=$(tailscale ip -4 2>/dev/null | head -1 || true)
if [[ -z $TS_IP ]]; then
  echo "Tailscale is installed but not connected. Run: sudo tailscale up" >&2
  exit 1
fi
TS_NAME=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')

# Every IPv4 address of this machine except loopback and Docker's own networks.
HOSTS=$(ip -4 -o addr show | awk '$2 != "lo" && $2 !~ /^(docker|br-|veth)/ {split($4, a, "/"); print a[1]}' | sort -u | paste -sd, -)
echo "Live video will be offered on: $HOSTS"

# Write MEDIA_HOSTS into .env (replacing any earlier value).
tmp=$(mktemp)
grep -v '^MEDIA_HOSTS=' "$ENV_FILE" > "$tmp" || true
printf 'MEDIA_HOSTS=%s\n' "$HOSTS" >> "$tmp"
cat "$tmp" > "$ENV_FILE"
rm -f "$tmp"

# Recreate MediaMTX so it picks up the addresses.
if docker info >/dev/null 2>&1; then
  docker compose up -d mediamtx
else
  sg docker -c "docker compose up -d mediamtx"
fi

# HTTPS for the portal on the tailnet. Proxies everything, including /api and /media, to the web app.
if ! tailscale serve --bg "http://127.0.0.1:${WEB_PORT}"; then
  cat >&2 <<EOF

Couldn't set up HTTPS. Usually one of:
  - Allow this user to configure Tailscale:  sudo tailscale set --operator=\$USER
  - Turn on MagicDNS and HTTPS certificates: https://login.tailscale.com/admin/dns
Then run this script again. Until then, use http://${TS_IP}:${WEB_PORT}
EOF
  exit 1
fi

cat <<EOF

SentinelCore is reachable from your Tailscale devices:
  https://${TS_NAME}/          (HTTPS; install it as an app from here)
  http://${TS_IP}:${WEB_PORT}/  (fallback)

Add a device: install Tailscale on it and sign in with the same account,
or share this machine from https://login.tailscale.com/admin/machines
EOF
