#!/bin/sh
# Run the probe in an isolated profile: the working Helium stays untouched.
# 1) first:    python3 probe/sink.py   (in another terminal)
# 2) then:     sh scripts/run_probe.sh
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
HELIUM=${HELIUM_BIN:-$(command -v helium || echo /opt/helium/helium)}
PROFILE=${PROBE_PROFILE:-/tmp/treetab-probe-profile}
PORT=${CDP_PORT:-9333}
[ -f "$HELIUM" ] || { echo "helium not found ($HELIUM); set HELIUM_BIN"; exit 1; }
curl -s -m 1 -o /dev/null "http://127.0.0.1:8791/" || echo "!! receiver not running: python3 probe/sink.py"
rm -rf "$PROFILE"; mkdir -p "$PROFILE"
echo "profile: $PROFILE ; probe: $ROOT/probe"
echo "in the Helium window: extensions icon → TreeTab probe → open panel (see probe/README.md)"
exec "$HELIUM" \
  --user-data-dir="$PROFILE" \
  --enable-extensions \
  --load-extension="$ROOT/probe" \
  --remote-debugging-port="$PORT" \
  --window-size=1200,820 \
  --no-first-run \
  about:blank
