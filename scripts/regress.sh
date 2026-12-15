#!/usr/bin/env bash
# regress.sh — full TreeTab regression gate. Non-zero exit = regression.
#   1) dist build (ESM graph, catches syntax),
#   2) units + jsdom integration (panel/options/SW/group-tab) with a coverage threshold,
#   3) FR matrix: every M/S requirement has code AND a regression binding,
#   4) e2e on real Helium (headless chromedriver; requires /opt/helium),
#   5) e2e of synthetic DnD + group-tab.
# Coverage: node scripts/coverage.mjs [--min NN]. Default threshold 80%.
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0
say() { printf '\n== %s ==\n' "$*"; }

say "build"
bash scripts/build.sh || fail=1

say "tests + coverage (min ${TT_MIN_COV:-80}%)"
node scripts/coverage.mjs --min "${TT_MIN_COV:-80}" || fail=1

say "FR matrix (M/S => code+test)"
python3 scripts/fr_matrix.py || fail=1

if [[ -x /opt/helium/chromedriver && -x /opt/helium/helium && "${1:-}" != "--quick" ]]; then
  say "e2e (Helium, live)"
  timeout 900 python3 scripts/e2e.py || fail=1
  say "e2e DnD + group-tab (Helium, live)"
  timeout 600 python3 scripts/e2e_dnd.py || fail=1
  say "e2e WebDriver: every control (pytest)"
  if [[ -x .venv-e2e/bin/python ]]; then
    # run mode: TT_REMOTE=1 — background Docker browser of the required milestone
    # (matrix: e2e.config.yaml; do NOT build dist from a foreign shell — mtimes
    # confuse the jsdom cache; here dist is already built by the build step). Otherwise — local Helium.
    if [[ -n "${TT_REMOTE:-}" ]]; then
      say "e2e WebDriver in Docker (headless, matrix mode)"
      bash scripts/docker-e2e.sh helium-152 || fail=1
    else
    # TT_COV=1 — the same run writes V8 coverage (fixture h reads TT_COV_DIR)
      if [[ -n "${TT_COV:-}" ]]; then
        rm -rf /tmp/treetab-cov
        export TT_COV_DIR=/tmp/treetab-cov
      fi
      timeout 1500 .venv-e2e/bin/python -m pytest test/e2e/ -q -p no:cacheprovider || fail=1
      if [[ -n "${TT_COV:-}" ]]; then
        say "e2e V8 coverage"
        python3 scripts/v8_cov.py /tmp/treetab-cov --min-lines "${TT_COV_MIN:-60}" || fail=1
      fi
    fi
  else
    echo "WARNING: .venv-e2e not found — WebDriver control tests skipped" && fail=1
  fi
else
  say "e2e skipped (no /opt/helium or --quick)"
fi

if (( fail )); then echo; echo "REGRESSION: some checks are failing"; exit 1; fi
echo; echo "ALL GREEN"
