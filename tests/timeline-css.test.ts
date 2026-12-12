// Guard for the Timeline tab's stylesheet (src/app/(app)/projects/[id]/timeline/timeline.css): keeps it one definition per
// part, scoped, without !important fights and without rules for markup that no longer exists.
// Reads the file only (no server). TIMELINE_CSS=<path> checks another file (e.g. a candidate) instead.
import { readFileSync } from "node:fs";
import postcss, { type AtRule, type ChildNode, type Rule } from "postcss";
import { describe, expect, it } from "vitest";
import { CSS_FILE, KNOWN_SHARED_IMPORTS, PENDING, sharedImports, usedClasses } from "./timeline-ui/classes.mjs";

const file: string = process.env.TIMELINE_CSS ?? CSS_FILE;
const root = postcss.parse(readFileSync(file, "utf8"), { from: file });
const SCOPE = ".tlx.tlx.tlx, .tlx-portal.tlx-portal.tlx-portal";
const DRAGGING = "body.tl-dragging, body.tl-dragging *";
const norm = (s: string) => s.replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").trim();

/** Split a selector list on its top-level commas. */
function splitList(sel: string) {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const c of sel) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Each style rule with its @media/@container context ("" at the top of the scope block). */
function rules() {
  const out: { rule: Rule; ctx: string }[] = [];
  const walk = (nodes: ChildNode[], ctx: string) => {
    for (const n of nodes) {
      if (n.type === "rule") { out.push({ rule: n, ctx }); if (n.nodes) walk(n.nodes.filter((x) => x.type !== "decl"), ctx); }
      if (n.type === "atrule") walk((n as AtRule).nodes ?? [], `${ctx}@${n.name} ${n.params} `);
    }
  };
  walk(root.nodes, "");
  return out;
}

/**
 * The !important that must stay, each with why: they beat another stylesheet's !important or an inline style.
 *   .pg-scale: select-controls.css sets the app's select arrow and right padding with !important.
 *   .pg-dlabel .pg-dmark .tap: MarkDelivered sets min-height and padding inline.
 *   .pg-dlabel:has(.dateeditwrap): the label sets max-width inline.
 *   body.tl-dragging: the grabbing cursor must win over every cursor rule while a task is dragged.
 */
const IMPORTANT: Record<string, string[]> = {
  ".pg-scale": ["padding", "background-image", "background-repeat", "background-position", "background-size"],
  ".pg-dlabel .pg-dmark .tap": ["min-height", "padding"],
  ".pg-dlabel:has(.dateeditwrap)": ["max-width"],
  [DRAGGING]: ["cursor"],
};

describe("timeline.css", () => {
  it("(a) has one scope block and the drag cursor rule at the top, nothing else", () => {
    const top = root.nodes.filter((n) => n.type !== "comment").map((n) => (n.type === "rule" ? norm(n.selector) : `@${(n as AtRule).name}`));
    expect(top).toEqual([SCOPE, DRAGGING]);
  });

  it("(b) defines each selector once per @media/@container context", () => {
    const seen = new Map<string, number>();
    const twice: string[] = [];
    for (const { rule, ctx } of rules()) {
      if (norm(rule.selector) === SCOPE) continue;
      for (const s of splitList(rule.selector)) {
        const key = `${ctx}${norm(s.replace(/^&\s*/, ""))}`;
        const line = rule.source?.start?.line ?? 0;
        if (seen.has(key)) twice.push(`${key} (lines ${seen.get(key)} and ${line})`);
        else seen.set(key, line);
      }
    }
    expect(twice).toEqual([]);
  });

  it("(c) uses !important only where it must beat another stylesheet or an inline style", () => {
    const extra: string[] = [];
    root.walkDecls((d) => {
      if (!d.important) return;
      const sel = norm((d.parent as Rule).selector ?? "");
      if (!IMPORTANT[sel]?.includes(d.prop)) extra.push(`${sel} { ${d.prop} } line ${d.source?.start?.line}`);
    });
    expect(extra).toEqual([]);
  });

  it("(d) styles only classes the tab's markup sets", () => {
    const used: Map<string, string[]> = usedClasses();
    const pending = Object.keys(PENDING as Record<string, string>);
    if (pending.length) console.warn(`timeline.css keeps rules for classes the markup no longer sets (PENDING in classes.mjs): ${pending.join(", ")}`);
    const unused = new Set<string>();
    for (const { rule } of rules()) {
      const sel = rule.selector.replace(/url\([^)]*\)/g, "");
      for (const m of sel.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) if (!used.has(m[1]) && !pending.includes(m[1])) unused.add(`.${m[1]} (line ${rule.source?.start?.line})`);
    }
    expect([...unused]).toEqual([]);
  });

  it("(d) knows every shared component the tab imports (their markup may sit under .tlx)", () => {
    // If this fails, check whether the new component renders inside .tlx; if so add its file to SHARED in classes.mjs.
    expect(sharedImports()).toEqual(KNOWN_SHARED_IMPORTS);
  });
});
