#!/bin/sh
# SentinelCore installer for Linux servers (including Raspberry Pi with a 64-bit system):
#
#   curl -fsSL https://github.com/__REPO__/releases/latest/download/install.sh | sh
#
# It downloads SentinelCore Setup for this computer, checks it against the release's checksums,
# and runs it in the terminal. Anything after "sh -s --" is passed to setup, for example:
#
#   curl -fsSL .../install.sh | SC_ADMIN_PASSWORD='...' sh -s -- install --yes --port 3000
set -eu

REPO="__REPO__"
BASE="https://github.com/$REPO/releases/latest/download"

if [ "$(uname -s)" != "Linux" ]; then
  echo "This script is for Linux. On Windows and macOS, download SentinelCore Setup from"
  echo "  https://github.com/$REPO/releases/latest"
  exit 1
fi
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "SentinelCore needs a 64-bit Intel/AMD or ARM computer; this one is $(uname -m)."; exit 1 ;;
esac
command -v curl >/dev/null || { echo "Install curl first."; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

curl -fsSL "$BASE/SHA256SUMS" -o "$TMP/SHA256SUMS"
NAME=$(sed -n "s/^[0-9a-f]\{64\}  \(sentinelcore-setup-.*-linux-$ARCH\)\$/\1/p" "$TMP/SHA256SUMS" | head -n 1)
if [ -z "$NAME" ]; then
  echo "The latest release has no setup program for this computer."
  exit 1
fi
echo "Downloading $NAME"
curl -fL --progress-bar "$BASE/$NAME" -o "$TMP/$NAME"
(cd "$TMP" && grep "  $NAME\$" SHA256SUMS | sha256sum -c - >/dev/null) || { echo "The download is damaged; try again."; exit 1; }
chmod +x "$TMP/$NAME"

# Piped into sh, standard input is this script; answer setup's questions from the terminal.
if [ -t 0 ] || [ ! -r /dev/tty ]; then
  "$TMP/$NAME" --cli "$@"
else
  "$TMP/$NAME" --cli "$@" < /dev/tty
fi
