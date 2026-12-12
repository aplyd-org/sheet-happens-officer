"use client";
// The Timeline's store: what the tracker's screens read from their store (configuration, the dataset, words, who may
// change what, edits with Undo, the side panel), here for one project of Tasks by aplyd. A change runs on the screen at
// once and is replayed on the server call for call (see lib/plan.ts); the server's answer then replaces the screen's copy.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, todayIST } from "@/components/api";
import * as E from "@/lib/timeline/mutate";
import { expectedFor, type Expected } from "@/lib/timeline/analysis";
import { CFG, CFG_ARG, DS_ARG, PLAN_OPS, buildDs, fitSpan, reindex, type Op, type PlanData, type TaskMeta } from "@/lib/timeline/calendar";
import type { Config, LevelDef, LevelRole, StatusDef } from "@/lib/timeline/types";
import type { Dataset, Project } from "@/lib/timeline/model";

// ───────────── the engine, recorded ─────────────

let REC: { ops: Op[]; cfg: unknown; ds: unknown } | null = null;
const wrap = (name: string, f: (...a: unknown[]) => unknown) => (...args: unknown[]) => {
  if (REC && PLAN_OPS.has(name)) REC.ops.push({ fn: name, args: args.map((a) => (a === REC!.cfg ? CFG_ARG : a === REC!.ds ? DS_ARG : structuredClone(a))) });
  return f(...args);
};
/** The tracker's mutate functions. Called inside an edit, each call is also recorded for the server. */
export const M = Object.fromEntries(Object.entries(E).map(([k, v]) => [k, typeof v === "function" ? wrap(k, v as (...a: unknown[]) => unknown) : v])) as typeof E;

// ───────────── per-person conveniences (open rows, the key) ─────────────

export function load<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
export function save(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private window: not remembered */ }
}
export function usePersist<T>(key: string, init: T): [T, (v: T) => void] {
  const { viewer } = useStore();
  const k = `sho.tl.${viewer.id}.${key}`;
  const [v, setV] = useState<T>(init);
  useEffect(() => { setV(load(k, init)); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect -- read once the page is in the browser
  return [v, (x: T) => { setV(x); save(k, x); }];
}

// ───────────── the store ─────────────

export type DrillSpec = { title: string; head?: ReactNode; ownTrail?: boolean; body: ReactNode; explain?: { meaning: string; method: string; limits?: string } };
type Role = { key: string; name: string; scope: "all" | "my_tasks"; readOnly?: boolean };

export type Store = {
  cfg: Config;
  ds: Dataset;
  an: { expected: Map<string, Expected> };
  t: (key: string, n?: number) => string;
  level: (r: LevelRole) => LevelDef;
  status: (r: LevelRole, key: string) => StatusDef | undefined;
  person: (id: string) => string;
  viewer: { id: string; role: string };
  role: Role;
  canEdit: (projectId: string) => boolean;
  mayEditPlan: (projectId: string) => boolean;
  moveMode: (projectId: string) => "track" | "plan";
  planMode: "track" | "plan";
  setPlanMode: (m: "track" | "plan") => void;
  publishedProject: (projectId: string) => Project | undefined;
  edit: (projectId: string | null, label: string | (() => string), fn: (d: Dataset) => void) => void;
  notice: (label: string) => void;
  lastEdit: { label: string; n: number; plain?: boolean } | null;
  drill: DrillSpec | null;
  drillDepth: number;
  drillTrail: string[];
  openDrill: (spec: DrillSpec | null) => void;
  pushDrill: (spec: DrillSpec) => void;
  backDrill: () => void;
  touch: (id: string) => void;
  /** Tasks by aplyd: the project's own facts about each task, and its task routes. */
  taskMeta: (id: string) => TaskMeta | undefined;
  taskCall: (method: string, path: string, body?: unknown) => Promise<{ ok: boolean; status: number; error?: string; data: Record<string, unknown> }>;
  reload: () => void;
  openTask: (id: string) => void;
};

const Ctx = createContext<Store | null>(null);
export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("Timeline store missing");
  return s;
}

const ROLE_EDIT: Role = { key: "project_manager", name: "Leader or Editor", scope: "all" };
const ROLE_VIEW: Role = { key: "viewer", name: "Viewer", scope: "all", readOnly: true };
const seedNow = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");
const DAY_CHANGED = "A new day has started since this page was opened. The plan is shown again as it is today: please make your change again.";
/** The words of a change, kept short enough for Undo and Activity (a long list of names ends "…"). */
const clip = (text: string) => (text.length > 300 ? `${text.slice(0, 299).trimEnd()}…` : text);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function TimelineStore({ data, setData, reload, openTask, onChanged, children }: {
  data: PlanData; setData: (d: PlanData) => void; reload: () => void; openTask: (id: string) => void; onChanged?: () => void; children: ReactNode;
}) {
  // Tasks by aplyd: a saved change here (a task ticked, moved to another day, put under a micro achievement, Undo) is
  // told to the page, so List, Board and the counts at the top (overdue, blocked) show it too.
  const changed = useRef(onChanged);
  useLayoutEffect(() => { changed.current = onChanged; }, [onChanged]);
  const cfg = CFG;
  const [planMode, setPlanMode] = useState<"track" | "plan">("track");
  // The mode a change is made in travels with it (the server settles the plan the same way).
  const planModeRef = useRef<"track" | "plan">("track");
  useLayoutEffect(() => { planModeRef.current = data.viewer.canEdit ? planMode : "track"; }, [planMode, data.viewer.canEdit]);
  const [lastEdit, setLastEdit] = useState<Store["lastEdit"]>(null);
  const [stack, setStack] = useState<DrillSpec[]>([]);
  const ds = useMemo(() => { const d = buildDs(cfg, data); fitSpan(d.projects[0], d.current); return d; }, [cfg, data]);
  // Label functions are read after a change: they see the dataset as it is now, not as it was drawn.
  const after = useRef<Dataset | null>(null);
  // The plan as last sent or saved: two quick changes build on each other before the screen draws again.
  const dataRef = useRef(data);
  useLayoutEffect(() => { dataRef.current = data; }, [data]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  // The plan version the server last confirmed. A change says which version it was made on; while changes are on their
  // way the next one is sent once the one before is answered, so it carries the version that answer gave.
  const version = useRef(data.version);
  const pending = useRef(0);
  useLayoutEffect(() => { if (!pending.current) version.current = data.version; }, [data]);
  const an = useMemo(() => ({ expected: expectedFor(cfg, ds, ds.projects[0], ds.current) }), [cfg, ds]);
  const notice = useCallback((label: string) => setLastEdit((l) => ({ label, n: (l?.n ?? 0) + 1, plain: true })), []);

  const edit = useCallback<Store["edit"]>((_projectId, label, fn) => {
    if (!dataRef.current.viewer.canEdit) return;
    const base = dataRef.current;
    // A page left open past midnight: this week, promises and fixed dates may differ today. Shown again first.
    if (base.today !== todayIST()) { notice(DAY_CHANGED); reload(); return; }
    const mode: "track" | "plan" = planModeRef.current;
    const local = buildDs(cfg, { today: base.today, people: base.people, project: structuredClone(base.project) });
    const p = local.projects[0];
    fitSpan(p, local.current);
    E.freezeOrder(p);
    const before = structuredClone(p);
    const seed = seedNow();
    E.seedIds(seed);
    REC = { ops: [], cfg, ds: local };
    let ops: Op[] = [];
    try {
      try { fn(local); ops = REC.ops; } finally { REC = null; }
      reindex(local);
      // The same settling step the server runs after every change (see E.settle), with the same seed for any new ids.
      if (ops.length) { E.settle(cfg, local, p.id, mode); reindex(local); }
    } finally { E.seedIds(null); }
    fitSpan(p, local.current);
    // A change that changed nothing (a blank rename, a drag back to the same week) adds no step and no message.
    if (!ops.length || same(before, p)) return;
    const next: PlanData = { ...base, project: p };
    dataRef.current = next;
    after.current = local;
    let text = "";
    try { text = typeof label === "function" ? label() : label; } finally { after.current = null; }
    setData(next);
    pending.current++;
    queue.current = queue.current.then(async () => {
      const r = await api<PlanData>("POST", `/api/projects/${p.id}/plan/edit`, { label: clip(text), seed, ops, version: version.current, mode });
      pending.current--;
      if (r.ok) { version.current = r.data.version; if (dataRef.current === next) setData(r.data); changed.current?.(); }
      else { notice(r.error ?? "That change was not saved."); reload(); }
    });
  }, [cfg, setData, notice, reload]);

  const taskCall = useCallback<Store["taskCall"]>(async (method, path, body) => {
    const r = await api<Record<string, unknown>>(method, path, body);
    if (!r.ok && r.data?.needsConfirm === undefined) notice(r.error ?? "That change was not saved.");
    reload();
    if (r.ok) changed.current?.();
    return r;
  }, [notice, reload]);

  // Undo from the message at the bottom of the screen: draw the plan again instead of reloading the page.
  useEffect(() => {
    const undone = (e: Event) => { e.preventDefault(); reload(); changed.current?.(); };
    window.addEventListener("sho:undone", undone);
    window.addEventListener("sho:task-added", reload);
    return () => { window.removeEventListener("sho:undone", undone); window.removeEventListener("sho:task-added", reload); };
  }, [reload]);

  const editable = data.viewer.canEdit;
  // Stable, and closing an already closed panel changes nothing (the panel closes itself on every new page).
  const openDrill = useCallback((spec: DrillSpec | null) => setStack((st) => (spec ? [spec] : st.length ? [] : st)), []);
  const pushDrill = useCallback((spec: DrillSpec) => setStack((st) => [...st, spec]), []);
  const backDrill = useCallback(() => setStack((st) => st.slice(0, -1)), []);
  const value = useMemo<Store>(() => ({
    cfg,
    get ds() { return after.current ?? ds; },
    an,
    // {name:role} / {plural:role} print a level's name from config (lower case); {Name:role} / {Plural:role} keep its capitals.
    t: (key, n) => (cfg.labels[n === 1 && cfg.labels[`${key}_one`] ? `${key}_one` : key] ?? `[${key}]`).replace(/\{(name|plural|Name|Plural):(\w+)\}/g, (_, kind: string, role: string) => {
      const l = cfg.levels.find((x) => x.role === role || x.key === role);
      const v = l ? (kind.toLowerCase() === "name" ? l.name : l.plural) : role;
      return kind[0] === kind[0].toUpperCase() ? v : v.toLowerCase();
    }),
    level: (r) => cfg.levels.find((l) => l.role === r) ?? { key: r, role: r, name: r, plural: r, showOnCeo: true, description: "", lasts: "", shapeName: "", shape: "none", parent: "" },
    status: (r, key) => cfg.statuses[r]?.find((x) => x.key === key),
    person: (id) => (after.current ?? ds).person.get(id)?.name ?? "—",
    viewer: { id: data.viewer.id, role: data.viewer.role },
    role: editable ? ROLE_EDIT : ROLE_VIEW,
    canEdit: () => editable,
    mayEditPlan: () => editable,
    moveMode: () => (editable && planMode === "plan" ? "plan" : "track"),
    planMode, setPlanMode,
    publishedProject: (id) => (after.current ?? ds).project.get(id),
    edit, notice, lastEdit,
    drill: stack[stack.length - 1] ?? null,
    drillDepth: stack.length,
    drillTrail: stack.map((x) => x.title),
    openDrill, pushDrill, backDrill,
    touch: () => {},
    taskMeta: (id) => dataRef.current.taskMeta[id],
    taskCall, reload, openTask,
  }), [cfg, ds, an, data.viewer.id, data.viewer.role, editable, planMode, edit, notice, lastEdit, stack, openDrill, pushDrill, backDrill, taskCall, reload, openTask]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Where the Timeline draws things on top of the page (row menus, colour swatches, the landing label): inside its styles. */
export function portalRoot(): HTMLElement {
  let el = document.getElementById("tl-portal");
  if (!el) { el = document.createElement("div"); el.id = "tl-portal"; el.className = "tlx-portal"; document.body.appendChild(el); }
  return el;
}
