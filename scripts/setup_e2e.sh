#!/usr/bin/env bash
# setup_e2e.sh — one-time setup of the permanent WebDriver regression stack.
# Needs scripts/regress.sh (the "e2e WebDriver" step); requires /opt/helium (chromedriver 152).
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -x .venv-e2e/bin/python ]]; then
  python3 -m venv .venv-e2e
fi
.venv-e2e/bin/pip install -q "selenium==4.38.0" pytest
echo "OK: .venv-e2e ready ($( .venv-e2e/bin/python -c 'import selenium;print(selenium.__version__)' ) / $( .venv-e2e/bin/python -m pytest --version | head -1 ))"
echo "Run: .venv-e2e/bin/python -m pytest test/e2e/test_panel_webdriver.py -q"
