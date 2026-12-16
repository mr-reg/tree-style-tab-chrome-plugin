// FR-800: the hidden attribute must always win over a display rule.
// Real bug: #notice { display:flex } overrode [hidden] { display:none } (the
// browser's UA rule has lower specificity than any author rule), so the notice
// bar showed as an empty grey rectangle with an unclickable × at the top of the
// panel. jsdom never applies stylesheets, so this bug is invisible to the panel
// tests — and to the e2e too (Selenium sees only the computed layout, but the
// old notice had zero text). This test parses the shipped CSS and fails when a
// rule sets a box-displaying display: value while the file has no global
// `[hidden] { display: none !important; }` guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const BOX_DISPLAY = /(^|[;{\s])display:\s*(flex|grid|block|inline-flex|inline-grid)\b/;
const GUARD = /\[hidden\][^{]*\{[^}]*display:\s*none\s*!important/;

const FILES = ["src/panel/panel.css", "src/panel/group-tab.html", "src/options/options.html"];

for (const f of FILES) {
  test(`FR-800/css: ${f} cannot resurrect hidden elements`, () => {
    const raw = readFileSync(root + f, "utf8");
    // for HTML files only their <style> blocks are CSS
    const css = f.endsWith(".html")
      ? [...raw.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n")
      : raw;
    const guard = GUARD.test(css);
    // count rules that force a box display: on an id/class selector — exactly the
    // kind that beat the UA [hidden] rule
    const dangerous = [];
    const re = /([^{}]+)\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(css))) {
      const sel = m[1].trim();
      if (sel.startsWith("@") || sel.startsWith("from") || sel.startsWith("to")) continue;
      if (BOX_DISPLAY.test(m[2]) && /[#.[]/.test(sel) && !sel.includes("[hidden]"))
        dangerous.push(sel.replace(/\s+/g, " "));
    }
    if (dangerous.length)
      assert.ok(guard, `${f}: rules force a display on hidden-capable elements (${dangerous.join("; ")}) without a global [hidden]{display:none !important} guard`);
  });
}
