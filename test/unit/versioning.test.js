// FR-705: Versioning contract — one source of truth for the version, a
// changelog that ships inside the package, and a git tag synced at release.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "dist-src/manifest.json"), "utf8"));

test("FR-705: manifest version is semver X.Y.Z", () => {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "manifest.version: " + manifest.version);
});

test("FR-705: CHANGELOG.md exists and carries an entry for the current version", () => {
  const cl = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  assert.ok(cl.startsWith("# Changelog"), "changelog heading");
  assert.ok(cl.includes(`## [${manifest.version}]`),
    `changelog has no section for v${manifest.version} (the shipped version)`);
  const heads = [...cl.matchAll(/^## \[(\d+\.\d+\.\d+)\] — (\d{4}-\d{2}-\d{2})$/gm)].map((m) => m[1]);
  assert.equal(new Set(heads).size, heads.length, "each version appears in the changelog once");
  assert.equal(heads[0], manifest.version, "the newest changelog section must be the shipped version");
});

test("FR-705: build.sh ships CHANGELOG.md into dist (the options page fetches it)", () => {
  const sh = readFileSync(join(ROOT, "scripts/build.sh"), "utf8");
  assert.match(sh, /CHANGELOG\.md/, "build.sh must copy the changelog");
  const html = readFileSync(join(ROOT, "src/options/options.html"), "utf8");
  assert.ok(html.includes('id="version"') && html.includes('id="changelog-box"'),
    "the options page keeps the About/version/changelog elements");
});

test("FR-705: once v<version> is tagged, the tagged commit must ship exactly this manifest version", (t) => {
  // The contract is about the RELEASE, not about HEAD: work committed after the tag
  // must not keep mutating the same released version behind its back (bump first).
  // Asserting "tag == HEAD" would brand every later commit a failure.
  let tags;
  try {
    tags = execFileSync("git", ["tag", "-l", `v${manifest.version}`], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    t.skip("git unavailable"); return;
  }
  if (!tags) { t.skip(`v${manifest.version} not tagged yet (tag at release time)`); return; }
  // the tag must be reachable from HEAD (released from this line of history)
  let anc = 0;
  try { execFileSync("git", ["merge-base", "--is-ancestor", `v${manifest.version}`, "HEAD"], { cwd: ROOT }); }
  catch { anc = 1; }
  assert.equal(anc, 0, `v${manifest.version} is not an ancestor of HEAD (tag moved / wrong branch)`);
  // and nothing after the tag may change the manifest version
  const diff = execFileSync("git", ["diff", `v${manifest.version}..HEAD`, "--", "dist-src/manifest.json"],
    { cwd: ROOT, encoding: "utf8" });
  assert.ok(!/[+-]\s*"version":/.test(diff),
    `dist-src/manifest.json changed its version after v${manifest.version} was tagged — bump the version (and tag) instead`);
});
