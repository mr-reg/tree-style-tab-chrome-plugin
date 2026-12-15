# Browser E2E matrix (Docker, headless)

TL;DR

    python3 scripts/browsers.py                    # what runs where
    bash scripts/docker-e2e.sh --all               # the whole matrix, in background, doesn't disturb the host
    bash scripts/docker-e2e.sh helium-152 --smoke  # fast slice on a single milestone
    TT_COV=1 bash scripts/regress.sh               # coverage — local run only

## Files

- `e2e.config.yaml` — the matrix: names, milestones, tier (target/compat), on/off,
  warn_only; mode (docker|local); image repo. Edited only here.
- `e2e.lock.yaml` — tag pins (`152.0-YYYYMMDD`): a run stays reproducible and the image
  doesn't "slide away" when a new build ships. To update: `scripts/browsers.py --pin 152`.
- `scripts/browsers.py` — config client: `--pin`, `--resolve <ms>`, `--json`,
  status table (`present` = image already downloaded locally).
- `scripts/docker-e2e.sh` — one container per browser, pytest from the host against `TT_GRID`,
  logs in `.e2e-runs/<timestamp>/<browser>.log`, exit code = OR over browsers
  (warn_only does not fail the run).

## Why this way and not another

- **A browser in the matrix = a Chromium milestone, not a Helium.** Helium is a wrapper over
  Chromium (0.16.2.1 = Chromium 152); Docker pulls `selenium/standalone-chrome` of the same
  milestone: the same API tree (`chrome.sidePanel`, side panel, extensions — identical), but
  without Helium's signature features (tab/panel layout). Those features are the local run's
  territory on `/opt/helium` (`bash scripts/regress.sh`).
- **The extension is loaded with `Extensions.loadUnpacked` (CDP), not `--load-extension`:**
  Chrome 137+ removed `--load-extension` from stable builds (in selenium images this shows up
  as an empty argument). In `wdriver.py::_init_remote`, after the session is created, a CDP
  channel is opened through the grid's `se:cdp` and `dist/` is loaded; the id comes from the
  command response (into `Helium.ext_id`).
- **The repository is mounted at the same absolute path** (`-v $PWD:$PWD`): the id of an
  unpacked extension = sha256 of the absolute path; a different path — a different id, and
  tests against `chrome-extension://<id>` would break.
- **Test pages** are served by an http server inside the pytest session on the host
  (0.0.0.0); the container reaches it through the bridge network's gateway (`TT_HOST_IP`,
  and `h.base` in wdriver is built from the same value).
- **V8 coverage is off in Docker mode**: per-session `se:cdp` does not expose `/json/list`,
  on which `e2e_cov.CovSession` is built. Coverage — via a local run (`TT_COV=1`).
- **Headless and out of the way:** container Chrome runs `--headless=new`, ports are
  127.0.0.1-fake, the profile lives in the container; `--shm-size=2g` (otherwise Chrome
  dies on tabs).

## Adding a browser to the matrix

1. `python3 scripts/browsers.py --pin <milestone>` — pin the tag;
2. add an entry in `e2e.config.yaml` (`tier: compat`, `enabled: true`,
   `warn_only: true` for a trial);
3. `bash scripts/docker-e2e.sh <name>` — single run; green → keep it.

## Known limitations

- `chromium-159` (compat) has never been run — the first launch may hit DOM/behaviour drift;
  we keep it warn_only, then fix it or pin lower.
- Extension compatibility with `--load-extension` in selenium images of new milestones —
  re-check after every pin upgrade (that is exactly what `--pin` is for).
- The container has no Helium: "panel on the left", native tab groups are Helium-specific —
  a local run is mandatory before a release.
