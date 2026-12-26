#!/bin/sh
# Belépési pont: virtuális kijelző (Xvfb) indítása, majd a PrimeWire-kiegészítő
# futtatása. A Cloudflare-védett hosztok (Dood, Filemoon, Mixdrop) csak valódi
# (nem headless) Chrome-ot engednek át, ezért kell a kijelző.
set -eu

export DISPLAY="${DISPLAY:-:99}"
DISPLAY_NUM="${DISPLAY#:}"
DISPLAY_NUM="${DISPLAY_NUM%%.*}"

rm -f "/tmp/.X${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X${DISPLAY_NUM}" 2>/dev/null || true

Xvfb "${DISPLAY}" -screen 0 1280x800x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &

i=0
while [ ! -S "/tmp/.X11-unix/X${DISPLAY_NUM}" ] && [ "$i" -lt 100 ]; do
  i=$((i + 1))
  sleep 0.1
done
if [ ! -S "/tmp/.X11-unix/X${DISPLAY_NUM}" ]; then
  echo "Az Xvfb nem indult el:" >&2
  cat /tmp/xvfb.log >&2 || true
fi

exec node server.js
