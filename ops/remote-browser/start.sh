#!/usr/bin/env bash
set -euo pipefail
umask 077

children=()
stop_children() {
  if (( ${#children[@]} )); then
    kill "${children[@]}" 2>/dev/null || true
    wait "${children[@]}" 2>/dev/null || true
  fi
}
trap stop_children EXIT
trap 'exit 0' TERM INT

# Chromium runs as an unprivileged user inside the account's isolated container.
if [[ ${COLLECT_IN_BROWSER:-0} == 1 ]]; then
  node /opt/collector/profile.mjs &
else
  chromium --no-sandbox --no-first-run --no-default-browser-check --user-data-dir=/profile \
    --window-position=0,0 --window-size=1024,768 -- "${1:-about:blank}" &
fi
children+=("$!")
x11vnc -display "$DISPLAY" -auth "$XAUTHORITY" -listen 127.0.0.1 -rfbport 5900 \
  -forever -shared -nopw -quiet &
children+=("$!")
websockify --web /usr/share/novnc 0.0.0.0:6080 127.0.0.1:5900 &
children+=("$!")
wait -n
