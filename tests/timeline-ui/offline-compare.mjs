#!/usr/bin/env node
// Offline check that two versions of timeline.css draw the same thing, without the app or a sign-in:
// renders fixture.html (one of each Timeline part) with the app's own stylesheets plus each timeline.css, in several
// states and widths, records every element's computed style and box like snapshot.mjs, and runs diff.mjs on the result.
//
//   node tests/timeline-ui/offline-compare.mjs <old.css> <new.css> [out-dir]
//
// It proves the two files agree on this markup only; snapshot.mjs + diff.mjs on the test copy is the full proof.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright-core";
import { ROOT } from "./classes.mjs";

const [oldCss, newCss, outArg] = process.argv.slice(2);
if (!oldCss || !newCss) { console.error("usage: offline-compare.mjs <old.css> <new.css> [out-dir]"); process.exit(2); }
const here = path.dirname(new URL(import.meta.url).pathname);
const out = outArg ?? path.join(tmpdir(), "timeline-offline-compare");
rmSync(out, { recursive: true, force: true });

// The stylesheets a project page loads before the Timeline's own, in the order the layouts import them.
const APP = ["src/app/globals.css", "src/app/(app)/app.css", "src/app/(app)/touch.css", "src/app/(app)/density.css",
  "src/app/(app)/nav-header.css", "src/app/(app)/audit-ui.css", "src/app/(app)/select-controls.css", "src/components/board.css",
  "src/app/(app)/projects/projects.css", "src/app/(app)/projects/[id]/approved-list.css", "src/app/(app)/accounts/forms-approved.css",
  "src/app/(app)/projects/[id]/add-task-approved.css", "src/app/(app)/projects/[id]/approved-board.css"]
  .map((f) => readFileSync(path.join(ROOT, f), "utf8")).join("\n");
const body = readFileSync(path.join(here, "fixture.html"), "utf8");
const snap = readFileSync(path.join(here, "snapshot.mjs"), "utf8");
const capture = (0, eval)(`(${snap.slice(snap.indexOf("function capture()"), snap.indexOf("\nconst browser"))})`);

const STATES = [
  { name: "plain" },
  { name: "hover-workstream", hover: ".pg-row[data-ws] .pg-label" },
  { name: "hover-micro", hover: ".pg-mrow .pg-label" },
  { name: "hover-task", hover: ".pg-trow .pg-label" },
  { name: "hover-label", hover: ".pg-dlabel" },
  { name: "hover-phase", hover: ".pg-phase" },
  { name: "focus-menu", focus: ".pg-row[data-ws] .menubtn" },
  { name: "focus-addline", focus: ".pg-addrow .addline" },
];
const browser = await chromium.launch();
for (const [side, css] of [["old", oldCss], ["new", newCss]]) {
  for (const width of [1440, 1024, 390]) {
    for (const st of STATES) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.setContent(`<!doctype html><html><head><style>${APP}</style><style>${readFileSync(css, "utf8")}</style>
        <style>*{caret-color:transparent}</style></head><body>${body}</body></html>`);
      await page.evaluate(() => { document.querySelector(".scrim").style.pointerEvents = "none"; document.querySelector(".drawer").style.pointerEvents = "none"; });
      if (st.hover) await page.hover(st.hover, { force: true });
      if (st.focus) { await page.keyboard.press("Shift"); await page.focus(st.focus); }
      const dir = path.join(out, side, `w${width}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${st.name}.json`), JSON.stringify(await page.evaluate(capture)));
      await page.screenshot({ path: path.join(dir, `${st.name}.png`), fullPage: true });
      await page.close();
    }
  }
}
await browser.close();
const r = spawnSync(process.execPath, [path.join(here, "diff.mjs"), path.join(out, "old"), path.join(out, "new")], { stdio: "inherit" });
process.exit(r.status ?? 1);
