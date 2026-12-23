#!/bin/sh
# Starts the AI engine as the unprivileged "sentinel" user. If the computer has graphics that
# Docker passes in (/dev/dri), the user joins the group that owns them, which differs from one
# system to the next, so the engine can decode video and detect people on them.
set -e
groups=""
for device in /dev/dri/renderD*; do
  [ -e "$device" ] || continue
  gid=$(stat -c %g "$device")
  case ",$groups," in *",$gid,"*) ;; *) groups="${groups:+$groups,}$gid" ;; esac
done
if [ "$(id -u)" = 0 ]; then
  if [ -n "$groups" ]; then set -- "--groups=$groups"; else set -- --clear-groups; fi
  exec setpriv --reuid=sentinel --regid=sentinel "$@" --inh-caps=-all --bounding-set=-all python -m sentinel_ai
fi
exec python -m sentinel_ai
