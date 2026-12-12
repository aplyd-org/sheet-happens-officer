#!/usr/bin/env node
// Static proof that two versions of timeline.css style every element the same way, for any page state.
//
//   node tests/timeline-ui/cascade-check.mjs <old.css> <new.css> [--allow tests/timeline-ui/cascade-allow.json]
//
// How: both files are read into flat lists of declarations (selector, property, value, !important, position). Shorthands
// are expanded into longhands by Chromium itself (so "padding: 0 4px" and "padding-left: 4px" compare correctly). Then:
//   1. Same declarations: for every selector that can match something, each longhand ends with the same value and
//      importance in both files ("selector" here = one selector of a list, with its @media/@container context).
//      Selectors that can never match (a class the tab never sets, see classes.mjs) are left out of the old file.
//   2. Same order where it matters: two different selectors that set the same longhand to different values, with the
//      same specificity and importance, must keep their order (the later one wins). A pair that changed order is only
//      reported if both selectors could sit on one element (classes that can appear together in the source).
// Anything that differs and is not explained in the allow file makes the check fail (exit 1).
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { chromium } from "playwright-core";
import { liveClasses, sourceFiles, classesInSource } from "./classes.mjs";

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const allowFile = flag("--allow");
const [oldFile, newFile] = args;
if (!oldFile || !newFile) { console.error("usage: cascade-check.mjs <old.css> <new.css> [--allow file.json]"); process.exit(2); }
const allow = allowFile ? JSON.parse(readFileSync(allowFile, "utf8")) : {};
// allow = { deadClasses: {cls: reason}, deadSelectors: {selector: reason}, dropped: {"ctx|selector|prop": reason},
//           renamed: {"new selector": "old selector"}, changed: {"ctx|selector|prop": reason}, order: {"a || b || prop": reason} }

const used = liveClasses();
const deadClasses = new Set(Object.keys(allow.deadClasses ?? {}));

// ── selectors ──
/** Split a selector list on its top-level commas. */
export function splitList(sel) {
  const out = []; let depth = 0, cur = "";
  for (const c of sel) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const norm = (s) => s.replace(/\s+/g, " ").replace(/\s*([>+~])\s*/g, " $1 ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\s*,\s*/g, ", ").trim();

/** Specificity [ids, classes, types] of one complex selector. */
export function specificity(sel) {
  let a = 0, b = 0, c = 0, i = 0;
  const s = sel;
  const readArgs = () => { // at "(": returns inner text, moves past ")"
    let depth = 0, start = i + 1;
    for (; i < s.length; i++) { if (s[i] === "(") depth++; if (s[i] === ")" && --depth === 0) break; }
    const inner = s.slice(start, i); i++; return inner;
  };
  const maxOf = (inner) => splitList(inner).map(specificity).reduce((m, x) => (cmp(x, m) > 0 ? x : m), [0, 0, 0]);
  while (i < s.length) {
    const ch = s[i];
    if (ch === "#") { a++; i++; while (i < s.length && /[\w-]/.test(s[i])) i++; }
    else if (ch === ".") { b++; i++; while (i < s.length && /[\w-]/.test(s[i])) i++; }
    else if (ch === "[") { b++; while (i < s.length && s[i] !== "]") i++; i++; }
    else if (ch === ":") {
      const el = s[i + 1] === ":";
      i += el ? 2 : 1;
      let name = ""; while (i < s.length && /[\w-]/.test(s[i])) name += s[i++];
      let inner = null; if (s[i] === "(") inner = readArgs();
      if (el || ["before", "after", "first-letter", "first-line"].includes(name)) c++;
      else if (["is", "not", "has"].includes(name)) { const m = maxOf(inner); a += m[0]; b += m[1]; c += m[2]; }
      else if (name === "where") { /* nothing */ }
      else b++;
    } else if (/[a-zA-Z]/.test(ch)) { c++; while (i < s.length && /[\w-]/.test(s[i])) i++; }
    else i++;
  }
  return [a, b, c];
}
const cmp = (x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2];

/** Classes a selector needs to be present (not those only under :not()). */
function neededClasses(sel) {
  const s = sel.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, "");
  return [...s.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
}
function deadReason(sel) {
  if (allow.deadSelectors?.[sel]) return allow.deadSelectors[sel];
  const miss = neededClasses(sel).filter((c) => !used.has(c) || deadClasses.has(c));
  return miss.length ? `needs .${[...new Set(miss)].join(", .")} (never set by the tab)` : "";
}

// ── declarations ──
const SCOPE = /^\.tlx\.tlx\.tlx,\s*\.tlx-portal\.tlx-portal\.tlx-portal$/;
function flatten(file) {
  const root = postcss.parse(readFileSync(file, "utf8"));
  const out = []; let pos = 0;
  const walk = (node, ctx, scoped) => {
    node.each((n) => {
      if (n.type === "atrule") { walk(n, [...ctx, `@${n.name} ${n.params}`], scoped); return; }
      if (n.type !== "rule") return;
      const isScope = !scoped && SCOPE.test(norm(n.selector));
      const rulePos = pos++;
      const sels = isScope ? ["&"] : splitList(n.selector).map((x) => norm(x.replace(/^&\s*/, "")));
      let di = 0;
      n.each((d) => {
        if (d.type !== "decl") return;
        for (const sel of sels) out.push({ ctx: ctx.join(" "), scope: isScope || scoped ? "scope" : "top", sel, prop: d.prop, value: d.value.trim(), imp: !!d.important, pos: rulePos * 1000 + di, line: d.source.start.line });
        di++;
      });
      if (isScope) walk(n, ctx, true); else if (n.nodes?.some((x) => x.type === "rule")) walk(n, ctx, scoped);
    });
  };
  walk(root, [], false);
  return out;
}

const oldDecls = flatten(oldFile), newDecls = flatten(newFile);

// Expand shorthands to longhands in Chromium (same engine as the page).
const browser = await chromium.launch();
const page = await browser.newPage();
const pairs = [...new Set([...oldDecls, ...newDecls].filter((d) => !d.prop.startsWith("--")).map((d) => JSON.stringify([d.prop, d.value])))].map((x) => JSON.parse(x));
const expanded = await page.evaluate((pairs) => pairs.map(([p, v]) => {
  const st = document.createElement("div").style;
  st.setProperty(p, v);
  const longs = [];
  for (let i = 0; i < st.length; i++) longs.push([st[i], st.getPropertyValue(st[i]) || `{${p}: ${v}}`]);
  return longs.length ? longs : [[p, `INVALID{${p}: ${v}}`]];
}), pairs);
await browser.close();
const longMap = new Map(pairs.map((p, i) => [JSON.stringify(p), expanded[i]]));
const longhands = (d) => (d.prop.startsWith("--") ? [[d.prop, d.value]] : longMap.get(JSON.stringify([d.prop, d.value])));

/** key ctx|scope|selector -> longhand -> {value, imp, pos, line} (the one that wins among this selector's own rules). */
function effective(decls, skipDead) {
  const m = new Map(), dead = new Map();
  for (const d of decls) {
    const k = `${d.ctx}|${d.scope}|${d.sel}`;
    if (skipDead && d.sel !== "&") { const why = deadReason(d.sel); if (why) { dead.set(k, why); continue; } }
    if (!m.has(k)) m.set(k, new Map());
    for (const [lp, lv] of longhands(d)) {
      if (lv.startsWith("INVALID")) continue;
      const cur = m.get(k).get(lp);
      if (!cur || (d.imp && !cur.imp) || (d.imp === cur.imp && d.pos > cur.pos)) m.get(k).set(lp, { value: lv, imp: d.imp, pos: d.pos, line: d.line, ctx: d.ctx, scope: d.scope, sel: d.sel });
    }
  }
  return { m, dead };
}
const O = effective(oldDecls, true), N = effective(newDecls, false);
const problems = [], notes = [];

// New file: nothing that can never match.
for (const k of N.m.keys()) { const sel = k.split("|")[2]; if (sel !== "&") { const why = deadReason(sel); if (why) problems.push(`NEW FILE HAS DEAD SELECTOR ${sel}: ${why}`); } }

// 1. Same longhands per selector.
const renamed = allow.renamed ?? {};
const oldKeyFor = (k) => { const [ctx, scope, sel] = k.split("|"); return renamed[sel] ? `${ctx}|${scope}|${renamed[sel]}` : k; };
const seen = new Set();
for (const [k, props] of N.m) {
  const ok = oldKeyFor(k); seen.add(ok);
  const op = O.m.get(ok);
  if (!op) { problems.push(`NEW SELECTOR not in old file: ${k}`); continue; }
  for (const [lp, v] of props) {
    const o = op.get(lp);
    const id = `${k.split("|")[0]}|${k.split("|")[2]}|${lp}`;
    // An allowance names the exact longhand and the value it must now have: {"why": "...", "now": "<value>[ !important]"}.
    const a = allow.changed?.[id];
    const now = `${v.value}${v.imp ? " !important" : ""}`;
    const why0 = a && (a.now === now ? a.why : (problems.push(`ALLOWED CHANGE HAS ANOTHER VALUE ${id}: allowed ${a.now}, now ${now}`), null));
    if (!o) { if (!why0) problems.push(`ADDED ${id} = ${v.value}${v.imp ? " !important" : ""} (new line ${v.line})`); else notes.push(`added (allowed) ${id}: ${why0}`); continue; }
    if (o.value !== v.value || o.imp !== v.imp) {
      const why = why0;
      if (why) notes.push(`changed (allowed) ${id}: ${o.value}${o.imp ? " !important" : ""} -> ${v.value}${v.imp ? " !important" : ""}: ${why}`);
      else problems.push(`CHANGED ${id}: old ${o.value}${o.imp ? " !important" : ""} (line ${o.line}) -> new ${v.value}${v.imp ? " !important" : ""} (line ${v.line})`);
    }
  }
  for (const [lp, o] of op) if (!props.has(lp)) {
    const id = `${k.split("|")[0]}|${k.split("|")[2]}|${lp}`;
    const why = allow.dropped?.[id] ?? allow.dropped?.[`${k.split("|")[0]}|${k.split("|")[2]}|*`];
    if (why) notes.push(`dropped (allowed) ${id} = ${o.value}: ${why}`);
    else problems.push(`DROPPED ${id} = ${o.value} (old line ${o.line})`);
  }
}
for (const [k, op] of O.m) if (!seen.has(k)) {
  const [ctx, , sel] = k.split("|");
  const why = allow.dropped?.[`${ctx}|${sel}|*`];
  if (why) notes.push(`dropped selector (allowed) ${sel}: ${why}`);
  else problems.push(`SELECTOR GONE ${k} (${[...op.keys()].length} longhands, old line ${[...op.values()][0]?.line})`);
}

// 2. Order of competing selectors.
// Classes that can sit on one element: those written in one className expression, plus the ones passed in through a
// className prop (to components that add their own), plus the ones added at run time with classList.
const groups = [];
const passed = new Set(), anywhere = new Set();
for (const f of sourceFiles()) {
  const text = readFileSync(f, "utf8");
  for (const m of text.matchAll(/<([A-Z]\w*)[^<>]*?\bclassName\s*=\s*(?:"([^"]*)"|\{([^}]*)\})/g)) for (const t of `${m[2] ?? ""} ${(m[3] ?? "").replace(/[^\w\s-]/g, " ")}`.split(/\s+/)) if (t) passed.add(t);
  for (const m of text.matchAll(/\.classList\.(?:add|toggle)\(\s*["'`]([^"'`]+)/g)) anywhere.add(m[1]);
  for (const m of text.matchAll(/\bclassName\s*=\s*(\{|"|')/g)) {
    const start = m.index + m[0].length - 1;
    let seg;
    if (m[1] === "{") { let depth = 0, j = start; for (; j < text.length; j++) { if (text[j] === "{") depth++; if (text[j] === "}" && --depth === 0) break; } seg = text.slice(start, j + 1); }
    else seg = text.slice(start, text.indexOf(m[1], start + 1) + 1);
    const toks = new Set([...classesInSource(`x className=${seg}`).keys()]);
    if (/\bclassName\b/.test(seg.replace(/^\{/, "")) || /\bcls\b|Cls\b/.test(seg)) for (const t of passed) toks.add(t);
    groups.push(toks);
  }
}
const subject = (sel) => {
  const parts = sel.replace(/::?(before|after|first-letter)\b/g, "").split(/\s+[>+~]?\s*|\s*[>+~]\s*/).filter(Boolean);
  const last = parts[parts.length - 1] ?? "";
  const pe = (sel.match(/::?(before|after|first-letter)\b/) ?? [""])[0].replace(/^:+/, "");
  const tag = (last.match(/^[a-z]+/) ?? [""])[0];
  return { cls: neededClasses(last), tag, pe };
};
const canShare = (a, b) => {
  const A = subject(a), B = subject(b);
  if (A.pe !== B.pe) return false;
  if (A.tag && B.tag && A.tag !== B.tag) return false;
  const need = [...new Set([...A.cls, ...B.cls])].filter((c) => !anywhere.has(c));
  if (!need.length) return true;
  return groups.some((g) => need.every((c) => g.has(c)));
};
const byProp = (m) => { const r = new Map(); for (const [, props] of m) for (const [lp, v] of props) { if (!r.has(lp)) r.set(lp, []); r.get(lp).push(v); } return r; };
const newBy = byProp(N.m);
let flips = 0, reviewed = 0;
for (const [lp, list] of newBy) {
  const opos = (v) => { const k = oldKeyFor(`${v.ctx}|${v.scope}|${v.sel}`); return O.m.get(k)?.get(lp)?.pos; };
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.scope !== b.scope || a.imp !== b.imp || a.value === b.value) continue;
    if (cmp(specificity(a.sel === "&" ? ".tlx" : a.sel), specificity(b.sel === "&" ? ".tlx" : b.sel)) !== 0) continue;
    const oa = opos(a), ob = opos(b);
    if (oa === undefined || ob === undefined) continue;
    if (Math.sign(a.pos - b.pos) === Math.sign(oa - ob)) continue;
    flips++;
    const id1 = `${a.sel} || ${b.sel} || ${lp}`, id2 = `${b.sel} || ${a.sel} || ${lp}`;
    const why = allow.order?.[id1] ?? allow.order?.[id2] ?? allow.order?.[`${a.sel} || ${b.sel} || *`] ?? allow.order?.[`${b.sel} || ${a.sel} || *`];
    if (!canShare(a.sel, b.sel)) continue;
    reviewed++;
    if (why) notes.push(`order changed (allowed) ${id1}: ${why}`);
    else problems.push(`ORDER ${lp}: "${a.sel}" (${a.value}, new line ${a.line}) and "${b.sel}" (${b.value}, new line ${b.line}) swapped; both can sit on one element`);
  }
}

const deadList = [...O.dead.entries()];
console.log(`old: ${oldDecls.length} declarations, ${O.m.size + deadList.length} selector contexts (${deadList.length} can never match)`);
console.log(`new: ${newDecls.length} declarations, ${N.m.size} selector contexts`);
console.log(`order: ${flips} competing pairs changed order; ${reviewed} could share an element`);
if (process.env.VERBOSE) { for (const n of notes) console.log("  note:", n); }
else console.log(`${notes.length} allowed differences (VERBOSE=1 to list)`);
if (problems.length) { console.log(`\n${problems.length} PROBLEM(S):`); for (const p of problems) console.log("  " + p); process.exit(1); }
console.log("OK: every element gets the same declarations from both files.");
