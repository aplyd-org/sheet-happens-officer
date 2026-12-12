#!/usr/bin/env node
// Compares two snapshot folders (snapshot.mjs): every element, every computed property, every box, and the screenshots
// pixel by pixel. Exit 0 only when nothing differs.
//
//   node tests/timeline-ui/diff.mjs <before-dir> <after-dir> [--max 50]
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const args = process.argv.slice(2);
const mi = args.indexOf("--max");
const MAX = mi >= 0 ? Number(args.splice(mi, 2)[1]) : 50;
const [A, B] = args;
if (!A || !B) { console.error("usage: diff.mjs <before-dir> <after-dir> [--max N]"); process.exit(2); }

const files = (dir) => readdirSync(dir).flatMap((p) => (statSync(path.join(dir, p)).isDirectory() ? readdirSync(path.join(dir, p)).map((f) => path.join(p, f)) : [p]));
const jsons = files(A).filter((f) => f.endsWith(".json"));
const missing = [...jsons.filter((f) => !existsSync(path.join(B, f))), ...files(B).filter((f) => f.endsWith(".json") && !existsSync(path.join(A, f)))];

let states = 0, elements = 0, props = 0, diffs = 0;
const lines = [];
const say = (s) => { diffs++; if (lines.length < MAX) lines.push(s); };
for (const f of jsons) {
  if (!existsSync(path.join(B, f))) continue;
  const a = JSON.parse(readFileSync(path.join(A, f), "utf8")), b = JSON.parse(readFileSync(path.join(B, f), "utf8"));
  states++;
  const st = f.replace(/\.json$/, "");
  if (String(a.scroll) !== String(b.scroll)) say(`${st}: page scroll ${a.scroll} -> ${b.scroll}`);
  for (const k of Object.keys(a.elements)) if (!b.elements[k]) say(`${st}: element gone ${k}`);
  for (const k of Object.keys(b.elements)) if (!a.elements[k]) say(`${st}: element added ${k}`);
  for (const [k, ea] of Object.entries(a.elements)) {
    const eb = b.elements[k];
    if (!eb) continue;
    elements++;
    if (String(ea.rect) !== String(eb.rect)) say(`${st}: ${k} box ${ea.rect} -> ${eb.rect}`);
    for (const pe of ["style", "::before", "::after"]) {
      const sa = ea[pe] === undefined ? undefined : a.styles[ea[pe]], sb = eb[pe] === undefined ? undefined : b.styles[eb[pe]];
      if (!sa && !sb) continue;
      if (!sa || !sb) { say(`${st}: ${k} ${pe} ${sa ? "gone" : "added"}`); continue; }
      for (const p of new Set([...Object.keys(sa), ...Object.keys(sb)])) {
        props++;
        if (sa[p] !== sb[p]) say(`${st}: ${k}${pe === "style" ? "" : pe} ${p}: ${sa[p]} -> ${sb[p]}`);
      }
    }
  }
}

// Screenshots: decoded and compared in Chromium (no image library needed).
const pngs = files(A).filter((f) => f.endsWith(".png") && existsSync(path.join(B, f)));
let pixelStates = 0;
if (pngs.length) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const f of pngs) {
    const a = readFileSync(path.join(A, f)).toString("base64"), b = readFileSync(path.join(B, f)).toString("base64");
    pixelStates++;
    if (a === b) continue;
    const r = await page.evaluate(async ([a, b]) => {
      const load = (s) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = `data:image/png;base64,${s}`; });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      if (ia.width !== ib.width || ia.height !== ib.height) return { size: `${ia.width}x${ia.height} -> ${ib.width}x${ib.height}` };
      const px = (img) => { const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
      const da = px(ia), db = px(ib);
      let n = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
      for (let i = 0; i < da.length; i += 4) if (da[i] !== db[i] || da[i + 1] !== db[i + 1] || da[i + 2] !== db[i + 2] || da[i + 3] !== db[i + 3]) {
        n++; const p = i / 4, x = p % ia.width, y = Math.floor(p / ia.width);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      return { n, box: n ? `${x0},${y0} to ${x1},${y1}` : "" };
    }, [a, b]);
    if (r.size) say(`${f}: screenshot size ${r.size}`);
    else if (r.n) say(`${f}: ${r.n} pixels differ (in ${r.box})`);
  }
  await browser.close();
}

console.log(`compared ${states} states, ${elements} elements, ${props} computed properties, ${pixelStates} screenshots`);
if (missing.length) console.log(`states only on one side: ${missing.join(", ")}`);
if (diffs || missing.length) {
  console.log(`\n${diffs} DIFFERENCE(S)${diffs > lines.length ? ` (first ${lines.length})` : ""}:`);
  for (const l of lines) console.log("  " + l);
  process.exit(1);
}
console.log("ZERO DIFFERENCES: computed styles, boxes and pixels are identical.");
