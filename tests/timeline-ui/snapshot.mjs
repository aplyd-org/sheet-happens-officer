#!/usr/bin/env node
// Records how the Timeline looks in many states, for comparing before and after a style change (diff.mjs).
//
//   node tests/timeline-ui/snapshot.mjs <out-dir> [--only name1,name2] [--project <id>]
//
// For each state (lib.mjs states()) and each project (the visual-check project, plus our own "ZZ-TEST Timeline UI states"
// project when states-project.json exists) it writes <out-dir>/<project>/<state>.json and .png:
//   - every element under .tlx and .tlx-portal (the elements themselves included), keyed by a stable path
//     (tag, data-id / data-ws / data-micro / data-fold, classes, position among same-key siblings);
//   - its full computed style (and ::before / ::after when they draw something) and its box (getBoundingClientRect);
//   - a full-page screenshot.
// Styles are stored once in a table (many elements share one), so the files stay small.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT, enter, launch, openTimeline, signedIn, states, statesProject } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const only = opt("--only")?.split(",");
const oneProject = opt("--project");
const out = args[0];
if (!out) { console.error("usage: snapshot.mjs <out-dir> [--only a,b] [--project id]"); process.exit(2); }

/** Runs in the page: the record of every element under the tab and its floating layer. */
function capture() {
  const styles = [], index = new Map();
  const styleId = (cs) => {
    const o = {};
    for (let i = 0; i < cs.length; i++) o[cs[i]] = cs.getPropertyValue(cs[i]);
    const s = JSON.stringify(o);
    if (!index.has(s)) { index.set(s, styles.length); styles.push(o); }
    return index.get(s);
  };
  const keyOf = (el) => {
    const d = el.dataset ?? {};
    const id = d.id ?? d.ws ?? d.micro ?? d.fold ?? d.task ?? "";
    return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ""}${el.classList.length ? `.${[...el.classList].sort().join(".")}` : ""}`;
  };
  const elements = {};
  const r2 = (n) => Math.round(n * 100) / 100;
  const visit = (el, parentKey) => {
    const base = `${parentKey}>${keyOf(el)}`;
    let key = base, n = 1;
    while (elements[key]) key = `${base}#${++n}`;
    const b = el.getBoundingClientRect();
    const rec = { rect: [r2(b.x), r2(b.y), r2(b.width), r2(b.height)], style: styleId(getComputedStyle(el)) };
    for (const pe of ["::before", "::after"]) {
      const cs = getComputedStyle(el, pe);
      if (cs.content && cs.content !== "none" && cs.content !== "normal") rec[pe] = styleId(cs);
    }
    elements[key] = rec;
    for (const c of el.children) visit(c, key);
  };
  for (const root of document.querySelectorAll(".tlx, .tlx-portal")) visit(root, "");
  return { scroll: [scrollX, scrollY], viewport: [innerWidth, innerHeight], elements, styles };
}

const browser = await launch();
const auth = await signedIn(browser);
const cookies = await auth.cookies();
await auth.close();
const projects = oneProject ? [oneProject] : [PROJECT, statesProject()].filter(Boolean);
let saved = 0, skipped = [];
for (const project of projects) {
  const dir = path.join(out, project);
  mkdirSync(dir, { recursive: true });
  for (const st of states()) {
    if (only && !only.includes(st.name)) continue;
    const { ctx, page } = await openTimeline(browser, cookies, { project, width: st.width });
    const ok = await enter(page, st);
    if (ok !== true) { skipped.push(`${project}/${st.name}: ${ok}`); await ctx.close(); continue; }
    const rec = await page.evaluate(capture);
    writeFileSync(path.join(dir, `${st.name}.json`), JSON.stringify(rec));
    await page.screenshot({ path: path.join(dir, `${st.name}.png`), fullPage: true, animations: "disabled", caret: "hide" });
    saved++;
    process.stdout.write(`${project}/${st.name}: ${Object.keys(rec.elements).length} elements\n`);
    await ctx.close();
  }
}
await browser.close();
console.log(`\n${saved} states saved in ${out}`);
if (skipped.length) { console.log(`${skipped.length} skipped (element not on that project):`); for (const s of skipped) console.log("  " + s); }
