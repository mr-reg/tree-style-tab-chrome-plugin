# AGENTS.md — working rules for TreeTab

Engineering rules for anyone (human or agent) developing this repo. They are
hard gates, not suggestions: a change that breaks one is not done.

## 1. Every feature is registered in the project docs

- Requirements live in `docs/02-requirements.md` (ids `FR-xxx`, classes M/S/C/D).
- The feature registry is `docs/FEATURES.md` — a new feature without an FR id
  does not exist. Scope cuts and rejections go to `docs/V1-SCOPE.md` with the
  reason.
- `scripts/fr_matrix.py` (part of `scripts/regress.sh`) fails the build when an
  M/S requirement has no code trace or no regression anchor (`FR-xxx` tag in
  `test/**`, or a live e2e phase in `fr_matrix.py:E2E_LINK`). Tag every new
  test with the FR it guards.
- Deviations, dead ends and rejected review findings are documented too
  (`docs/UX-REVIEW.md`, `docs/YANDEX-BROWSER.md`) — «we tried and it is
  external» is a result worth keeping.

## 2. Every UI feature gets a Selenium test

- Live-browser e2e lives in `test/e2e/` (pytest + WebDriver), runs only
  through the Docker matrix: `bash scripts/docker-e2e.sh --all`
  (browsers/versions: `e2e.config.yaml`, pinned digests: `e2e.lock.yaml`).
- A UI feature without a passing e2e test on both matrix browsers is not
  done. Unit/jsdom tests supplement but never replace the Selenium check.
- e2e tests must be order-independent: read current state from
  `chrome.storage` and act on the opposite value; wait for the page's own JS
  to boot (a fingerprint of its code, not `sleep`/static `<title>`); see the
  helpers in `test/e2e/test_panel_webdriver.py` and `test/e2e/wdriver.py`
  carry the baked-in lessons (retrying `window.open`, `wait_options_ready`).
- Local non-Docker runs are diagnostic only: their flakiness is not a signal.
  The Docker matrix is the single source of truth.

## 3. After developing a feature — usability review with user roles

- Each feature wave gets a fresh persona review before it ships. Standing
  cast: Marina (office manager, mid-30s, Windows+Chrome, tab hoarder),
  Denis (power user, keyboard-first, reads DOM on doubt), Olga (accountant,
  cautious, fears losing anything, needs plain words).
- Every finding is validated against the code first — personas are allowed to
  be wrong. Accepted findings become fixes; rejected ones are recorded with
  the reason.
- Results land in `docs/UX-REVIEW.md` as «finding → change → test» per wave;
  each accepted wording/behavior change gets a guarding test (unit or e2e).
- UI is English-only and plain-language: jargon («subtree») only with an
  explanatory tooltip; destructive actions get human semantics
  («Close tabs opened from this one», not «Close subtree»).

## 4. Test before you announce

- Never report «works» from reasoning alone: run the suites, run the matrix,
  paste real numbers. Never ask the user to try something the agent has not
  verified itself end-to-end in a real browser (CDP text/accessibility
  checks, not screenshots).
- Full gate: `bash scripts/regress.sh` (build → unit+jsdom with coverage
  threshold ≥80% → FR-matrix → e2e). `scripts/coverage.mjs` gates `src/`;
  V8 coverage of the live extension is measured with `scripts/v8_cov.py`.
- Rebuild `dist/` (`bash scripts/build.sh`) before any browser run; e2e loads
  `dist/`, not `src/`. The extension id is a hash of the absolute path — do
  not hardcode it, read it from CDP.

## 5. Language

- The project is English-only: code comments, docs, tests, UI strings
  (`src/strings/en.js`). No Cyrillic in tracked files.
- UI strings go through `src/strings/en.js` only — every key must have an
  owner in code; dead keys fail `test/unit/strings-clean.test.js`.

## 6. Style of work

- The agent NEVER commits: all work stays as uncommitted local changes;
  the user reviews and commits himself. (Building, running tests, and
  editing files are fine; `git commit`/`push` are not.)
- Root causes, not patches: a flaky test gets its race found (see the
  options-page readiness fingerprint), not a longer timeout or a retry mask.
- A feature flag is only for real product variants; making a behavior
  configurable without a user decision is feature bloat — ship the sensible
  default.
- Do not rename/rewrite green code while translating or refactoring other
  files; keep commits scoped (feature, tests, docs separately when possible).
