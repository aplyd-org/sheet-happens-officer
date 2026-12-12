// Which class names the Timeline tab can put on the page, read from its source.
// Used by tests/timeline-css.test.ts (every class in timeline.css must be one of these) and by cascade-check.mjs.
//
// A class counts as used when it is written as a string in:
//   - a className={...} or className="..." attribute (string literals and template parts, nested ones too),
//   - el.className = "...", or classList.add / remove / toggle / replace (...),
//   - a small helper that only returns class names (const fooCls = ... ; see CLASS_HELPERS).
// Files read: the tab's own folder, Timeline.tsx, and the shared components it renders inside .tlx (SHARED below).
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const TAB = path.join(ROOT, "src/app/(app)/projects/[id]");
export const CSS_FILE = path.join(TAB, "timeline/timeline.css");

/**
 * Shared components rendered INSIDE .tlx or .tlx-portal. Today there are none: the tab imports
 * @/components/api (no markup) and @/components/ui's LoadFailed and Skeleton, which Timeline.tsx renders
 * before .tlx exists (while loading or on an error), so their classes never sit under .tlx.
 * KNOWN_SHARED_IMPORTS lets the guard test notice a new shared import, so this list is looked at again.
 */
export const SHARED = [];
export const KNOWN_SHARED_IMPORTS = ["@/components/api", "@/components/ui"];

/**
 * Classes the stylesheet may keep although the source no longer sets them (a markup change in flight). Keep this empty;
 * an entry needs a reason and is printed by the guard test on every run.
 */
export const PENDING = {};

/** Helpers that return class names only (their string literals are classes). */
const CLASS_HELPERS = /\bconst\s+(\w*(?:Cls|cls|Class|class))\s*=/g;

export function sourceFiles() {
  const dir = path.join(TAB, "timeline");
  const own = readdirSync(dir).filter((f) => /\.(tsx|ts)$/.test(f)).map((f) => path.join(dir, f));
  return [...own, path.join(TAB, "Timeline.tsx"), ...SHARED.map((f) => path.join(ROOT, f))];
}

/** Every string literal (and template text part) inside a JS expression, nested ones included. */
export function literalsIn(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  // Skips a template literal starting at the backtick, collecting its text parts and the literals in its ${...}.
  const template = () => {
    i++; // past `
    let text = "";
    while (i < n && src[i] !== "`") {
      if (src[i] === "\\") { text += src[i + 1] ?? ""; i += 2; continue; }
      if (src[i] === "$" && src[i + 1] === "{") {
        out.push(text); text = " ";
        i += 2;
        const start = i;
        let depth = 1;
        while (i < n && depth) {
          const c = src[i];
          if (c === "'" || c === '"') { quoted(c); continue; }
          if (c === "`") { template(); continue; }
          if (c === "{") depth++;
          if (c === "}") depth--;
          i++;
        }
        void start;
        continue;
      }
      text += src[i++];
    }
    out.push(text);
    i++; // past closing `
  };
  const quoted = (q) => {
    i++;
    let text = "";
    while (i < n && src[i] !== q) {
      if (src[i] === "\\") { text += src[i + 1] ?? ""; i += 2; continue; }
      text += src[i++];
    }
    out.push(text);
    i++;
  };
  while (i < n) {
    const c = src[i];
    if (c === "'" || c === '"') quoted(c);
    else if (c === "`") template();
    else if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i++; }
    else if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2); i = i < 0 ? n : i + 2; }
    else i++;
  }
  return out;
}

/** The text of a balanced {...} or (...) starting at index `at` (the opening bracket). */
function balanced(src, at) {
  const open = src[at], close = open === "{" ? "}" : ")";
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === "`") {
      // jump over strings so brackets inside them do not count
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === "\\") i++; i++; }
      continue;
    }
    if (c === open) depth++;
    if (c === close && --depth === 0) return src.slice(at + 1, i);
  }
  return src.slice(at + 1);
}

const tokens = (strings) => strings.flatMap((s) => s.split(/\s+/)).filter((t) => /^-?[_a-zA-Z][\w-]*$/.test(t));

/** Class names a source text can set, with where each was found. */
export function classesInSource(text, file = "") {
  const found = new Map();
  const add = (list, at) => { for (const t of tokens(list)) { if (!found.has(t)) found.set(t, []); found.get(t).push(`${path.basename(file)}:${text.slice(0, at).split("\n").length}`); } };
  // className="..." and className={...}
  for (const m of text.matchAll(/\bclassName\s*=\s*(["'{])/g)) {
    const at = m.index + m[0].length - 1;
    if (m[1] === "{") add(literalsIn(balanced(text, at)), m.index);
    else { const end = text.indexOf(m[1], at + 1); add([text.slice(at + 1, end)], m.index); }
  }
  // className: '...' in an object of props (e.g. props = { className: 'editinput' })
  for (const m of text.matchAll(/\bclassName\s*:\s*(['"`])/g)) {
    const at = m.index + m[0].length - 1;
    const end = text.indexOf(m[1], at + 1);
    add([text.slice(at + 1, end)], m.index);
  }
  // classList.add / remove / toggle / replace / contains(...)
  for (const m of text.matchAll(/\.classList\.(?:add|remove|toggle|replace)\s*\(/g)) add(literalsIn(balanced(text, m.index + m[0].length - 1)), m.index);
  // helpers that only build class names
  for (const m of text.matchAll(CLASS_HELPERS)) {
    const start = m.index + m[0].length;
    const end = text.indexOf(";\n", start);
    add(literalsIn(text.slice(start, end < 0 ? undefined : end)), m.index);
  }
  return found;
}

/** All class names the tab can set: name -> places. */
export function usedClasses() {
  const all = new Map();
  for (const f of sourceFiles()) {
    for (const [k, v] of classesInSource(readFileSync(f, "utf8"), f)) all.set(k, [...(all.get(k) ?? []), ...v]);
  }
  return all;
}

/** Used classes plus the PENDING ones (what the stylesheet may still style). */
export function liveClasses() {
  const all = usedClasses();
  for (const k of Object.keys(PENDING)) if (!all.has(k)) all.set(k, ["PENDING"]);
  return all;
}

/** The @/components imports of the tab's files (to notice a new shared component). */
export function sharedImports() {
  const out = new Set();
  for (const f of sourceFiles()) for (const m of readFileSync(f, "utf8").matchAll(/from\s+["'](@\/components\/[^"']+)["']/g)) out.add(m[1]);
  return [...out].sort();
}
