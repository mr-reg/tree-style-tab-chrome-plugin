#!/usr/bin/env bash
# docker-e2e.sh — TreeTab e2e matrix in Docker: headless, in the background, doesn't disturb the host.
#
#   bash scripts/docker-e2e.sh helium-152        # one browser (milestone from the config)
#   bash scripts/docker-e2e.sh --all             # all enabled from e2e.config.yaml
#   bash scripts/docker-e2e.sh helium-152 --smoke# only the smoke layer (fast)
#   bash scripts/docker-e2e.sh --pull            # pull missing images
#
# How it works:
#   * browser = selenium/standalone-chrome of the required MILESTONE in a container;
#   * pytest runs from the host (.venv-e2e) against TT_GRID=http://127.0.0.1:<port>;
#   * the repository is mounted AT THE SAME ABSOLUTE PATH (-v $PWD:$PWD), otherwise
#     the unpacked extension's Chrome id changes (it derives from the path);
#   * the extension loads via Extensions.loadUnpacked over se:cdp (Chrome 137+
#     removed --load-extension from stable, see wdriver.py::_init_remote);
#   * test pages are served by the pytest session's http server on the host, the
#     container reaches it through the gateway bridge network;
#   * V8 coverage is unavailable in docker mode (per-session se:cdp without
#     /json/list) — for coverage: TT_COV=1 bash scripts/regress.sh (locally).
#
# Matrix/pins: e2e.config.yaml + e2e.lock.yaml (scripts/browsers.py).
set -uo pipefail
cd "$(dirname "$0")/.."
PY=${PY:-.venv-e2e/bin/python}
RES_DIR=".e2e-runs/$(date +%Y%m%d_%H%M%S)"
mkdir -p "$RES_DIR"
[[ -x "$PY" ]] || { echo "no $PY (scripts/setup_e2e.sh)"; exit 2; }
command -v docker >/dev/null || { echo "no docker"; exit 2; }

MODE=""; ONLY=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --all) MODE=all; shift ;;
    --smoke) MODE=smoke; shift ;;
    --pull) MODE=pull; shift ;;
    --) shift; break ;;
    -*) echo "unknown flag $1"; exit 2 ;;
    *) ONLY="$1"; MODE=one; shift ;;
  esac
done
PYARGS=("$@")

gateway_ip() { docker network inspect bridge -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}'; }
free_p() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'; }

resolve_image() { $PY scripts/browsers.py --resolve "$1"; }

run_one() {  # $1=name $2=milestone $3=warn_only -> exit code of the run
  local name=$1 ms=$2 warn=${3:-false}
  # dist: must exist and not be older than src (otherwise we'd run a previous build)
  if [[ ! -f dist/manifest.json ]]; then
    echo "[$name] no dist/ — build it: bash scripts/build.sh" >&2; return 2
  fi
  if [[ -n "$(find src dist-src -newer dist/manifest.json -type f 2>/dev/null | head -1)" ]]; then
    echo "[$name] WARNING: dist/ older than src/ — rebuild (bash scripts/build.sh)" >&2
  fi
  local img; img=$(resolve_image "$ms")
  if [[ -z "$(docker images -q "$img")" ]]; then
    echo "== [$name] docker pull $img"
    docker pull -q "$img" || { echo "[$name] PULL FAILED"; return 3; }
  fi
  local port; port=$(free_p)
  local gw; gw=$(gateway_ip)
  local cname="tt-e2e-${name}-$$"
  echo "== [$name] $img  grid=127.0.0.1:$port  host-gw=$gw"
  docker run -d --name "$cname" --shm-size=2g \
    -v "$PWD:$PWD" -p "127.0.0.1:${port}:4444" "$img" >/dev/null || { echo "[$name] run failed"; return 3; }
  # wait for the grid to be ready (/status: nodes>0)
  local ok=0
  for _ in $(seq 1 40); do
    if curl -s --max-time 3 "http://127.0.0.1:${port}/status" | grep -q '"nodes"'; then ok=1; break; fi
    sleep 1
  done
  local rc=3 log="$RES_DIR/${name}.log"
  if [[ $ok == 1 ]]; then
    local marker=""
    [[ "$MODE" == smoke ]] && marker=(-m smoke)
    TT_GRID="http://127.0.0.1:${port}" TT_HOST_IP="$gw" TT_EXT_PATH="$PWD/dist" \
      "$PY" -m pytest test/e2e "${marker[@]:-}" -q -p no:cacheprovider --tb=line \
      "${PYARGS[@]}" 2>&1 | tee "$log" | tail -n 3
    rc=${PIPESTATUS[0]}
  else
    echo "[$name] grid did not come up" | tee "$log"
  fi
  docker rm -f "$cname" >/dev/null 2>&1
  echo "[$name] rc=$rc"
  if [[ $warn == true && $rc != 0 ]]; then   # compat-warn doesn't fail the matrix,
    WARN_FAILS="$WARN_FAILS $name"           # but the banner must SAY so
    return 0
  fi
  return $rc
}
WARN_FAILS=""

BROWSERS=$($PY scripts/browsers.py --run-list)
sel_rc=0; nrun=0
while IFS=$'\t' read -r name ms enabled warn; do
  [[ -z "$name" || "$name" == \#* ]] && continue
  if [[ "$MODE" == all && "$enabled" != true ]]; then continue; fi
  if [[ "$MODE" == one && "$ONLY" != "$name" ]]; then continue; fi
  if [[ "$MODE" == pull ]]; then
    img=$(resolve_image "$ms"); [[ -n "$(docker images -q "$img")" ]] || docker pull -q "$img"
    echo "pulled $img"; continue
  fi
  nrun=$((nrun+1))
  if ! run_one "$name" "$ms" "$warn"; then
    if [[ $warn == true ]]; then warn_fail="$warn_fail $name"; else sel_rc=1; fi
  fi
done <<< "$BROWSERS"
if [[ "$MODE" == pull ]]; then echo "images ready"; exit 0; fi
if [[ $nrun == 0 ]]; then echo "nothing selected (browser name or --all)"; exit 2; fi
echo; echo "logs: $RES_DIR"; [[ $sel_rc == 0 ]] && echo "MATRIX GREEN${WARN_FAILS:+ (warn_only failures:$WARN_FAILS)}" || echo "MATRIX RED"
exit $sel_rc
