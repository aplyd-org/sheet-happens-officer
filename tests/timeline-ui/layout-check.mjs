#!/usr/bin/env node
// Layout rules the Timeline must keep, measured in the real page. Prints every break with its state and numbers and
// exits 1 if there is any.
//
//   node tests/timeline-ui/layout-check.mjs [--project <id>] [--only state1,state2]
//   node tests/timeline-ui/layout-check.mjs --offline [timeline.css]     (the hand-made fixture.html, no sign-in)
//
// Rules:
//   label      a deliverable's label never covers its own diamond, nor another label or diamond on the chart
//   row        diamonds and labels stay inside their own row (rows are 58px, or 46px with many workstreams)
//   chip       a week figure has a solid background and its number reads well on it (contrast 4.5:1 or more)
//   names      nothing from the chart draws over the names column when the chart is scrolled sideways
//   menu       a row's ⋯ stays inside the names column, also with a long name
//   datebox    the date box, opened for editing, is at least 120px wide
//   link       "+ link", opened on pointing, fits in the room the label keeps for it (the .tsx keeps 50px)
import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { PROJECT, enter, launch, openTimeline, settle, signedIn, statesProject } from "./lib.mjs";
import { ROOT } from "./classes.mjs";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const offline = args.includes("--offline");
const only = opt("--only")?.split(",");
const oneProject = opt("--project");
/** Room the deliverable label keeps for "+ link" (plan.tsx label width estimate: `editable ? 50 : 0`). */
const LINK_ROOM = 50;

/** Runs in the page; returns the breaks found right now. */
function measure({ state, LINK_ROOM }) {
  const out = [];
  const R = (el) => el.getBoundingClientRect();
  const f = (n) => Math.round(n * 10) / 10;
  const box = (r) => `[x ${f(r.left)}..${f(r.right)}, y ${f(r.top)}..${f(r.bottom)}]`;
  const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const name = (el) => (el.closest(".pg-row")?.querySelector(".pg-label")?.innerText ?? "").split("\n")[0].slice(0, 40);
  const what = (el) => `${el.classList.contains("pg-marker") ? "diamond" : "label"} "${(el.classList.contains("pg-marker") ? el.nextElementSibling : el)?.querySelector?.(".pg-dname")?.innerText ?? el.dataset.id}"`;
  // A diamond is turned 45°: its drawn square is its layout box, not the wider bounding box.
  const shape = (el) => {
    if (!el.classList.contains("pg-marker")) return R(el);
    const r = R(el), cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2, h = el.offsetWidth / 2 * Math.SQRT2;
    return { left: cx - h, right: cx + h, top: cy - h, bottom: cy + h, width: 2 * h, height: 2 * h };
  };
  const visible = (el) => { const cs = getComputedStyle(el); return cs.display !== "none" && cs.visibility !== "hidden" && el.offsetWidth > 0; };

  for (const row of document.querySelectorAll(".tlx .pg-row")) {
    const rr = R(row);
    const items = [...row.querySelectorAll(".pg-track .pg-marker, .pg-track .pg-dlabel")].filter(visible);
    // row: inside its own row
    for (const el of items) {
      const r = shape(el);
      if (r.top < rr.top - 0.5 || r.bottom > rr.bottom + 0.5)
        out.push(`row: ${what(el)} in "${name(row)}" spans y ${f(r.top - rr.top)}..${f(r.bottom - rr.top)} of a ${f(rr.height)}px row`);
    }
    // label: no label covers a diamond or another label
    const labels = items.filter((el) => el.classList.contains("pg-dlabel"));
    for (const l of labels) {
      const lr = R(l);
      for (const o of items) {
        if (o === l || (o.classList.contains("pg-dlabel") && labels.indexOf(o) < labels.indexOf(l))) continue;
        const a = overlap(lr, shape(o));
        if (a > 1) out.push(`label: ${what(l)} ${box(lr)} covers ${o === l.previousElementSibling ? "its own " : ""}${what(o)} ${box(shape(o))} in "${name(row)}" (${f(a)}px²)`);
      }
    }
  }

  // chip: week figures readable on a solid background
  // "rgb(r, g, b)", "rgba(r, g, b, a)" or "color(srgb r g b / a)" (0..1) -> [r, g, b, a] in 0..255 (a 0..1).
  const rgb = (s) => { const n = (s.match(/[\d.]+/g) ?? []).map(Number); if (!s.startsWith("color(")) return [n[0], n[1], n[2], n[3] ?? 1]; return [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1]; };
  const lum = ([r, g, b]) => { const c = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const seen = new Set();
  for (const v of document.querySelectorAll(".tlx .pg-cellv")) {
    if (!visible(v)) continue;
    const cs = getComputedStyle(v), bg = rgb(cs.backgroundColor);
    const alpha = bg[3];
    const key = `${cs.backgroundColor}|${cs.color}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (alpha < 1) out.push(`chip: week figure "${v.innerText}" background ${cs.backgroundColor} is see-through (alpha ${alpha})`);
    const c = ratio(rgb(cs.color), bg.slice(0, 3));
    if (c < 4.5) out.push(`chip: week figure "${v.innerText}" text ${cs.color} on ${cs.backgroundColor}: contrast ${c.toFixed(2)}:1 (needs 4.5)`);
  }

  // names: when scrolled sideways, what is drawn over each names cell must belong to it
  const scroller = document.querySelector(".tlx .pg-scroll");
  if (scroller && scroller.scrollLeft > 0) {
    for (const lab of document.querySelectorAll(".tlx .pg-scroll .pg-label")) {
      const r = R(lab);
      if (r.bottom < 0 || r.top > innerHeight || r.width < 4) continue;
      for (const fx of [0.1, 0.35, 0.6, 0.85, 0.97]) for (const fy of [0.2, 0.5, 0.8]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        const top = document.elementFromPoint(x, y);
        if (top && !lab.contains(top) && !top.closest(".tlx-portal, .drawer, .scrim, .pg-menu") && top.closest(".pg-track")) {
          out.push(`names: ${top.className || top.tagName} from the chart draws over the names cell of "${name(lab)}" at (${f(x)}, ${f(y)})`);
          break;
        }
      }
    }
  }

  // menu: the row ⋯ inside the names column
  for (const b of document.querySelectorAll(".tlx .pg-label .menubtn")) {
    const lab = b.closest(".pg-label"), br = R(b), lr = R(lab);
    if (!b.offsetWidth) continue;
    if (br.right > lr.right + 0.5 || br.left < lr.left - 0.5)
      out.push(`menu: ⋯ of "${name(lab)}" at x ${f(br.left)}..${f(br.right)} is outside its names cell x ${f(lr.left)}..${f(lr.right)}`);
  }

  // datebox: at least 120px when open
  for (const i of document.querySelectorAll(".tlx .dateeditwrap input")) {
    if (R(i).width < 120) out.push(`datebox: date box is ${f(R(i).width)}px wide (needs 120)`);
  }

  // link: "+ link" opened on pointing fits the room the label keeps for it
  for (const d of document.querySelectorAll(".tlx .pg-dlabel .pg-dlink")) {
    const w = R(d).width;
    if (w > LINK_ROOM + 0.5) out.push(`link: "+ link" on "${d.closest(".pg-dlabel").querySelector(".pg-dname")?.innerText}" opens to ${f(w)}px; the label keeps ${LINK_ROOM}px for it (CSS allows up to 90px)`);
  }
  return out.map((s) => `${state}: ${s}`);
}

const STATES = [
  ...[1440, 1024, 390].flatMap((width) => ["weeks", "days", "months"].map((scale) => ({ name: `${width}-${scale}-open`, width, scale, open: true }))),
  { name: "1440-weeks-closed", width: 1440, scale: "weeks", open: false },
  { name: "hover-labels", width: 1440, scale: "weeks", open: true, act: (p) => p.hover(".tlx .pg-row[data-ws] .pg-label") },
  { name: "dateedit", width: 1440, scale: "weeks", open: true, act: (p) => p.click(".tlx .pg-dlabel .dateedit") },
  ...[1440, 390].map((width) => ({ name: `${width}-days-scrolled`, width, scale: "days", open: true,
    act: (p) => p.evaluate(() => { const s = document.querySelector(".tlx .pg-scroll"); s.scrollLeft = Math.min(600, s.scrollWidth - s.clientWidth); }) })),
];

const all = [];
if (offline) {
  const css = args.find((a) => a !== "--offline") ?? path.join(ROOT, "src/app/(app)/projects/[id]/timeline/timeline.css");
  const here = path.dirname(new URL(import.meta.url).pathname);
  const browser = await chromium.launch();
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const app = ["src/app/globals.css", "src/app/(app)/app.css", "src/app/(app)/touch.css", "src/app/(app)/select-controls.css"].map((f) => readFileSync(path.join(ROOT, f), "utf8")).join("\n");
    await page.setContent(`<!doctype html><html><head><style>${app}</style><style>${readFileSync(css, "utf8")}</style></head><body>${readFileSync(path.join(here, "fixture.html"), "utf8")}</body></html>`);
    await page.evaluate(() => { for (const s of [".scrim", ".drawer"]) document.querySelector(s).style.pointerEvents = "none"; });
    await page.hover(".pg-row[data-ws] .pg-label", { force: true });
    await page.evaluate(() => { const s = document.querySelector(".tlx .pg-scroll"); s.scrollLeft = 200; });
    all.push(...(await page.evaluate(measure, { state: `fixture-${width}`, LINK_ROOM })));
    await page.close();
  }
  await browser.close();
} else {
  const browser = await launch();
  const auth = await signedIn(browser);
  const cookies = await auth.cookies();
  await auth.close();
  for (const project of oneProject ? [oneProject] : [PROJECT, statesProject()].filter(Boolean)) {
    for (const st of STATES) {
      if (only && !only.includes(st.name)) continue;
      const { ctx, page } = await openTimeline(browser, cookies, { project, width: st.width });
      const ok = await enter(page, st);
      if (ok !== true) { console.log(`(skipped ${project}/${st.name}: ${ok})`); await ctx.close(); continue; }
      await settle(page);
      all.push(...(await page.evaluate(measure, { state: `${project}/${st.name}`, LINK_ROOM })));
      await ctx.close();
    }
  }
  await browser.close();
}
const uniq = [...new Set(all)];
for (const v of uniq) console.log(v);
console.log(uniq.length ? `\n${uniq.length} layout break(s).` : "No layout breaks.");
process.exit(uniq.length ? 1 : 0);
