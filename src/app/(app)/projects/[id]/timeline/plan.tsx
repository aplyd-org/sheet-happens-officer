'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HealthKey, LevelDef } from '@/lib/timeline/types';
import { carryCount, category, deliverableProgress, fill, microWeeksLate, weekOver, planView, weekOf, type ActivityRoll } from '@/lib/timeline/analysis';
import { WEEKDAYS, addDays, dayOfWeek, diffDays, lastWorkingDay, parse, range, short, workingDays } from '@/lib/timeline/dates';
import { fieldUsed } from '@/lib/timeline/fields';
import type { Micro, PlanItem, Project } from '@/lib/timeline/model';
import { M, portalRoot } from './store';
import type { MoveLimits } from '@/lib/timeline/mutate';
import { load, save, usePersist, useStore } from './store';
import { AddLine, EditText } from './edit';
import { ItemLink, OutcomeButtons, addedLabel, addBefore, barBefore, itemSpec, listWords, microMoveLabel, slipColor } from './panels';
import { bandColor, cssVar } from './ui';
import { DateEdit, DeliverableAdder, DeliverableLinks, DeliverablesLine, DeliverablesList, MarkDelivered, delivFlags, delivState } from './deliverables';
import { HoursButton, HoursNum, RowMenu, hoursSpec, RequiredAddBoxes, RequiredNote, TaskAddLine, TaskTickRow, missingRequired } from './fields';
import { KeyFold } from './fold';
import { useInTimeline } from './links';
import { microLocked, taskLocked } from '@/lib/timeline/lock';
import { createPortal } from 'react-dom';
import { useDismiss } from './dismiss';
import { layerOf, pickFacts } from '@/lib/timeline/facts';

type S = ReturnType<typeof useStore>;

/** Keep receiving the pointer while dragging; harmless if the browser refuses. */
function capture(el: Element, id: number) {
  try { (el as HTMLElement).setPointerCapture(id); } catch { /* not a live pointer */ }
}

/** Width of an element, kept up to date. */
/**
 * Tasks by aplyd: the plan does not scroll inside a box of its own. The page scrolls once, the plan and the tasks not in
 * it yet together; the months-and-weeks header stays pinned at the top of the window, and the plan still scrolls sideways
 * in time with the names held (the header follows it).
 */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((es) => setW(Math.floor(es[0].contentRect.width)));
    ro.observe(ref.current);
    setW(ref.current.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/**
 * Which rows are open on one project's plan, kept per person and per project.
 * ws = open workstream rows, ma = open micro achievement rows, earlier = workstreams showing their earlier weeks,
 * focus = the row opened last ([workstream, micro achievement?]) for the trail at the top.
 */
export type Outline = { ws: string[]; ma: string[]; earlier: string[]; focus: string[] };
const CLOSED: Outline = { ws: [], ma: [], earlier: [], focus: [] };

export function useOutline(projectId?: string) {
  const { viewer } = useStore();
  const key = `mat.ui.tl.open.${viewer.role}.${viewer.id}.${projectId ?? ''}`;
  // Which key the rows were loaded for: a level from the address is applied only once the saved rows have loaded.
  const [st, setSt] = useState<{ key: string; o: Outline }>({ key: '', o: CLOSED });
  useEffect(() => { setSt({ key, o: { ...CLOSED, ...load<Outline>(key, CLOSED) } }); }, [key]); // eslint-disable-line react-hooks/set-state-in-effect -- read once the page is in the browser
  const o = st.key === key ? st.o : CLOSED;
  const set = useCallback((f: Outline | ((x: Outline) => Outline)) => {
    setSt((cur) => { const base = cur.key === key ? cur.o : CLOSED; const next = typeof f === 'function' ? f(base) : f; save(key, next); return { key, o: next }; });
  }, [key]);
  return [o, set, st.key === key && !!projectId] as const;
}

/** The level a page is exactly at, or null when rows are open in a mix. */
export function levelOf(s: S, p: Project, o: Outline, hint?: Zoom): Zoom | null {
  const bars = barLevels(s);
  const ws = p.plan.items.filter((i) => bars.has(i.level)).map((i) => i.id);
  const open = ws.filter((id) => o.ws.includes(id));
  if (!open.length) return 'project';
  if (open.length < ws.length) return null;
  const ms = p.deliverables.flatMap((d) => d.micros).filter((m) => m.activityId && ws.includes(m.activityId));
  const mOpen = ms.filter((m) => o.ma.includes(m.id)).length;
  // With no micro achievements, "all open one step" and "all open to tasks" look the same: keep what was asked for.
  if (!ms.length) return hint === 'tasks' ? 'tasks' : 'weeks';
  return mOpen === 0 ? 'weeks' : mOpen === ms.length ? 'tasks' : null;
}

/** The open/close control on a row: a clear chevron with a generous hit area. */
export function Chevron({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
  return (
    <button className={`pg-arrow ${open ? 'open' : ''}`} aria-expanded={open} aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); onClick(); }}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  );
}

/** The micro achievements counted in one week's figure: promised for that week, or planned for it and not yet promised. */
/**
 * What a week holds. A coming week counts only what sits in it now (an item postponed away from it is no longer there);
 * this week and past weeks keep counting what was promised for them (that is history), except a promise postponed before
 * its week began, which was never that week's. So one open item is never counted twice.
 */
const weekItems = (ms: Micro[], w: number, cur: number) => ms.filter((m) => {
  if (w > cur) { const last = m.commitments[m.commitments.length - 1]; return last ? last.week === w && last.outcome !== 'dropped' : m.targetWeek === w; }
  return m.commitments.some((c) => c.week === w && c.outcome !== 'dropped' && !c.ahead) || (m.targetWeek === w && !m.commitments.length);
});

/** Width of a line of label text in the plan's label font. */
let measureCtx: CanvasRenderingContext2D | null = null;
function textW(text: string, weight: number) {
  if (typeof document === 'undefined') return text.length * 6.6;
  measureCtx = measureCtx ?? document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 6.6;
  measureCtx.font = `${weight} 12px ${getComputedStyle(document.body).fontFamily}`;
  return measureCtx.measureText(text).width;
}

const barLevels = (s: S) => new Set(s.cfg.levels.filter((l) => l.shape === 'bar').map((l) => l.key));

/** What a level button opens: workstreams closed, opened one step, or opened down to tasks. */
export function outlineFor(s: S, z: Zoom, p: Project, keep: Outline): Outline {
  const bars = barLevels(s);
  const ws = p.plan.items.filter((i) => bars.has(i.level)).map((i) => i.id);
  if (z === 'weeks') return { ...keep, ws, ma: [], focus: [] };
  if (z === 'tasks') return { ...keep, ws, ma: p.deliverables.flatMap((d) => d.micros).filter((m) => m.activityId).map((m) => m.id), focus: [] };
  return { ...keep, ws: [], ma: [], focus: [] };
}

export type Zoom = 'portfolio' | 'project' | 'weeks' | 'week' | 'tasks';
export const ZOOMS: Zoom[] = ['portfolio', 'project', 'weeks', 'week', 'tasks'];

/**
 * Build a timeline link. A level in the address wins on arrival: it opens or closes rows to exactly that level.
 * 'plan' means "this project as this person left it": the remembered open rows are kept (used for a mix, and for
 * links that only want to open a project or one of its rows).
 */
export type Addr = Zoom | 'plan';
export function planHref(z: Addr, opts: { p?: string; w?: number; a?: string; m?: string; pf?: string } = {}) {
  const q = new URLSearchParams({ z });
  // pf: one portfolio's projects on the all-projects timeline.
  if (opts.pf) q.set('pf', opts.pf);
  if (opts.p) q.set('p', opts.p);
  if (opts.w !== undefined) q.set('w', String(opts.w));
  if (opts.a) q.set('a', opts.a);
  if (opts.m) q.set('m', opts.m);
  return `/timeline?${q.toString()}`;
}




/**
 * Tasks by aplyd: how closely the plan is looked at. Months to set phases that run for months, Weeks (the tracker's own
 * view) for micro achievements, Days for tasks. Only the drawing changes: the plan is kept in weeks, as the tracker keeps it.
 */
export type Scale = 'days' | 'weeks' | 'months';
const ScaleCtx = createContext<{ scale: Scale; todayX: number | null; weeks: { start: string; end: string }[]; today: string }>({ scale: 'weeks', todayX: null, weeks: [], today: '' });
const monthOf = (weeks: { start: string }[], w: number) => weeks[Math.min(Math.max(0, w), weeks.length - 1)].start.slice(0, 7);

function Header({ s, first, last, colW, labelW, label }: { s: S; first: number; last: number; colW: number; labelW: number; label?: ReactNode }) {
  const { scale } = useContext(ScaleCtx);
  const { ds } = s;
  const months: { label: string; span: number; key: string }[] = [];
  for (let w = first; w <= last; w++) {
    const d0 = parse(ds.weeks[w].start);
    const m = (s.t('months_short').split(',')[d0.getMonth()] ?? '') + (d0.getMonth() === 0 || w === first ? ` ${d0.getFullYear()}` : '');
    const key = `${d0.getFullYear()}-${d0.getMonth()}`;
    const lastM = months[months.length - 1];
    if (lastM && lastM.key === key) lastM.span++;
    else months.push({ label: m, span: 1, key });
  }
  return (
    <div className="pg-head" style={{ gridTemplateColumns: `${labelW}px ${(last - first + 1) * colW}px` }}>
      {/* In Months a month is too narrow for its year: the years in view sit in the corner. */}
      <div className="pg-headlabel">{label ?? (scale === 'months' ? <span className="pg-years">{[...new Set([ds.weeks[first].start.slice(0, 4), ds.weeks[last].start.slice(0, 4)])].join('–')}</span> : null)}</div>
      <div>
        <div className="pg-months">{months.map((m, i) => {
          // A month gets a label only if it fits its own width: with the year, then without, else none.
          const room = m.span * colW - 8;
          const shortLabel = m.label.split(' ')[0];
          const text = m.label.length * 6.4 <= room ? m.label : shortLabel.length * 6.4 <= room ? shortLabel : '';
          return <div key={i} style={{ width: m.span * colW }} title={m.label}>{text}</div>;
        })}</div>
        {scale === 'days' && (
          // One column a day: its date; weekends shaded, today marked, each week's first day ruled.
          <div className="pg-weeks pg-days">
            {Array.from({ length: (last - first + 1) * 7 }, (_, i) => addDays(ds.weeks[first].start, i)).map((d, i) => {
              const wd = dayOfWeek(d);
              return <div key={d} style={{ width: colW / 7 }} className={`${d === ds.today ? 'now' : ''} ${wd === 0 || wd === 6 ? 'we' : ''} ${i % 7 === 0 ? 'wk' : ''}`}
                title={`${WEEKDAYS[wd]} ${short(d)}${d === ds.today ? ` · ${s.t('today')}` : ''}`}>{parse(d).getDate()}</div>;
            })}
          </div>
        )}
        {scale === 'weeks' && colW >= 22 && (
          <div className="pg-weeks">
            {Array.from({ length: last - first + 1 }, (_, i) => first + i).map((w) => (
              <div key={w} style={{ width: colW }} className={w === ds.current ? 'now' : ''} title={`${s.t('week_of')} ${range(ds.weeks[w].start, ds.weeks[w].end)}${w === ds.current ? ` · ${s.t('this_week')}` : ''}`}>{parse(ds.weeks[w].start).getDate()}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function GridLines({ first, last, colW, current }: { first: number; last: number; colW: number; current: number }) {
  const { scale, todayX, weeks } = useContext(ScaleCtx);
  const n = last - first + 1;
  let cols: ReactNode = null;
  if (scale === 'months' && weeks.length) {
    // A line where each month begins; this week still shaded.
    const starts = Array.from({ length: n }, (_, i) => first + i).filter((w, i) => i === 0 || monthOf(weeks, w) !== monthOf(weeks, w - 1));
    cols = <>
      {starts.map((w, i) => <div key={w} style={{ left: (w - first) * colW, width: ((starts[i + 1] ?? last + 1) - w) * colW }} />)}
      {current >= first && current <= last && <div className="now nob" style={{ left: (current - first) * colW, width: colW }} />}
    </>;
  } else if (scale === 'days') {
    // A faint line a day, a firm one where each week begins; weekends shaded.
    cols = Array.from({ length: n * 7 }, (_, i) => {
      const wd = (i + 1) % 7; // weeks start on Monday
      return <div key={i} style={{ left: (i * colW) / 7, width: colW / 7 }} className={`day ${i % 7 === 0 ? 'wk' : ''} ${wd === 0 || wd === 6 ? 'we' : ''} ${first + Math.floor(i / 7) === current ? 'now' : ''}`} />;
    });
  } else if (colW >= 14) cols = Array.from({ length: n }, (_, i) => <div key={i} style={{ left: i * colW, width: colW }} className={first + i === current ? 'now' : ''} />);
  return (
    <div className="pg-grid" aria-hidden>
      {cols}
      <div className="pg-today" style={{ left: todayX ?? (current - first) * colW + colW / 2 }} />
    </div>
  );
}

// held: why it stopped short of the pointer (said in the bottom message, never above the chart); clause: the same, as a
// short clause added to the move's message when it also moved.
type Drag = { kind: 'move' | 'start' | 'end' | 'draw'; itemId?: string; level?: string; from: number; startAt: number; endAt: number; moved: boolean; marker?: string; micro?: string; fixed?: boolean; sx?: number; dragged?: boolean; task?: string; date?: string; held?: string; clause?: string };

/** Pointing at a level's name shows what it means and how long it lasts, from its record in the configuration. */
/**
 * A phase's colours: a small row of swatches beside it, drawn on top of the page (as the row menus are). One click
 * sets the colour and closes it; Escape, a click elsewhere, a scroll or a resize close it.
 */
function PhasePicker({ anchorId, colors, current, label, onPick, onClose }: {
  anchorId: string; colors: { key: string; name: string; value: string }[]; current?: string; label: string; onPick: (key: string) => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = document.querySelector(`.pg-phase[data-id="${anchorId}"]`);
    if (!el) { onClose(); return; }
    const r = el.getBoundingClientRect();
    const h = 40, w = colors.length * 30 + 16;
    let top = r.bottom + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 4);
    setPos({ left: Math.min(Math.max(8, r.left), innerWidth - w - 8), top }); // eslint-disable-line react-hooks/set-state-in-effect -- placed beside its phase once drawn
  }, [anchorId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onScroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener('scroll', onScroll, true); window.addEventListener('resize', onClose);
    return () => { window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onClose); };
  }, [onClose]);
  useDismiss(true, onClose, ref);
  if (!pos) return null;
  return createPortal(
    <div ref={ref} className="pg-swatches" role="menu" aria-label={label} style={{ left: pos.left, top: pos.top }} onPointerDown={(e) => e.stopPropagation()}>
      {colors.map((c) => (
        <button key={c.key} role="menuitemradio" aria-checked={c.key === current} aria-label={c.name} title={c.name}
          className={`pg-swatch ${c.key === current ? 'on' : ''}`} style={{ background: c.value }} onClick={() => onPick(c.key)} />
      ))}
    </div>, portalRoot());
}

/** A person's initials, as a task row shows them (the full name on pointing). */
const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 3).toUpperCase();

/** Lines for items that may overlap in time: each goes on the first line where it overlaps nothing. */
function laneOf(list: { id: string; start: number | null; end: number | null }[]) {
  const out = new Map<string, number>();
  const ends: number[] = [];
  for (const it of [...list].filter((x) => x.start !== null && x.end !== null).sort((a, b) => a.start! - b.start! || a.end! - b.end!)) {
    let lane = ends.findIndex((e) => e < it.start!);
    if (lane < 0) { lane = ends.length; ends.push(it.end!); } else ends[lane] = it.end!;
    out.set(it.id, lane);
  }
  return out;
}

function levelTip(s: S, l: LevelDef) {
  return `${l.name}: ${l.description}${l.lasts ? ` ${s.t('lasts_word')}: ${l.lasts}` : ''}`;
}

/** The key: the names in order, each in its real shape and colour, then the marks. */
/** THE figure a week shows on a workstream's bar: done of planned ("2/3", "0/1" for a week to come); none when empty. The Key uses it too. */
export const weekFigure = (done: number, planned: number) => (planned ? `${done}/${planned}` : '');

export function PlanKey() {
  const s = useStore();
  const { t, cfg } = s;
  const green = bandColor('green', cfg);
  const promised = cfg.statuses.commitment.find((x) => x.category === 'planned')?.color ?? green;
  const slip = cfg.signals.find((x) => x.kind === 'deliverable_slip');
  const sample = (l: LevelDef) => {
    if (l.shape === 'band') return <span className="k-band" style={cssVar(cfg.phaseColors?.[0]?.value ?? green)} />;
    if (l.shape === 'bar') return <span className="k-bar" style={cssVar(green)} />;
    if (l.shape === 'marker') return <span className="k-dia" />;
    if (l.shape === 'week_item') return <span className="k-block" style={cssVar(promised)} />;
    if (l.shape === 'checklist') return <span className="k-check" />;
    return null;
  };
  return (
    <div className="pg-key small muted">
      <span className="k-head">{t('key_names')}</span>
      {cfg.levels.filter((l) => l.shape !== 'none').map((l, i) => (
        <span key={l.key} className="k-name" title={levelTip(s, l)}>{i > 0 && <span className="faint">›</span>} {sample(l)} <span className="k-word">{l.name}</span></span>
      ))}
      <span className="k-head">{t('key_marks')}</span>
      <span><span className="k-bar" style={cssVar(green)}><span className="k-fill" /></span> {t('key_done')}</span>
      {slip?.enabled && (
        // How days late are coloured, from the same record the rows and labels use (the check reads its limits here).
        <span className="k-late" data-op={slip.op} data-amber={slip.amber} data-red={slip.maxLevel === 'amber' ? '' : slip.red}>
          {/* With the lower limit at 0, anything late is coloured from its first day: say just that. */}
          {fill(t(slip.amber <= 0 ? (slip.maxLevel === 'amber' ? 'key_late_any_amber_only' : 'key_late_any') : slip.maxLevel === 'amber' ? 'key_late_amber_only' : 'key_late'), { amber: slip.amber, red: slip.red, unit: slip.unit })
            .split(/(\{amberName\}|\{redName\})/).map((part, i) => {
              const k = part === '{amberName}' ? 'amber' : part === '{redName}' ? 'red' : null;
              return k ? <b key={i} data-band={k} style={{ color: bandColor(k, cfg) }}>{(cfg.health.bands.find((b) => b.key === k)?.name ?? k).toLowerCase()}</b> : part;
            })}
        </span>
      )}
      <span><span className="k-dia done" /> {t('key_delivered')}</span>
      <span><span className="k-planned" /> {t('key_planned_outline')}</span>
      <span><span className="k-moved">↔</span> {t('key_moved_deliv')}</span>
      <span><span className="k-week" style={{ color: green }}>{weekFigure(2, 3)}</span> {t('key_week')}</span>
      <span><span className="k-week coming">{weekFigure(0, 1)}</span> {t('key_week_next')}</span>
      <span><span className="k-was">↷</span> {t('first_promised')}</span>
      <span><span className="k-dot" /> {t('key_task_due')}</span>
      <span className="k-head">{t('key_statuses')}</span>
      {/* Two answers (Done, Postpone): the internal "missed" status is never a choice, so it is not in the key. */}
      {cfg.statuses.commitment.filter((st) => st.category !== 'missed').map((st) => (
        <span key={st.key} title={st.description}><span className={`k-block ${st.category === 'draft' ? 'draft' : ''} ${st.category === 'done' ? 'done' : ''}`} style={cssVar(st.color)} /> {st.name}</span>
      ))}
    </div>
  );
}

/**
 * The project plan: phases as bands, workstreams as bars with deliverable markers. Each workstream opens in place
 * to its micro achievements (one block in one week each); each micro achievement opens to its tasks.
 */
export function PlanGrid({ projectId, fit = false, readOnly = false, compact = false, outline, setOutline }: {
  projectId: string; fit?: boolean; readOnly?: boolean; compact?: boolean;
  outline?: Outline; setOutline?: (f: Outline | ((x: Outline) => Outline)) => void;
}) {
  const s = useStore();
  const { cfg, ds, t, an } = s;
  const router = useRouter();
  const p = ds.project.get(projectId);
  const [wrapRef, wrapW] = useWidth<HTMLDivElement>();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const headRef = useRef<HTMLDivElement | null>(null);
  // Days, Weeks or Months: each person's own choice, kept (Weeks until they pick).
  const [scale, setScale] = usePersist<Scale>('scale', 'weeks');
  // Days opens at today: the plan is wider than the window there.
  useEffect(() => {
    if (scale !== 'days') return;
    const id = setTimeout(() => {
      const el = scrollRef.current, today = el?.querySelector<HTMLElement>('.pg-today');
      const label = el?.querySelector<HTMLElement>('.pg-label');
      if (el && today) el.scrollTo({ left: Math.max(0, today.offsetLeft - (el.clientWidth - (label?.offsetWidth ?? 0)) / 3) });
    }, 80);
    return () => clearTimeout(id);
  }, [scale, projectId]);
  const [drag, setDrag] = useState<Drag | null>(null);
  // Re-ordering in the left column: what is held (a micro achievement within its workstream, or a task), and where it would land.
  const [reorder, setReorder] = useState<{ kind: 'micro' | 'task'; id: string; group: string; y: number; target: { id: string; after: boolean } | { micro: string } | null } | null>(null);
  const dropCls = (id: string) => (reorder?.target && 'id' in reorder.target && reorder.target.id === id ? (reorder.target.after ? 'drop-below' : 'drop-above') : reorder?.target && 'micro' in reorder.target && reorder.target.micro === id ? 'drop-into' : '');
  // The phase whose colours are open.
  const [picker, setPicker] = useState<string | null>(null);
  // Tasks by aplyd: a phase whose name is cut short shows it in full above the phase while pointed at.
  const [phaseTipAt, setPhaseTipAt] = useState<{ id: string; left: number; right: number; top: number; bottom: number } | null>(null);
  // The selected phase (only its workstreams show; its actions open above the chart), and its name being changed.
  const [phaseSel, setPhaseSel] = useState<string | null>(null);
  const [phaseRename, setPhaseRename] = useState(false);
  const closePicker = useCallback(() => setPicker(null), []);
  // Where the pointer is while a box or a task's mark is dragged: the landing week or day shows beside it.
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  const [naming, setNaming] = useState<{ level: string; start: number; end: number } | null>(null);
  const [placing, setPlacing] = useState<{ activityId: string; date: string; week: number } | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [addAt, setAddAt] = useState<Record<string, number>>({});
  const [focusAdd, setFocusAdd] = useState<{ ws: string; n: number } | null>(null);
  const [hl, setHl] = useState<{ ws: string; week: number; n: number } | null>(null);
  const [lastCell, setLastCell] = useState<{ ws: string; week: number } | null>(null);
  const [justAdded, setJustAdded] = useState<Record<string, string[]>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [microBoxes, setMicroBoxes] = useState<Record<string, Record<string, string>>>({});
  const [microWrong, setMicroWrong] = useState<Record<string, string[]>>({});
  // Workstreams whose add box has text in it: the week choice appears only once typing starts.
  const [typing, setTyping] = useState<string[]>([]);
  // Micro achievements whose add-task box was asked for with "+ Task" (the selected row always has it).
  const [taskAdd, setTaskAdd] = useState<string[]>([]);
  const [localOutline, setLocalOutline] = useState<Outline>(CLOSED);
  const o = outline ?? localOutline;
  const setO = setOutline ?? ((f: Outline | ((x: Outline) => Outline)) => setLocalOutline(f));
  const trackRef = useRef<HTMLDivElement | null>(null);
  const justDragged = useRef(false);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // On the timeline: facts only (late once its planned end has passed, nothing pushed or forecast). Elsewhere: forecasts.
  const inTimeline = useInTimeline();
  const roll = useMemo(() => (p ? planView(cfg, ds, p, s.publishedProject(p.id), ds.current) : null), [cfg, ds, p, an, s.lastEdit, inTimeline]); // eslint-disable-line react-hooks/exhaustive-deps

  // eslint-disable-next-line react-hooks/rules-of-hooks
  useEffect(() => { if (hl) setTimeout(() => wrapRef.current?.querySelector('.pg-hl')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60); }, [hl]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page always opens in Track; Edit plan stays on until switched back or the page (or project) is left.
  const setPlanMode = s.setPlanMode;
  useEffect(() => { if (readOnly || compact) return; return () => setPlanMode('track'); }, [projectId, readOnly, compact, setPlanMode]);
  if (!p || !roll) return null;

  const bands = cfg.levels.filter((l) => l.shape === 'band');
  const bars = cfg.levels.filter((l) => l.shape === 'bar');
  const microLv = cfg.levels.find((l) => l.shape === 'week_item') ?? s.level('commitment');
  const taskLv = cfg.levels.find((l) => l.shape === 'checklist') ?? s.level('task');
  const onePeriod = !!microLv.onePeriod;
  const items = p.plan.items;
  const selPhase = phaseSel ? items.find((i) => i.id === phaseSel) ?? null : null;
  const barCount = items.filter((i) => bars.some((b) => b.key === i.level)).length;
  // Every week something sits in: bars and phases, micro achievements and deliverables (nothing is drawn off the chart).
  const weeksUsed = [...items.flatMap((x) => [x.start, x.end]), ...p.deliverables.flatMap((d) => [M.deliverableWeek(ds, d), ...d.micros.map((m) => weekOf(m))])]
    .filter((x): x is number => x !== null && x >= 0);
  // The first column stays put as the plan fills in: project start or this week, whichever is earlier.
  let first = Math.max(0, Math.min(p.startWeek, ds.current, ...weeksUsed) - 1);
  let last = Math.min(ds.weeks.length - 1, Math.max(p.endWeek, ds.current + 2, ...weeksUsed) + 3);
  if (!weeksUsed.length) last = Math.min(ds.weeks.length - 1, Math.max(last, first + 14));
  // Months: at least a year in view, from the first week of a month to the last week of one.
  const monthStart = (w: number) => { let i = w; while (i > 0 && monthOf(ds.weeks, i - 1) === monthOf(ds.weeks, w)) i--; return i; };
  const monthEnd = (w: number) => { let i = w; while (i < ds.weeks.length - 1 && monthOf(ds.weeks, i + 1) === monthOf(ds.weeks, w)) i++; return i; };
  if (scale === 'months' && !compact) { first = monthStart(first); last = monthEnd(Math.min(ds.weeks.length - 1, Math.max(last, first + 55))); }
  const n = last - first + 1;
  // Wider once rows are open, so a micro achievement keeps its name and one line of detail.
  const anyOpen = !compact && o.ws.some((id) => items.some((i) => i.id === id));
  const labelW = compact ? 150 : wrapW && wrapW < 700 ? 170 : anyOpen ? (wrapW >= 1300 ? 360 : wrapW >= 1100 ? 340 : 270) : wrapW >= 1100 ? 270 : 240;
  const avail = Math.max(0, (wrapW || 900) - labelW - 2);
  // Weeks: the tracker's own sizing. Months: the whole range fits. Days: room for a day's date in each day (it scrolls sideways).
  const colW = scale === 'months' && !compact ? Math.max(6, avail / n)
    : scale === 'days' && !compact ? Math.max(cfg.views.timeline.minColWidth, avail / n, 7 * 24)
    : Math.max(fit || compact ? 6 : cfg.views.timeline.minColWidth, avail / n);
  const width = Math.round(n * colW);
  const tall = !compact && barCount <= cfg.views.timeline.tallRowsUpTo;
  const rowH = compact ? 30 : tall ? 58 : 46;
  const x = (w: number) => (w - first) * colW;
  const weekOfDate = (iso: string) => { const i = ds.weeks.findIndex((wk) => wk.start <= iso && iso <= wk.end); return i < 0 ? first : i; };
  // Deliverable markers sit on the end of their week, on the bar's lower edge, clear of the week's number.
  const xDate = (iso: string) => ((diffDays(iso, ds.weeks[first].start) + 0.5) / 7) * colW;
  // In Days a diamond sits at the end of its own day.
  const xMarker = (iso: string) => (scale === 'days' ? ((diffDays(iso, ds.weeks[first].start) + 1) / 7) * colW - 1 : x(weekOfDate(iso) + 1) - 1);
  /**
   * Labels on one row never print over each other: each goes to the right of its diamond if it fits before the next
   * diamond, else to the left if it fits after the previous label; otherwise neighbours become one group with one
   * diamond, their number and one label.
   */
  const clusterDels = (list: typeof p.deliverables) => {
    // A delivered one sits where it was delivered (M.deliverableDay: the same day the bar is held to cover).
    const placed = list.map((d) => ({ d, left: drag?.marker === d.id && drag.moved ? x(drag.endAt + 1) - 1 : xMarker(M.deliverableDay(d)), st: delivState(s, d) })).sort((a, b) => a.left - b.left);
    // The width a label really takes: name, date, lateness, "+n more", link mark, rename mark and padding.
    const need = (it: (typeof placed)[number], extra = 0) => {
      const late = !it.st.delivered && it.st.late ? ` · ${fill(t('deliv_late', it.st.late), { n: it.st.late })}` : '';
      const rest = it.st.reopened ? ` · ${it.st.text}` : ` · ${short(it.st.delivered ? it.d.deliveredOn! : it.d.baseline)}${late}`;
      // With no rows below, the label also carries "no link yet" and, when due, "Mark delivered".
      const fl = delivFlags(s, it.d);
      const more = (fl.noLink ? textW(` · ${t('deliv_no_link_short')}`, 400) + (editable ? 50 : 0) : 0) + (editable && (fl.dueNow || fl.allDone) ? 120 : 0);
      return Math.ceil(textW(it.d.title, 600) + textW(rest, 400) + ((it.d.links ?? []).length ? 18 : 0) + 18 + more + (extra ? textW(` · ${fill(t('deliv_more'), { n: 9 })}`, 600) : 0));
    };
    const out: { items: typeof placed; rep: (typeof placed)[number]; side: 'right' | 'left' }[] = [];
    let used = -Infinity; // right edge of what is already drawn on this row
    for (let i = 0; i < placed.length; ) {
      // Diamonds within a few pixels of each other always share one diamond.
      const items = [placed[i]];
      let j = i + 1;
      while (j < placed.length && placed[j].left - placed[i].left < 24) items.push(placed[j++]);
      for (;;) {
        const rep = [...items].sort((a, b) => Number(a.st.delivered) - Number(b.st.delivered) || a.d.baseline.localeCompare(b.d.baseline))[0];
        const w2 = need(rep, items.length > 1 ? 60 : 0);
        const lo = Math.min(...items.map((x2) => x2.left)), hi = Math.max(...items.map((x2) => x2.left));
        const rightEnd = Math.min(placed[j] ? placed[j].left - 12 : Infinity, width);
        if (lo - used > 14 && hi + 12 + w2 <= rightEnd) { out.push({ items, rep, side: 'right' }); used = hi + 12 + w2; break; }
        if (lo - 12 - w2 >= Math.max(0, used + 6)) { out.push({ items, rep, side: 'left' }); used = hi + 10; break; }
        // Neither side has room: take in the next one and try again.
        if (j < placed.length) { items.push(placed[j++]); continue; }
        out.push({ items, rep, side: 'right' }); used = hi + 12 + w2; break;
      }
      i = j;
    }
    return out;
  };
  /** "3 of 5 done": a deliverable's micro achievements, for its chart label when the record shows it at a glance. */
  const dProg = (d: (typeof p.deliverables)[number]) => { const pr = deliverableProgress(cfg, d); return pr.totalN ? fill(t('deliv_progress'), { done: pr.doneN, n: pr.totalN }) : t('deliv_no_micros'); };
  /** Several deliverables sharing one diamond: open them as a list in the side panel (the column no longer lists them). */
  const openCluster = (ids: string[], date: string, wsName: string) => s.openDrill({ title: fill(t('deliv_cluster_title'), { date: short(date), name: wsName }), body: <DeliverablesList projectId={p.id} ids={ids} /> });
  const rowDelsOf = (wsId: string) => p.deliverables.filter((d) => d.activityId === wsId).sort((a, b) => a.baseline.localeCompare(b.baseline));
  // A week's last working day (from settings).
  /** A week's last working day (the engine's one rule, so a date on screen is the date that is saved). */
  const fridayOf = (w: number) => M.endOfWeek(ds, w);
  const notPast = (iso: string) => (iso < ds.today ? ds.today : iso);
  /** Start adding a deliverable: from a clicked week, that week's end; never a date already past. */
  const placeAt = (activityId: string, w: number) => setPlacing({ activityId, date: notPast(fridayOf(w)), week: w });
  const inCal = (w: number) => Math.min(ds.weeks.length - 1, Math.max(0, w));
  const weekAt = (clientX: number, el: HTMLElement) => inCal(first + Math.floor((clientX - el.getBoundingClientRect().left) / colW));
  const editable = !readOnly && s.canEdit(p.id);
  // Track or Edit plan: what a move means here now (Edit plan only for those allowed; it is never saved, see below).
  const mode = readOnly ? 'track' : s.moveMode(p.id);
  const mayPlan = !readOnly && !compact && s.mayEditPlan(p.id);
  const plan = mode === 'plan';
  // No agree step: whoever may edit the plan can always move it. Planned dates set themselves (see setItemWeeks).
  const canMove = editable;
  const canOpen = !compact;
  const kept = (k: HealthKey) => bandColor(k, cfg);
  const mcat = (m: Micro) => category(cfg, 'commitment', m.status);
  const tcat = (tk: { status: string }) => category(cfg, 'task', tk.status);
  /** Folded under "Earlier weeks": finished work (done or dropped) whose week is over. Open late work never is. */
  const inEarlier = (m: Micro) => weekOf(m) < ds.current && (mcat(m) === 'done' || mcat(m) === 'dropped');
  const mcolor = (m: Micro) => cfg.statuses.commitment.find((x2) => x2.key === m.status)?.color ?? 'var(--border-strong)';
  const allMicros = p.deliverables.flatMap((d) => d.micros);
  const hoursOn = cfg.fields.some((f) => f.level === 'task' && f.type === 'hours' && fieldUsed(cfg, p, f.key));

  const toggleWs = (id: string) => {
    if (clickTimer.current) { clearTimeout(clickTimer.current); clickTimer.current = null; }
    if (o.ws.includes(id)) { setJustAdded((x2) => { const n2 = { ...x2 }; delete n2[id]; return n2; }); if (hl?.ws === id) setHl(null); if (lastCell?.ws === id) setLastCell(null); if (placing?.activityId === id) setPlacing(null); }
    setO((c) => c.ws.includes(id)
      ? { ...c, ws: c.ws.filter((k) => k !== id), focus: c.focus[0] === id ? [] : c.focus }
      : { ...c, ws: [...c.ws, id], focus: [id] });
  };
  const toggleMa = (id: string, wsId: string) => setO((c) => c.ma.includes(id)
    ? { ...c, ma: c.ma.filter((k) => k !== id), focus: c.focus[1] === id ? [wsId] : c.focus }
    : { ...c, ma: [...c.ma, id], focus: [wsId, id] });
  const toggleEarlier = (id: string) => setO((c) => ({ ...c, earlier: c.earlier.includes(id) ? c.earlier.filter((k) => k !== id) : [...c.earlier, id] }));
  /** Clicking a week inside a bar: open the row and put the typing line on that week. */
  const addInWeek = (wsId: string, week: number) => {
    // A second click on the same week closes what the first opened.
    if (lastCell && lastCell.ws === wsId && lastCell.week === week && o.ws.includes(wsId)) { setLastCell(null); toggleWs(wsId); return; }
    setLastCell({ ws: wsId, week });
    const has = weekItems(allMicros.filter((m) => m.activityId === wsId), week, ds.current).length > 0;
    // A week with work: open its list, outlined; an empty week: put the typing line on it.
    setO((c) => ({ ...c, ws: c.ws.includes(wsId) ? c.ws : [...c.ws, wsId], focus: [wsId], earlier: week < ds.current && has && !c.earlier.includes(wsId) ? [...c.earlier, wsId] : c.earlier }));
    setAddAt((a) => ({ ...a, [wsId]: Math.max(week, ds.current) }));
    if (has) { setHl({ ws: wsId, week, n: Date.now() }); setFocusAdd(null); } else { setHl(null); setFocusAdd({ ws: wsId, n: Date.now() }); }
  };

  const down = (e: React.PointerEvent, d: Omit<Drag, 'moved'>) => {
    if (!canMove) return;
    e.stopPropagation();
    capture(e.currentTarget, e.pointerId);
    trackRef.current = (e.currentTarget as HTMLElement).closest('.pg-track') as HTMLDivElement;
    setDrag({ ...d, moved: false });
  };
  /** "Added: A, B and 3 more": the words for anything added, one name or many. */
  const addedMsg = (names: string[]) => fill(t('added_msg'), { names: listWords(t, names) });
  /**
   * Typed (or pasted) phases. With dates in the next columns they take those dates; otherwise each follows the last phase,
   * never before this week, as long as settings say.
   */
  const addPhases = (level: string, rws: string[][]) => {
    const len = Math.max(1, cfg.views.timeline.newPhaseWeeks);
    s.edit(p.id, addedMsg(rws.map((r) => r[0])), (dd) => {
      for (const r of rws) {
        const typed = M.typedWeeks(ds, r[1], r[2]);
        const pp = dd.project.get(p.id)!;
        const ends = pp.plan.items.filter((i) => i.level === level && i.end !== null).map((i) => i.end!);
        const a = typed.a ?? Math.max(ds.current, ends.length ? Math.max(...ends) + 1 : ds.current);
        M.addPlanItem(cfg, dd, p.id, level, r[0], a, typed.b ?? a + len - 1);
      }
    });
  };
  /** A phase drawn by dragging across the band, once named (saved once, however the name box closes). */
  const saveDrawnPhase = (name: string) => {
    const nm = naming;
    setNaming(null);
    if (!nm || !name.trim()) return;
    s.edit(p.id, addedMsg([name.trim()]), (dd) => { M.addPlanItem(cfg, dd, p.id, nm.level, name, nm.start, nm.end); });
  };
  /** A workstream's micro achievements in their saved order once someone re-orders them; until then by week, then name. */
  const sortRow = (list: Micro[]) => (list.some((x) => x.order !== undefined)
    ? [...list].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || weekOf(a) - weekOf(b) || a.title.localeCompare(b.title))
    : [...list].sort((a, b) => weekOf(a) - weekOf(b) || a.title.localeCompare(b.title)));
  /** Move one micro achievement up or down among its workstream's (the new sequence becomes the saved order). */
  const moveInRow = (m: Micro, by: -1 | 1) => {
    const ids = sortRow(allMicros.filter((x) => x.activityId === m.activityId)).map((x) => x.id);
    const i = ids.indexOf(m.id); const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    s.edit(p.id, `${m.title}: ${t(by < 0 ? 'move_up' : 'move_down')}`, (dd) => M.reorderMicros(dd, p.id, ids));
  };
  /** Can this person change this task (team members: their own)? */
  const mayTask = (k: { ownerId: string }) => !s.role.readOnly && (editable || (s.role.scope === 'my_tasks' && k.ownerId === s.viewer.id));
  /** A box dragged outside its workstream's bar stretches the bar (default), or stops at its edge (settings: lockRules.outsideBar). */
  /** Why a micro achievement cannot go to week w ('' = it can), from the engine's one rule (M.microWeeks). */
  const refuseWeek = (m: Micro, w: number) => {
    const r = M.microWeeks(cfg, ds, m);
    if (w < ds.current) return fill(t('stop_past_week'), { name: m.title });
    if (r.bar && w > r.hi) return fill(t('stop_after_bar'), { name: m.title, ws: r.bar.name, date: short(fridayOf(r.bar.end!)) });
    if (r.bar && w < r.lo) return fill(t('stop_before_bar'), { name: m.title, ws: r.bar.name, date: short(ds.weeks[r.bar.start!].start) });
    return '';
  };
  /** While dragging, a box only goes where it can stay (M.microWeeks). */
  const microRange = (m: Micro) => { const r = M.microWeeks(cfg, ds, m); return { lo: r.lo, hi: r.hi }; };
  /** A stop's reason, said once in the bottom message (without Undo) when it first happens during a drag. */
  const sayHeld = (d: Drag, held: string) => { if (held && held !== d.held) s.notice(held); return held; };
  /** A delay in weeks, coloured by the same lateness record: amber from the first week, red over its red limit in weeks. */
  const weeksColor = (n: number) => {
    const slip = cfg.signals.find((x) => x.kind === 'deliverable_slip');
    if (!slip || n < 1) return undefined;
    const redWeeks = slip.maxLevel === 'amber' ? Infinity : Math.ceil(slip.red / 5);
    return bandColor(n > redWeeks ? 'red' : 'amber', cfg);
  };
  // "N weeks later/earlier", and why a bar stops where it does (it covers what is promised, done or delivered on it).
  const shiftWords = (n: number) => fill(t(n > 0 ? 'shift_later' : 'shift_earlier', Math.abs(n)), { n: Math.abs(n) });
  const stopText = (it: PlanItem, side: 'lo' | 'hi', lim: MoveLimits) => {
    const why = side === 'lo' ? lim.loWhy : lim.hiWhy;
    const w = (side === 'lo' ? lim.lo : lim.hi) ?? ds.current;
    if (!why) return '';
    const whyText = why.kind === 'delivered' ? fill(t('stop_delivered'), { name: why.name }) : fill(t(why.kind === 'promised' ? 'stop_promised' : 'stop_done', why.n), { n: why.n });
    return fill(t(side === 'lo' ? 'stop_start' : 'stop_end'), { name: it.name, date: short(side === 'lo' ? ds.weeks[w].start : fridayOf(w)), why: whyText });
  };
  /** What held a bar, as one short clause for a message that also says what moved. */
  const heldClause = (side: 'lo' | 'hi', lim: MoveLimits) => {
    const why = side === 'lo' ? lim.loWhy : lim.hiWhy;
    const w = (side === 'lo' ? lim.lo : lim.hi) ?? ds.current;
    if (!why) return '';
    return why.kind === 'delivered' ? fill(t('held_delivered'), { name: why.name }) : fill(t(why.kind === 'promised' ? 'held_promised' : 'held_done'), { date: short(ds.weeks[w].start) });
  };
  const move = (e: React.PointerEvent) => {
    if (reorder) {
      // Where a held row would land: before or after the row under the pointer; a task may also land on another open micro achievement.
      const y = e.clientY;
      const rowsOf2 = reorder.kind === 'micro'
        ? [...document.querySelectorAll<HTMLElement>(`.pg-mrow[data-group="${reorder.group}"]:not([data-earlier])`)]
        : [...document.querySelectorAll<HTMLElement>(`.pg-trow[data-micro="${reorder.group}"]`)];
      const over = rowsOf2.find((r) => { const b = r.getBoundingClientRect(); return y >= b.top && y <= b.bottom; });
      let target: typeof reorder.target = null;
      if (over && over.dataset.id !== reorder.id) { const b = over.getBoundingClientRect(); target = { id: over.dataset.id!, after: y > b.top + b.height / 2 }; }
      if (!over && reorder.kind === 'task') {
        const mrow = [...document.querySelectorAll<HTMLElement>('.pg-mrow[data-open-target]')].find((r) => { const b = r.getBoundingClientRect(); return y >= b.top && y <= b.bottom && r.dataset.id !== reorder.group; });
        if (mrow) target = { micro: mrow.dataset.id! };
      }
      if (JSON.stringify(target) !== JSON.stringify(reorder.target)) setReorder({ ...reorder, target });
      return;
    }
    if (!drag || !trackRef.current) return;
    const d = drag;
    // A micro achievement's box lands on the week its centre ends in (so a drag of one column moves one week). It stops
    // where it can stay (this week on the left, the calendar's end on the right) and does not follow the pointer further.
    const mm0 = d.micro ? ds.micro.get(d.micro) : undefined;
    let w = drag.micro && drag.sx !== undefined ? inCal(drag.from + Math.round((e.clientX - drag.sx) / colW)) : weekAt(e.clientX, trackRef.current);
    let microHeld = '', microClause = '';
    if (mm0 && !d.fixed) {
      const r = microRange(mm0);
      const want = w;
      w = r.lo > r.hi ? d.from : Math.min(r.hi, Math.max(r.lo, w));
      if (want !== w) {
        microHeld = refuseWeek(mm0, want);
        const wsName = items.find((i) => i.id === mm0.activityId)?.name ?? '';
        microClause = want < ds.current ? t('held_earliest') : want < r.lo ? fill(t('held_bar_start'), { ws: wsName }) : microHeld ? fill(t('held_bar_end'), { ws: wsName }) : '';
      }
    }
    // A click and a drag are told apart by distance moved (so a refused drag never opens the panel).
    if (d.sx !== undefined && !d.dragged && Math.abs(e.clientX - d.sx) > 4) { setDrag({ ...d, dragged: true }); if (d.micro || d.task) setTip({ x: e.clientX, y: e.clientY }); return; }
    if (d.dragged && (d.micro || d.task)) setTip({ x: e.clientX, y: e.clientY });
    // A box moves only once it is dragged (a click that jitters by a pixel never moves it).
    if (d.micro && !d.dragged) return;
    if (d.micro && !d.fixed) { const held = sayHeld(d, microHeld); if (w !== d.endAt || held !== (d.held ?? '')) setDrag({ ...d, endAt: w, startAt: w, moved: true, held, clause: microClause }); return; }
    if (w === d.from && !d.moved) return;
    const dw = w - d.from;
    // A task's mark: to another day inside its micro achievement's week.
    if (d.task) {
      const hit = ds.task.get(d.task); const tr = trackRef.current;
      if (!hit || !tr) return;
      const px = e.clientX - tr.getBoundingClientRect().left;
      const day = addDays(ds.weeks[first].start, Math.round((px / colW) * 7 - 0.5));
      // Held to the days it may sit on (M.taskDays): its box's week, or once postponed anywhere from the week it was first
      // promised for to the week it is in now; working days only, never a day already past. It stops at the two ends.
      const wdays = M.taskDays(ds, hit.micro);
      if (!wdays.length) return;
      const date = wdays.reduce((a, b) => (Math.abs(diffDays(day, b)) < Math.abs(diffDays(day, a)) ? b : a));
      if (date !== d.date) setDrag({ ...d, date, moved: date !== hit.task.dueDate || d.moved, dragged: true });
      return;
    }
    const base = d.itemId ? items.find((i) => i.id === d.itemId) : undefined;
    if (d.fixed) return;
    if (d.marker || d.micro) { setDrag({ ...d, endAt: w, startAt: w, moved: true }); return; }
    // In Months, drawing a phase or a bar takes whole months.
    if (d.kind === 'draw') {
      const lo = Math.min(d.from, w), hi = Math.max(d.from, w);
      setDrag({ ...d, startAt: scale === 'months' ? monthStart(lo) : lo, endAt: scale === 'months' ? monthEnd(hi) : hi, moved: true });
      return;
    }
    if (base && base.start !== null && base.end !== null && (d.kind === 'move' || d.kind === 'start' || d.kind === 'end')) {
      const lim = M.moveLimits(cfg, ds, p.id, base.id);
      let side: 'lo' | 'hi' | null = null;
      let a = base.start, b = base.end;
      if (d.kind === 'move') {
        // The whole bar stays inside the calendar, and over what is promised, done or delivered on it.
        const want = Math.min(Math.max(dw, -base.start), ds.weeks.length - 1 - base.end);
        const shift = M.clampShift(want, base.start, base.end, lim);
        // Held: later is held by its first held week, earlier by its last.
        if (shift !== want) side = want > shift ? 'lo' : 'hi';
        a = base.start + shift; b = base.end + shift;
      } else if (d.kind === 'start') {
        // In Months, a stretched start or end lands on a month's first or last week.
        a = Math.min(scale === 'months' ? monthStart(w) : w, base.end);
        if (lim.lo !== null && a > lim.lo) { a = lim.lo; side = 'lo'; }
      } else {
        b = Math.max(scale === 'months' ? monthEnd(w) : w, base.start);
        if (lim.hi !== null && b < lim.hi) { b = lim.hi; side = 'hi'; }
      }
      const msg = side ? stopText(base, side, lim) : '';
      setDrag({ ...d, startAt: a, endAt: b, moved: true, held: sayHeld(d, msg), clause: side ? heldClause(side, lim) : '' });
      return;
    }
    setDrag({ ...d, moved: true });
  };
  /** The words after a move: what moved and by how much; once its dates are fixed, against the plan. */
  const barMoveMsg = (it: PlanItem, kind: Drag['kind'], a: number, b: number) => {
    if (it.start === null || it.end === null) return it.name;
    const fixed = M.itemFixed(cfg, ds, it) && !plan;
    const ps = fixed ? it.plannedStart ?? it.start : it.start;
    const pe = fixed ? it.plannedEnd ?? it.end : it.end;
    const n = kind === 'start' ? a - ps : kind === 'end' ? b - pe : a - ps;
    if (fixed && a === ps && b === pe) return fill(t('back_planned_msg'), { name: it.name });
    const key = kind === 'start' ? 'starts' : kind === 'end' ? 'ends' : 'moved';
    if (!n) return it.name;
    return fill(t(fixed ? `${key}_planned_msg` : `${key}_msg`), { name: it.name, shift: shiftWords(n) });
  };
  /** Tasks by aplyd: the words after a bar's first drawing (read once the change has run): its dates, and what it stretched to cover. */
  const drawnMsg = (id: string, a: number, b: number) => {
    const now = s.ds.project.get(p.id)?.plan.items.find((x) => x.id === id);
    if (!now || now.start === null || now.end === null) return '';
    const when = range(ds.weeks[now.start].start, fridayOf(now.end));
    if (now.start === a && now.end === b) return fill(t('ws_drawn_msg'), { name: now.name, range: when });
    const pp = s.ds.project.get(p.id)!;
    // Named when it is one micro achievement (else one deliverable); more than one is said in general words.
    const ms = pp.deliverables.flatMap((x) => x.micros).filter((m) => m.activityId === id && (weekOf(m) < a || weekOf(m) > b)).map((m) => m.title);
    const dls = pp.deliverables.filter((x) => x.activityId === id && (weekOfDate(x.baseline) < a || weekOfDate(x.baseline) > b)).map((x) => x.title);
    const what = ms.length === 1 ? ms[0] : !ms.length && dls.length === 1 ? dls[0] : t('ws_drawn_cover_many');
    return fill(t('ws_drawn_cover_msg'), { name: now.name, range: when, what });
  };
  const delivDateMsg = (id: string, to: string) => {
    const dl = ds.deliverable.get(id);
    if (!dl) return '';
    const fixed = M.deliverableFixed(cfg, ds, dl) && !plan;
    const n = Math.round(diffDays(to, dl.agreedDate ?? dl.baseline) / 7);
    return fixed && n ? fill(t('deliv_moved_planned_msg'), { name: dl.title, date: short(to), shift: shiftWords(n) }) : fill(t('deliv_moved_msg'), { name: dl.title, date: short(to) });
  };
  const delivMoveMsg = (id: string, week: number) => delivDateMsg(id, fridayOf(week));
  const up = () => {
    setTip(null);
    if (reorder) {
      const r = reorder; setReorder(null);
      if (!r.target) return;
      if (r.kind === 'micro') {
        const mm = ds.micro.get(r.id); if (!mm || !('id' in r.target)) return;
        const ids = sortRow(allMicros.filter((x) => x.activityId === r.group)).map((x) => x.id).filter((id) => id !== r.id);
        const at = ids.indexOf(r.target.id) + (r.target.after ? 1 : 0);
        ids.splice(at, 0, r.id);
        s.edit(p.id, fill(t('reordered_msg'), { name: mm.title }), (dd) => M.reorderMicros(dd, p.id, ids));
      } else {
        const hit = ds.task.get(r.id); if (!hit) return;
        if ('micro' in r.target) {
          const to = ds.micro.get(r.target.micro); if (!to) return;
          s.edit(p.id, to.activityId !== hit.micro.activityId
            ? fill(t('task_moved_to_ws'), { name: hit.task.title, to: to.title, ws: items.find((i) => i.id === to.activityId)?.name ?? '' })
            : fill(t('task_moved_to'), { name: hit.task.title, to: to.title }), (dd) => M.moveTaskTo(cfg, dd, r.id, to.id));
        } else {
          const ids = hit.micro.tasks.map((x) => x.id).filter((id) => id !== r.id);
          const at = ids.indexOf(r.target.id) + (r.target.after ? 1 : 0);
          ids.splice(at, 0, r.id);
          s.edit(p.id, fill(t('reordered_msg'), { name: hit.task.title }), (dd) => M.reorderTasks(dd, hit.micro.id, ids));
        }
      }
      return;
    }
    const d = drag;
    setDrag(null);
    if (!d) return;
    justDragged.current = d.moved;
    setTimeout(() => { justDragged.current = false; }, 0);
    if (d.task) {
      const hit = ds.task.get(d.task);
      if (hit && d.date && d.date !== hit.task.dueDate) s.edit(p.id, fill(t('now_due'), { name: hit.task.title, date: short(d.date) }), (dd) => M.setTaskDue(dd, d.task!, d.date!));
      else if (!d.dragged) { const sp = itemSpec(s, d.task); if (sp) s.openDrill(sp); }
      return;
    }
    if (d.micro) {
      const mm = ds.micro.get(d.micro);
      // A click opens it; a drag moves open work (or says why not). A drag never opens the panel.
      if (!d.dragged && !d.moved) { const sp = itemSpec(s, d.micro); if (sp) s.openDrill(sp); return; }
      if (!mm) return;
      // Every result is said in the bottom message: a move with Undo, a reason for a stop without.
      if (d.fixed) { if (editable) s.notice(t(mcat(mm) === 'dropped' ? 'dropped_line' : 'refuse_locked')); return; }
      if (!d.moved || d.endAt === weekOf(mm)) { if (d.held) s.notice(d.held); return; }
      const why = refuseWeek(mm, d.endAt);
      if (why) { s.notice(why); return; }
      // Outside its workstream's bar the bar stretches to cover it, in the same edit and the same Undo.
      const b0 = barBefore(s, mm);
      s.edit(p.id, () => microMoveLabel(s, mm, d.endAt, b0, d.held ? d.clause : ''), (dd) => M.moveMicroWeekStretch(cfg, dd, mm.id, d.endAt, mode));
      return;
    }
    if (d.marker) {
      if (d.moved && editable) s.edit(p.id, delivMoveMsg(d.marker, d.endAt), (dd) => M.moveDeliverable(cfg, dd, d.marker!, d.endAt, plan));
      else { const sp = itemSpec(s, d.marker); if (sp) s.openDrill(sp); }
      return;
    }
    if (!d.moved) {
      // A click (not a drag) on a phase selects it: only its workstreams show, and its actions open above the chart.
      if (d.kind === 'move' && d.itemId && bands.some((l) => l.key === items.find((i) => i.id === d.itemId)?.level)) togglePhase(d.itemId);
      return;
    }
    if (d.kind === 'draw' && d.level) setNaming({ level: d.level, start: d.startAt, end: d.endAt });
    else if (d.itemId) {
      const it = items.find((i) => i.id === d.itemId);
      if (!it) return;
      // Held by what is promised, done or delivered on it: the reason goes in the same bottom message.
      if (d.held && d.startAt === it.start && d.endAt === it.end) { s.notice(d.held); return; }
      const label = barMoveMsg(it, d.kind, d.startAt, d.endAt);
      // Tasks by aplyd: a first drawing says the dates it took, and what made it reach further than drawn.
      if (it.start === null || it.end === null) {
        const drawn = { a: d.startAt, b: d.endAt };
        s.edit(p.id, () => drawnMsg(it.id, drawn.a, drawn.b), (dd) => M.setItemWeeks(cfg, dd, p.id, d.itemId!, drawn.a, drawn.b, { mode: 'resize', plan }));
        return;
      }
      s.edit(p.id, d.held && d.clause ? `${label}, ${d.clause}` : label, (dd) => M.setItemWeeks(cfg, dd, p.id, d.itemId!, d.startAt, d.endAt, { mode: d.kind === 'move' ? 'move' : 'resize', plan }));
    }
  };
  const live = (it: PlanItem) => (drag && drag.itemId === it.id && drag.moved ? { start: drag.startAt, end: drag.endAt } : { start: it.start, end: it.end });
  /** Pick which phase a workstream is in, where phases overlap at its start ('' = open the choice again). */
  const pickPhase = (it: PlanItem, ph: PlanItem | null) => s.edit(p.id, ph ? fill(t('ws_phase_msg'), { name: it.name, phase: ph.name }) : fill(t('ws_phase_auto_msg'), { name: it.name }),
    (dd) => M.setItemPhase(cfg, dd, p.id, it.id, ph?.id ?? ''));
  /**
   * Tasks by aplyd: the rest of a workstream's ⋯ menu. Move up / Move down among the workstreams; which phase it is in,
   * only where phases overlap at its start (elsewhere its dates say it); Remove, refused with the reason (M.removeBlock).
   * Removing takes its drafts and undelivered deliverables with it; their open tasks go back to Not in the plan yet.
   * Undo brings it all back.
   */
  const wsMenu = (it: PlanItem, rows: PlanItem[]) => {
    const i = rows.findIndex((x) => x.id === it.id);
    const { phase, choices } = M.phaseOf(cfg, p, it);
    const out: { key: string; label: string; onClick: () => void; title?: string; head?: boolean }[] = [];
    if (i > 0) out.push({ key: 'up', label: `↑ ${t('move_up')}`, onClick: () => s.edit(p.id, fill(t('ws_moved_up_msg'), { name: it.name }), (dd) => M.movePlanItem(dd, p.id, it.id, -1)) });
    if (i >= 0 && i < rows.length - 1) out.push({ key: 'down', label: `↓ ${t('move_down')}`, onClick: () => s.edit(p.id, fill(t('ws_moved_down_msg'), { name: it.name }), (dd) => M.movePlanItem(dd, p.id, it.id, 1)) });
    if (choices.length > 1) {
      out.push({ key: 'ph-head', label: t('ws_phase_head'), onClick: () => {}, head: true });
      for (const ph of choices) out.push({ key: `ph-${ph.id}`, label: `${phase?.id === ph.id ? '✓' : '\u2003'} ${phaseTip(ph)}`, onClick: () => { if (phase?.id !== ph.id) pickPhase(it, ph); } });
    }
    out.push({ key: 'remove', label: `× ${t('remove')}`, onClick: () => {
      const block = M.removeBlock(cfg, ds, p.id, it.id);
      if (block) { s.notice(fill(t(`ws_remove_refused_${block}`), { name: it.name })); return; }
      const n = allMicros.filter((m) => m.activityId === it.id).reduce((k, m) => k + m.tasks.filter((x) => tcat(x) !== 'done').length, 0);
      s.edit(p.id, n ? fill(t('ws_removed_tasks', n), { name: it.name, n }) : fill(t('ws_removed_msg'), { name: it.name }), (dd) => M.deletePlanItem(cfg, dd, p.id, it.id));
    } });
    return out;
  };
  /** Select a phase (again = show all): only its workstreams show, and its actions open above the chart. */
  const togglePhase = (id: string) => { setPhaseSel((cur) => (cur === id ? null : id)); setPhaseRename(false); setPicker(null); };
  /** Is a workstream in the selected phase? Its phase by dates, or (phases overlapping, not picked yet) one it may be in. */
  const inSelected = (it: PlanItem) => {
    if (!phaseSel) return true;
    const { phase, choices } = M.phaseOf(cfg, p, it);
    return phase ? phase.id === phaseSel : choices.some((x) => x.id === phaseSel);
  };
  const rowsOf = (level: string) => items.filter((i) => i.level === level);
  /** A phase is a coloured period: pointed at, its name and dates (it carries no status). */
  const phaseTip = (ph: PlanItem) => (ph.start !== null && ph.end !== null ? `${ph.name} · ${range(ds.weeks[ph.start].start, fridayOf(ph.end))}` : ph.name);
  const grid = { gridTemplateColumns: `${labelW}px ${width}px` };
  const emptyTrack = (extra?: ReactNode) => <div className="pg-track" style={{ width }}><GridLines first={first} last={last} colW={colW} current={ds.current} />{extra}</div>;
  const weekName = (w: number) => (w === ds.current ? t('this_week') : w === ds.current + 1 ? t('next_week_short') : `${t('week_cell')} ${short(ds.weeks[w].start)}`);

  /** One micro achievement: its row, and its tasks underneath when opened. */
  const microRows = (m: Micro, wsId: string) => {
    const wk = weekOf(m);
    const isOpen = o.ma.includes(m.id);
    const c = m.commitments.find((k) => k.week === wk);
    // The latest week it was promised for, up to this week: its answer shows and can be changed (postponed ones too).
    const answerWeek = m.commitments.filter((k) => k.week <= ds.current).map((k) => k.week).pop();
    const marking = answerWeek !== undefined;
    const draft = mcat(m) === 'draft' && !m.commitments.length;
    // Postponed = not done in a week with a later promise after it (a plain "Not done" is not a postponement).
    const carried = m.commitments.filter((k) => k.outcome === 'missed' && m.commitments.some((x) => x.week > k.week)).length;
    // Dropped work shows no "was here" mark: it reads Dropped and nothing else.
    const was = mcat(m) === 'dropped' ? [] : m.commitments.filter((k) => k.week !== wk && k.outcome === 'missed' && m.commitments.some((x) => x.week > k.week)).map((k) => k.week);
    const at = drag?.micro === m.id && drag.moved ? drag.endAt : wk;
    // The buttons sit beside the block: to its right when there is room, else to its left, never over it.
    const roomRight = width - (x(at + 1) + 8);
    const outW = roomRight >= 240 ? Math.min(440, roomRight - 4) : Math.min(440, Math.max(0, x(at) - 10));
    const outLeft = roomRight >= 240 ? x(at + 1) + 8 : Math.max(0, x(at) - 6 - outW);
    const done = m.tasks.filter((k) => category(cfg, 'task', k.status) === 'done').length;
    const isDone = mcat(m) === 'done';
    const mLockedRow = microLocked(cfg, m);
    // Its delay, in whole weeks, as a fact (microWeeksLate): counted from the week it was first promised for, and only once
    // that week is over (from the Monday after; inside its week, weekend included, no delay). Done after that week:
    // "done N weeks late" (plain); not done: "N weeks late" (amber from the first week, red over the red limit in weeks,
    // from the same settings record); on time, not yet due, never promised or dropped: nothing.
    const firstWk = m.commitments.length ? Math.min(...m.commitments.map((k) => k.week)) : null;
    const firstFri = firstWk !== null ? lastWorkingDay(ds.weeks[firstWk].start) : null;
    const mWeeks = microWeeksLate(cfg, ds, m);
    const mLateText = !mWeeks ? '' : fill(t(isDone ? (mWeeks === 1 ? 'done_weeks_late_one' : 'done_weeks_late') : (mWeeks === 1 ? 'weeks_late_one' : 'weeks_late')), { n: mWeeks });
    const mLateCol = isDone || !mWeeks ? undefined : weeksColor(mWeeks);
    const mLateTip = firstFri && firstWk !== null ? [fill(t('first_promised_week'), { week: short(ds.weeks[firstWk].start) }),
      ...(isDone && mWeeks && m.achievedWeek !== null ? [fill(t('done_in_week'), { week: short(ds.weeks[m.achievedWeek].start) })]
        : !isDone && mWeeks && workingDays(ds.today, firstFri) > 0 ? [fill(t('late_since'), { n: workingDays(ds.today, firstFri), day: `${WEEKDAYS[dayOfWeek(firstFri)].slice(0, 3)} ${short(firstFri)}` })] : [])].join(' · ') : '';
    // Its tasks late now (past their due day and not done), whether or not it is late itself.
    const lateTasks = m.tasks.filter((k) => category(cfg, 'task', k.status) !== 'done' && workingDays(ds.today, k.dueDate) > 0);
    const lateTasksDays = Math.max(0, ...lateTasks.map((k) => workingDays(ds.today, k.dueDate)));
    const lateTasksText = lateTasks.length ? fill(t('late_count'), { n: lateTasks.length }) : '';
    // Delay first, then tasks done, then the owner's initials (full name on pointing). The rest waits for pointing.
    const mf = pickFacts(cfg, 'micro', [
      { key: 'late', text: mLateText, node: <span className="pg-mlate" style={mLateCol ? { color: mLateCol, fontWeight: 600 } : undefined}>{mLateText}</span> },
      { key: 'reopened', text: m.reopened && !isDone ? t('reopened_word') : '', node: <span style={{ color: bandColor('amber', cfg), fontWeight: 600 }}>{t('reopened_word')}</span> },
      // The task count stays on this line, open or closed: there is no heading line over the tasks.
      { key: 'tasks', text: m.tasks.length ? fill(t('tasks_done'), { done, n: m.tasks.length }) : '' },
      { key: 'late_tasks', text: lateTasksText, node: <span className="pg-mlatetasks" title={fill(t('late_count_tip'), { n: lateTasks.length })} style={{ color: slipColor(cfg, lateTasksDays) ?? bandColor('amber', cfg), fontWeight: 600 }}>{lateTasksText}</span> },
      { key: 'owner', text: s.person(m.ownerId), node: <span className="pg-mown" title={s.person(m.ownerId)}>{initialsOf(s.person(m.ownerId))}</span> },
      { key: 'deliverable', text: rowDelsOf(wsId).length > 1 ? `${t('counts_toward')} ${ds.deliverable.get(m.deliverableId)?.title ?? ''}` : '' },
      { key: 'postponed', text: carried ? t('postponed_times').replace('{n}', String(carried)) : '', node: <span style={{ color: bandColor('amber', cfg) }}>{t('postponed_times').replace('{n}', String(carried))}</span> },
    ]);
    // The row keeps only "⋯": Reopen (finished items), "+ Task" and Hours live in it, so no hidden control takes the name's room.
    // No "Hours…" on the timeline (the plan is only drawn there); the project page keeps it.
    const mHoursSpec = hoursOn && !inTimeline && m.tasks.length > 0 && layerOf(cfg, 'micro', 'hours') !== 'off' ? hoursSpec(s, m.tasks, p, m.title) : null;
    const openForTask = () => { if (!isOpen) toggleMa(m.id, wsId); setTaskAdd((x2) => (x2.includes(m.id) ? x2 : [...x2, m.id])); };
    const firstWeek = m.commitments[0]?.week;
    const postponedTip = carried && firstWeek !== undefined ? fill(t('postponed_tip', carried), { week: short(ds.weeks[firstWeek].start), n: carried }) : '';
    return (
      <div key={m.id} className="pg-mblock">
        <div data-id={m.id} data-group={wsId} {...(inEarlier(m) ? { 'data-earlier': '1' } : {})} {...(!mLockedRow ? { 'data-open-target': '1' } : {})}
          className={`pg-row pg-mrow ${hl && hl.ws === wsId && weekItems([m], hl.week, ds.current).length ? 'pg-hl' : ''} ${o.focus[1] === m.id ? 'sel' : ''} ${dropCls(m.id)}`} style={{ ...grid, minHeight: 44 }}>
          <div className="pg-label pg-ind1">
            <div className="row" style={{ gap: 5, flexWrap: 'nowrap' }}>
              <Chevron open={isOpen} label={`${isOpen ? t('close_row') : t('open_row')}: ${m.title}`} onClick={() => toggleMa(m.id, wsId)} />
              <span className="pg-dot" style={{ background: mcolor(m) }} title={s.status('commitment', m.status)?.name} />
              {editable && !mLockedRow && <span className="pg-grip hov" title={t('drag_to_reorder')} aria-label={t('drag_to_reorder')}
                onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); capture(e.currentTarget, e.pointerId); setReorder({ kind: 'micro', id: m.id, group: wsId, y: e.clientY, target: null }); }}>⋮⋮</span>}
              <ItemLink id={m.id} className="pg-mname">{m.title}</ItemLink>
              {editable && <span className="right hov"><RowMenu items={mLockedRow ? [
                // Locked (done or dropped): the one way back, Reopen. Nothing else changes until then.
                { label: `↺ ${t('reopen')}`, title: t('reopen_to_add_tip'),
                  onClick: () => { s.edit(p.id, `${t('reopen')}: ${m.title}`, (dd) => (mcat(m) === 'dropped' ? M.undropMicro(cfg, dd, m.id) : M.reopenMicro(cfg, dd, m.id))); if (isDone) openForTask(); } },
              ] : [
                { label: fill(t('add_task_open'), {}), onClick: openForTask },
                // Open rows move up or down among their workstream's (the order is saved).
                ...(sortRow(allMicros.filter((x) => x.activityId === wsId))[0]?.id !== m.id ? [{ label: `↑ ${t('move_up')}`, onClick: () => moveInRow(m, -1) }] : []),
                ...(sortRow(allMicros.filter((x) => x.activityId === wsId)).slice(-1)[0]?.id !== m.id ? [{ label: `↓ ${t('move_down')}`, onClick: () => moveInRow(m, 1) }] : []),
                ...(mHoursSpec ? [{ label: `${t('hours_btn')}…`, title: mHoursSpec.sentence, onClick: () => s.openDrill(mHoursSpec) }] : []),
                // A promise for a coming week has no answer yet; it can still be postponed, and reads as postponed.
                ...(!isDone && wk > ds.current && c?.outcome === 'pending' ? [{ label: `↷ ${t('postpone')}`, title: t('postpone_next'),
                  onClick: () => s.edit(p.id, () => fill(t('postponed_msg'), { name: m.title, week: short(ds.weeks[ds.micro.get(m.id)?.commitments.find((x) => x.outcome === 'pending')?.week ?? wk + 1]?.start ?? '') }), (dd) => M.setOutcome(cfg, dd, m.id, wk, 'postpone')) }] : []),
                // Which deliverable it counts toward, when the row has more than one: a choice that appears when asked.
                ...(rowDelsOf(wsId).length > 1 ? rowDelsOf(wsId).map((d) => ({ label: `◆ ${t('counts_toward')} ${d.title}${d.id === m.deliverableId ? ' ✓' : ''}`, disabled: d.id === m.deliverableId,
                  onClick: () => s.edit(p.id, `${m.title}: ${t('counts_toward')} ${d.title}`, (dd) => M.setMicroDeliverable(dd, m.id, d.id)) })) : []),
                // No dead items: a draft is removed; a promised one is dropped (kept on record as Dropped).
                ...(draft ? [{ label: `× ${t('remove')}`, onClick: () => s.edit(p.id, `${t('remove')}: ${m.title}`, (dd) => M.removeMicro(cfg, dd, m.id)) }]
                  : !isDone && mcat(m) !== 'dropped' ? [{ label: `× ${t('drop')}`, title: t('drop_tip'), onClick: () => s.edit(p.id, fill(t('dropped_msg'), { name: m.title }), (dd) => M.dropMicro(cfg, dd, m.id)) }] : []),
              ]} /></span>}
            </div>
            <div className="small faint pg-sub" title={[s.person(m.ownerId), mLateTip, ...mf.hover].filter(Boolean).join(' · ')}>
              {mf.glance.map((f, i) => <Fragment key={f.key}>{i > 0 && ' · '}{(f.node as ReactNode) ?? f.text}</Fragment>)}
              {hoursOn && m.tasks.length > 0 && layerOf(cfg, 'micro', 'hours') === 'glance' && <> · <HoursNum tasks={m.tasks} project={p} title={m.title} short /></>}
            </div>
          </div>
          <div className="pg-track" style={{ width }}>
            <GridLines first={first} last={last} colW={colW} current={ds.current} />
            {m.reopened && m.reopened.week !== wk && (
              <span className="pg-was reopened" style={{ left: x(m.reopened.week) + 2, width: colW - 4 }}
                title={fill(t('reopened_mark'), { week: short(ds.weeks[m.reopened.week].start), on: short(m.reopened.on) })}>↺</span>
            )}
            {was.map((w) => <span key={w} className="pg-was" style={{ left: x(w) + 2, width: colW - 4 }} title={postponedTip || `${t('first_promised')} · ${range(ds.weeks[w].start, ds.weeks[w].end)}`}>↷</span>)}
            <span className={`pg-block ${draft ? 'draft' : ''} ${mcat(m) === 'done' ? 'done' : ''} ${editable && !mLockedRow ? 'movable' : ''} ${editable && mLockedRow ? 'locked' : ''}`}
              data-id={m.id}
              style={{ left: x(at) + 2, width: colW - 4, ...cssVar(mcolor(m)) }}
              title={`${m.title} · ${range(ds.weeks[wk].start, ds.weeks[wk].end)} · ${s.status('commitment', m.status)?.name ?? ''}${editable && mLockedRow ? ` · ${t(mcat(m) === 'dropped' ? 'reopen_to_change' : 'refuse_locked')}` : ''}`}
              onPointerDown={(e) => {
                e.stopPropagation();
                trackRef.current = e.currentTarget.parentElement as HTMLDivElement;
                // Open work moves whole, week to week (a micro achievement never covers two weeks); done work does not.
                capture(e.currentTarget, e.pointerId);
                const w = weekAt(e.clientX, trackRef.current);
                setDrag({ kind: 'move', micro: m.id, from: w, startAt: w, endAt: w, moved: false, fixed: !(editable && !mLockedRow), sx: e.clientX });
              }} />
            {marking && <div className={`pg-outcome ${isDone ? 'quiet' : ''} ${roomRight >= 240 ? '' : 'onleft'}`} style={{ marginLeft: outLeft, width: outW }}><OutcomeButtons microId={m.id} week={answerWeek!} /></div>}
          </div>
        </div>
        {isOpen && (
          <>
            {/* No heading line over the tasks: the count stays on the row's own line; Reopen, "+ Task" and Hours are in ⋯. */}
            {m.tasks.map((k) => (
              <div key={k.id} data-id={k.id} data-micro={m.id} className={`pg-row pg-trow ${dropCls(k.id)}`} style={grid}>
                <div className="pg-label pg-ind2">
                  {/* Open tasks re-order by their grip (and can be dropped on another open micro achievement); done ones do not move. */}
                  {mayTask(k) && !taskLocked(cfg, k, m) && <span className="pg-grip hov" title={t('drag_to_reorder')} aria-label={t('drag_to_reorder')}
                    onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); capture(e.currentTarget, e.pointerId); setReorder({ kind: 'task', id: k.id, group: m.id, y: e.clientY, target: null }); }}>⋮⋮</span>}
                  <TaskTickRow taskId={k.id} />
                </div>
                {/* A done task's dot sits on the day it was done (it stays there when its micro achievement moves); an open one on its due day. */}
                {(() => {
                  const kDone = category(cfg, 'task', k.status) === 'done';
                  const at = drag?.task === k.id && drag.date ? drag.date : kDone && k.doneOn ? k.doneOn : k.dueDate;
                  const canDrag = !taskLocked(cfg, k, m) && mayTask(k);
                  const wk = ds.weeks.findIndex((w) => w.start <= at && at <= w.end);
                  const tip = kDone ? (k.doneOn ? fill(t('task_done_dot'), { task: k.title, due: short(k.dueDate), done: short(k.doneOn) }) : fill(t('task_done_dot_nodate'), { task: k.title, due: short(k.dueDate) }))
                    : fill(t('task_due_dot'), { task: k.title, date: short(k.dueDate) });
                  // The mark carries the task's own state, never its micro achievement's colour: done in the done colour,
                  // late in the late colour (by its days late), otherwise the plain open colour.
                  const kLateDays = kDone ? 0 : Math.max(0, workingDays(ds.today, k.dueDate));
                  const kColor = kDone ? (cfg.statuses.task.find((x2) => x2.category === 'done')?.color ?? kept('green'))
                    : kLateDays > 0 ? (slipColor(cfg, kLateDays) ?? kept('amber')) : 'var(--text-3)';
                  return emptyTrack(<span className={`pg-taskdot ${kDone ? 'done' : ''} ${kLateDays > 0 ? 'late' : ''} ${canDrag ? 'movable' : ''}`} data-week={wk} data-task={k.id} style={{ left: Math.max(x(first), xDate(at)) - 3, ...cssVar(kColor) }}
                    title={canDrag ? tip : kDone ? `${tip} · ${t('task_locked_line')}` : tip}
                    onPointerDown={canDrag ? (e) => { e.stopPropagation(); trackRef.current = (e.currentTarget as HTMLElement).closest('.pg-track') as HTMLDivElement; capture(e.currentTarget, e.pointerId); setDrag({ kind: 'move', task: k.id, from: 0, startAt: 0, endAt: 0, moved: false, sx: e.clientX, date: k.dueDate }); } : undefined} />);
                })()}
              </div>
            ))}
            {/* The add-task box takes a row only when asked for ("+ Task" in ⋯) or on the selected row: no empty row at rest. */}
            {editable && !isDone && (o.focus[1] === m.id || taskAdd.includes(m.id)) && (
              <div className="pg-row pg-trow" style={grid}>
                <div className="pg-label pg-ind2">
                  <TaskAddLine microId={m.id} autoFocus={taskAdd.includes(m.id)} onLeave={() => setTaskAdd((x2) => x2.filter((k) => k !== m.id))} />
                </div>
                {emptyTrack()}
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  /** Everything under an open workstream: earlier weeks folded, micro achievements in week order, and a typing line. */
  const openRows = (it: PlanItem) => {
    const ms = sortRow(allMicros.filter((m) => m.activityId === it.id));
    // Earlier weeks hold finished work only (done or dropped). Open work whose week is over stays with the open rows,
    // late, with Done and Postpone on its row.
    const earlier = ms.filter((m) => inEarlier(m));
    const now = ms.filter((m) => !inEarlier(m));
    const showEarlier = o.earlier.includes(it.id);
    const earlierDone = earlier.filter((m) => mcat(m) === 'done');
    const afterPostpone = earlierDone.filter((m) => carryCount(m, weekOf(m)) > 0).length;
    const earlierOther = earlier.length - earlierDone.length;
    // "Earlier weeks · 6 done": what was done after being postponed waits for pointing.
    const earlierText = t('earlier_weeks').replace('{done}', String(earlierDone.length))
      + (earlierOther ? t('earlier_dropped').replace('{n}', String(earlierOther)) : '');
    const earlierTip = afterPostpone ? `${earlierText}: ${fill(t('earlier_postponed_tip'), { n: afterPostpone })}` : undefined;
    // Default week: this week when the bar covers it; the bar's first week when it has not started.
    const notStarted = it.start !== null && it.start > ds.current;
    const week = addAt[it.id] ?? (notStarted ? it.start! : ds.current);
    const lastWeek = Math.min(ds.weeks.length - 1, Math.max(it.end ?? ds.current, ds.current) + 4, last);
    const choices = Array.from({ length: Math.max(1, lastWeek - ds.current + 1) }, (_, i) => ds.current + i);
    // Every open workstream ends with its add box, finished ones included (no "+ Add more work" step).
    const showLine = editable;
    const boxes = microBoxes[it.id] ?? {};
    const wrong = microWrong[it.id] ?? [];
    const addMicros = (rws: string[][]) => {
      const miss = missingRequired(s, 'commitment', p, boxes);
      if (miss.length) { setMicroWrong((x2) => ({ ...x2, [it.id]: miss })); return false; }
      const ownerF = cfg.fields.find((f) => f.level === 'commitment' && f.builtin === 'owner');
      const owner = ownerF && boxes[ownerF.key] ? s.person(boxes[ownerF.key]) : undefined;
      // Fields that are not built in are kept on the micro achievement as values.
      const values = Object.fromEntries(Object.entries(boxes).filter(([k, v2]) => v2 && !cfg.fields.find((f) => f.key === k)?.builtin));
      const before = new Set(allMicros.map((m) => m.id));
      // The words are read once the change is made: what was added, a deliverable made to hold it, a bar that stretched.
      const was = addBefore(s, p.id, it.id);
      s.edit(p.id, () => addedLabel(s, was, rws.map((r) => r[0])), (dd) => { for (const r of rws) M.addMicroInCell(cfg, dd, p.id, it.id, week, r[0], r[1] ?? owner, values); });
      const added = (ds.project.get(p.id)?.deliverables.flatMap((d) => d.micros) ?? []).filter((m) => !before.has(m.id)).map((m) => m.id);
      setJustAdded((x2) => ({ ...x2, [it.id]: [...(x2[it.id] ?? []), ...added] }));
      setMicroWrong((x2) => ({ ...x2, [it.id]: [] }));
      setMicroBoxes((x2) => ({ ...x2, [it.id]: {} }));
      return true;
    };
    // Deliverables live on the chart only (the diamonds on the workstream's own row); the column lists micro achievements,
    // with no heading line above them.
    return (
      <>
        {earlier.length > 0 && (
          <div className="pg-row pg-fold" style={grid} data-fold={it.id}>
            <div className="pg-label pg-ind1 small row" style={{ gap: 4, flexWrap: 'nowrap' }}>
              <Chevron open={showEarlier} label={`${showEarlier ? t('close_row') : t('open_row')}: ${earlierText}`} onClick={() => toggleEarlier(it.id)} />
              <button className="linkbtn small" style={{ textAlign: 'left' }} aria-expanded={showEarlier} title={earlierTip} onClick={() => toggleEarlier(it.id)}>{earlierText}</button>
            </div>
            {emptyTrack(<span className="pg-foldspan" style={{ left: x(Math.max(first, Math.min(...earlier.map(weekOf)))), width: Math.max(colW, x(ds.current) - x(Math.max(first, Math.min(...earlier.map(weekOf))))) }} />)}
          </div>
        )}
        {/* What was just typed stays directly above the line it was typed on until the row is closed. */}
        {(showEarlier ? ms : now).filter((m) => !(justAdded[it.id] ?? []).includes(m.id)).map((m) => microRows(m, it.id))}
        {(justAdded[it.id] ?? []).map((id) => ds.micro.get(id)).filter((m): m is Micro => !!m && m.activityId === it.id).map((m) => microRows(m, it.id))}
        {/* The add box closes every open workstream, finished or not. */}
        {showLine && (
          <div className="pg-row pg-addmicro" style={grid}>
            <div className="pg-label pg-ind1">
              <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                <AddMicroLine focusSignal={focusAdd?.ws === it.id ? focusAdd.n : 0} onFocused={() => setFocusAdd(null)} placeholder={t('add_in_week')} onAdd={addMicros}
                  onText={(has) => setTyping((x2) => (has ? (x2.includes(it.id) ? x2 : [...x2, it.id]) : x2.filter((k) => k !== it.id)))} />
                <RequiredAddBoxes level="commitment" project={p} values={boxes} wrong={wrong} onChange={(v) => setMicroBoxes((x2) => ({ ...x2, [it.id]: v }))} />
              </div>
              <RequiredNote level="commitment" project={p} wrong={wrong} />
              {typing.includes(it.id) && <div className="small faint row" style={{ gap: 4, marginTop: 3, flexWrap: 'nowrap' }}>
                {t('lands_in')}
                <select className="select sm" value={week} aria-label={t('lands_in')} onChange={(e) => setAddAt((a2) => ({ ...a2, [it.id]: Number(e.target.value) }))}>
                  {choices.map((w) => <option key={w} value={w}>{weekName(w)}</option>)}
                </select>
                <span title={t(M.promisedOnAdd(ds, week) ? 'lands_promised_why' : 'lands_draft_why')}>· {t(M.promisedOnAdd(ds, week) ? 'lands_promised' : 'lands_draft')}</span>
              </div>}
            </div>
            {emptyTrack(typing.includes(it.id) || addAt[it.id] !== undefined ? <span className="pg-landing" style={{ left: x(week) + 1, width: colW - 2 }} /> : undefined)}
          </div>
        )}
      </>
    );
  };

  const showTodayBtn = width > avail + 4;
  const showDelivLine = layerOf(cfg, 'project', 'deliverables') === 'glance' && p.deliverables.length > 0;
  return (
    <ScaleCtx.Provider value={{ scale: compact ? 'weeks' : scale, todayX: scale === 'days' && !compact ? xDate(ds.today) : null, weeks: ds.weeks, today: ds.today }}>
    <div ref={wrapRef} className={`plangrid ${compact ? 'compact' : ''}`} data-week-end={ds.weeks[ds.current].end} data-first={first} data-colw={colW} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { setDrag(null); setTip(null); }}
      onPointerDownCapture={(e) => {
        // On a touch screen there is no pointing: tapping a row selects it, which shows its controls.
        if (e.pointerType !== 'touch') return;
        const row = (e.target as HTMLElement).closest('.pg-row');
        wrapRef.current?.querySelectorAll('.pg-row.tsel').forEach((r2) => { if (r2 !== row) r2.classList.remove('tsel'); });
        row?.classList.add('tsel');
      }}>
      {picker && (() => {
        const ph = items.find((i) => i.id === picker);
        if (!ph) return null;
        return <PhasePicker anchorId={picker} colors={cfg.phaseColors ?? []} current={M.phaseColorOf(cfg, p, ph)?.key} label={fill(t('phase_color_pick'), { name: ph.name })}
          onClose={closePicker}
          onPick={(k) => {
            setPicker(null);
            const c = cfg.phaseColors.find((x) => x.key === k);
            s.edit(p.id, fill(t('phase_color_msg'), { name: ph.name, color: (c?.name ?? k).toLowerCase() }), (dd) => M.setPhaseColor(cfg, dd, p.id, ph.id, k));
          }} />;
      })()}
      {/* Kept short on purpose: the deliverables line and "Today" when scrolled sideways. With neither there is no band at all.
          Why a drag stopped is said in the bottom message, never here. */}
      {!readOnly && (
        <div className="pg-toolbar">
          {/* Track | Edit plan: only for those who may use Edit plan. Coloured while Edit plan is on, so nobody edits by accident. */}
          {mayPlan && (
            <span className={`pg-mode ${plan ? 'editing' : ''}`} role="group" aria-label={`${t('plan_mode_track')} | ${t('plan_mode_edit')}`}>
              <button className={`seg ${plan ? '' : 'on'}`} aria-pressed={!plan} title={t('plan_mode_track_tip')} onClick={() => s.setPlanMode('track')}>{t('plan_mode_track')}</button>
              <button className={`seg ${plan ? 'on' : ''}`} aria-pressed={plan} title={t('plan_mode_edit_tip')} onClick={() => s.setPlanMode('plan')}>{t('plan_mode_edit')}</button>
            </span>
          )}
          {!compact && (
            <select className="pg-scale" value={scale} aria-label={t('scale_label')} title={t('scale_tip')} onChange={(e) => setScale(e.target.value as Scale)}>
              <option value="days">{t('scale_days')}</option>
              <option value="weeks">{t('scale_weeks')}</option>
              <option value="months">{t('scale_months')}</option>
            </select>
          )}
          {showTodayBtn && <button className="btn sm" title={t('today_why')} onClick={() => { const el = scrollRef.current; if (el) el.scrollTo({ left: Math.max(0, x(ds.current) - (el.clientWidth - labelW) / 3), behavior: 'smooth' }); }}>{t('today')}</button>}
          {showDelivLine && <span className="right row wrap" style={{ gap: 12 }}><DeliverablesLine projectId={p.id} /></span>}
        </div>
      )}
      {selPhase && (
        <div className="pg-phasebar" role="region" aria-label={selPhase.name}>
          <span className="pg-phasedot" style={cssVar(M.phaseColorOf(cfg, p, selPhase)?.value ?? 'var(--border-strong)')} />
          {phaseRename && canMove
            ? <input autoFocus className="pg-phasename-edit" defaultValue={selPhase.name} aria-label={t('phase_rename')} maxLength={cfg.views.timeline.nameMax}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = selPhase.name; e.currentTarget.blur(); } }}
                onBlur={(e) => { const nm = e.currentTarget.value.trim(); setPhaseRename(false); if (nm && nm !== selPhase.name) s.edit(p.id, fill(t('renamed_msg'), { old: selPhase.name, new: nm }), (dd) => M.renamePlanItem(dd, p.id, selPhase.id, nm)); }} />
            : <span>{fill(t('phase_showing'), { name: phaseTip(selPhase) })}</span>}
          {canMove && !phaseRename && <>
            <button className="linkbtn" onClick={() => setPhaseRename(true)}>{t('phase_rename')}</button>
            {(cfg.phaseColors ?? []).length > 0 && <button className="linkbtn" onClick={() => setPicker(picker ? null : selPhase.id)}>{t('phase_colour')}</button>}
            <button className="linkbtn" onClick={() => { setPhaseSel(null); s.edit(p.id, fill(t('phase_removed_msg'), { name: selPhase.name }), (dd) => M.deletePlanItem(cfg, dd, p.id, selPhase.id)); }}>{t('remove')}</button>
          </>}
          <button className="linkbtn right" onClick={() => togglePhase(selPhase.id)}>{t('phase_show_all')}</button>
        </div>
      )}
      <div className="pg-headwrap" ref={headRef}>
        <div style={{ width: labelW + width }}><Header s={s} first={first} last={last} colW={colW} labelW={labelW} /></div>
      </div>
      <div className="pg-scroll" ref={scrollRef} onScroll={(e) => { if (headRef.current) headRef.current.scrollLeft = e.currentTarget.scrollLeft; }}>
        <div style={{ width: labelW + width }}>
          {/* An empty plan offers the templates from settings, in one line; gone once anything is drawn or one is picked. */}
          {editable && !compact && !p.plan.items.length && !p.deliverables.length && cfg.templates.length > 0 && (
            <div className="pg-row pg-startfrom" style={{ ...grid, minHeight: 36 }}>
              <div className="pg-label" />
              <div className="pg-track small" style={{ width }}>
                <span className="pg-startline" title={t('start_from_tip')}>{t('start_from')}{' '}
                  {cfg.templates.map((tp, i) => <Fragment key={tp.key}>{i > 0 && ' · '}<button className="linkbtn small" onClick={() => s.edit(p.id, `${t('start_from')} ${tp.name}`, (dd) => M.applyTemplate(cfg, dd, p.id, tp.key))}>{tp.name}</button></Fragment>)}
                </span>
              </div>
            </div>
          )}

          {bands.map((lv) => {
            // Phases may run side by side: each takes the first line where it overlaps nothing (during a drag too).
            // All in sequence = one line, as before; the band grows by a line while two overlap.
            const lanes = laneOf(rowsOf(lv.key).map((it) => ({ id: it.id, ...live(it) })));
            const nLanes = Math.max(1, ...[...lanes.values()].map((l) => l + 1));
            const laneH = compact ? 28 : 48;
            const bandH = nLanes === 1 ? (compact ? 28 : 60) : nLanes * laneH + 12;
            return (
            <div key={lv.key} className="pg-row pg-band" data-lanes={nLanes} style={{ ...grid, minHeight: bandH }}>
              <div className="pg-label small muted"><span title={levelTip(s, lv)}>{lv.plural}</span>
                {canMove && !compact && <AddLine placeholder={t('add_phase')} onAdd={(rws) => addPhases(lv.key, rws)} />}
              </div>
              <div className="pg-track" style={{ width }}
                onPointerDown={(e) => { if (!canMove) return; const w = weekAt(e.clientX, e.currentTarget); trackRef.current = e.currentTarget; capture(e.currentTarget, e.pointerId); setDrag({ kind: 'draw', level: lv.key, from: w, startAt: w, endAt: w, moved: false }); }}>
                <GridLines first={first} last={last} colW={colW} current={ds.current} />
                {rowsOf(lv.key).map((it) => {
                  const v = live(it);
                  if (v.start === null || v.end === null) return null;
                  const color = M.phaseColorOf(cfg, p, it);
                  const track = () => trackRef.current;
                  return (
                    // Its own colour. Clicked: selected (only its workstreams show; its actions open above the chart).
                    // Dragged: moved; its two edges stretch it. Pointed at: its name and dates.
                    <div key={it.id} className={`pg-phase ${phaseSel === it.id ? 'on' : ''}`} data-id={it.id} data-lane={lanes.get(it.id) ?? 0} data-color={color?.key ?? ''}
                      role="button" tabIndex={0} aria-pressed={phaseSel === it.id} aria-label={`${phaseTip(it)}. ${t('phase_click_tip')}`}
                      style={{ left: x(v.start), width: (v.end - v.start + 1) * colW, ...(nLanes > 1 ? { top: 6 + (lanes.get(it.id) ?? 0) * laneH, bottom: 'auto', height: laneH - 8 } : {}), ...cssVar(color?.value ?? 'var(--border-strong)') }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePhase(it.id); } }}
                      onClick={() => { if (!canMove) togglePhase(it.id); }}
                      onMouseEnter={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPhaseTipAt({ id: it.id, left: r.left, right: r.right, top: r.top, bottom: r.bottom }); }}
                      onMouseLeave={() => setPhaseTipAt(null)}
                      onPointerDown={(e) => { setPhaseTipAt(null); trackRef.current = e.currentTarget.parentElement as HTMLDivElement; down(e, { kind: 'move', itemId: it.id, from: weekAt(e.clientX, track()!), startAt: v.start!, endAt: v.end! }); }}>
                      {canMove && <span className="pg-handle l" onPointerDown={(e) => { trackRef.current = e.currentTarget.closest('.pg-track') as HTMLDivElement; down(e, { kind: 'start', itemId: it.id, from: weekAt(e.clientX, track()!), startAt: v.start!, endAt: v.end! }); }} />}
                      <span className="pg-name">{it.name}</span>
                      {canMove && <span className="pg-handle r" onPointerDown={(e) => { trackRef.current = e.currentTarget.closest('.pg-track') as HTMLDivElement; down(e, { kind: 'end', itemId: it.id, from: weekAt(e.clientX, track()!), startAt: v.start!, endAt: v.end! }); }} />}
                    </div>
                  );
                })}
                {drag?.kind === 'draw' && drag.level === lv.key && drag.moved && <div className="pg-phase ghost" style={{ left: x(drag.startAt), width: (drag.endAt - drag.startAt + 1) * colW }} />}
                {/* No phase yet: the band says it can be drawn on. */}
                {canMove && !rowsOf(lv.key).length && !naming && !(drag?.kind === 'draw' && drag.level === lv.key) && <span className="pg-bandhint">{t('phase_band_hint')}</span>}
                {naming?.level === lv.key && (
                  // Enter (or leaving the box) saves once; Escape empties it first, so nothing is added.
                  <input autoFocus className="pg-namer" style={{ left: x(naming.start), width: (naming.end - naming.start + 1) * colW }} placeholder={t('new_phase')} maxLength={cfg.views.timeline.nameMax}
                    onPointerDown={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = ''; e.currentTarget.blur(); }
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    onBlur={(e) => saveDrawnPhase(e.currentTarget.value)} />
                )}
              </div>
            </div>
            );
          })}

          <div className="pg-body">
            {bars.map((lv) => {
              const rows = rowsOf(lv.key).filter(inSelected);
              return (
                <div key={lv.key}>
                  <div className="pg-row pg-grouphead pg-colhead" style={grid}>
                    <div className="pg-label small"><b title={levelTip(s, lv)}>{lv.plural}</b></div>
                    {emptyTrack()}
                  </div>
                  {rows.map((it) => {
                    const v = live(it);
                    const r: ActivityRoll | undefined = roll.activities.get(it.id);
                    const col = r && (r.band === 'red' || r.band === 'amber') ? bandColor(r.band, cfg) : r?.band === 'green' ? bandColor('green', cfg) : 'var(--accent)';
                    // Coloured only when the row's own lateness crosses the warning limit; otherwise plain words.
                    // Colour means late now: only an unfinished, late row is amber or red; "finished N days late" stays plain.
                    const lateCol = r && (r.band === 'red' || r.band === 'amber') ? bandColor(r.band, cfg) : undefined;
                    const dels = p.deliverables.filter((d) => d.activityId === it.id);
                    const others = items.filter((o2) => o2.level === it.level && o2.id !== it.id);
                    const ms = allMicros.filter((m) => m.activityId === it.id);
                    const isOpen = canOpen && o.ws.includes(it.id);
                    const status = !r ? ''
                      : r.late > 0 && r.fill < 1 ? `${r.late} ${r.late === 1 ? t('day_late_word') : t('days_late_word')}`
                      : r.fill >= 1 && r.total > 0 && r.ownLate > 0 ? t(r.ownLate === 1 ? 'finished_late_one' : 'finished_late').replace('{n}', String(r.ownLate))
                      // Tasks by aplyd: no "N weeks earlier/later than planned" under the name; a moved bar's planned dates
                      // still show as its faint outline, with the shift on pointing.
                      : '';
                    // Counts of micro achievements, so the number equals the list the row opens to.
                    // Tasks by aplyd: says what is counted (micro achievements, never tasks).
                    const doneText = r && r.totalN > 0 ? fill(t('ws_progress', r.totalN), { done: r.doneN, n: r.totalN }) : '';
                    // One fact under the name, picked by the workstream record: what needs attention first, else progress.
                    // There is no heading line under an open row, so the count stays here open or closed.
                    const facts = pickFacts(cfg, 'workstream', [
                      { key: 'status', text: status, node: <span style={lateCol ? { color: lateCol, fontWeight: 600 } : undefined}>{status}</span> },
                      { key: 'progress', text: doneText },
                      { key: 'dropped', text: r?.droppedN ? t('dropped_count').replace('{n}', String(r.droppedN)) : '' },
                    ]);
                    // Hours, on opening: a quiet button beside ⋯ (no heading line carries it).
                    const wHours = isOpen && hoursOn && ms.some((m) => m.tasks.length) && layerOf(cfg, 'workstream', 'hours') === 'open';
                    // The number of days late this row's own line prints, if any (a deliverable's label does not repeat it).
                    const wsLateShown = r && facts.glance.some((f) => f.key === 'status') && r.late > 0 && r.fill < 1 ? r.late : null;
                    const tip = [doneText, status, r?.droppedN ? t('dropped_count').replace('{n}', String(r.droppedN)) : ''].filter(Boolean).join(' · ');
                    return (
                      <div key={it.id} className="pg-wblock">
                        <div data-ws={it.id} className={`pg-row ${isOpen ? 'pg-open' : ''} ${o.focus.length === 1 && o.focus[0] === it.id ? 'sel' : ''}`} style={{ ...grid, minHeight: rowH }}>
                          <div className="pg-label">
                            <div className="row" style={{ gap: 4, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                              {canOpen && <Chevron open={isOpen} label={`${isOpen ? t('close_row') : t('open_row')}: ${it.name}`} onClick={() => toggleWs(it.id)} />}
                              {editable ? <EditText className="title" value={it.name} onSave={(nm) => s.edit(p.id, nm, (dd) => M.renamePlanItem(dd, p.id, it.id, nm))} /> : <b>{it.name}</b>}
                              {wHours && <span className="right hov"><HoursButton tasks={ms.flatMap((m) => m.tasks)} project={p} title={it.name} /></span>}
                              {editable && (
                                <span className={`${wHours ? '' : 'right'} hov`}><RowMenu label={`${t('row_menu')}: ${it.name}`} items={[
                                  { label: `◇ ${t('add_deliverable_short')}`, onClick: () => setPlacing({ activityId: it.id, date: notPast(fridayOf(v.end ?? ds.current)), week: v.end ?? ds.current }) },
                                  // Tasks by aplyd: order, phase link and remove (basics the tracker had no button for).
                                  ...wsMenu(it, rows),
                                ]} /></span>
                              )}
                            </div>
                            {!compact && (
                              <div className="small faint pg-sub" title={tip}>
                                {facts.glance.map((f, i) => <Fragment key={f.key}>{i > 0 && ' · '}{(f.node as ReactNode) ?? f.text}</Fragment>)}
                                {hoursOn && layerOf(cfg, 'workstream', 'hours') === 'glance' && <> · <HoursNum tasks={ms.flatMap((m) => m.tasks)} project={p} title={it.name} short /></>}
                              </div>
                            )}
                            {/* Phases overlap where it starts: asked once which one it is in (elsewhere its dates say it). */}
                            {(() => {
                              const { phase, choices } = M.phaseOf(cfg, p, it);
                              if (phase || choices.length < 2) return null;
                              const list = listWords(t, choices.map((c) => c.name));
                              return (
                                <div className="small pg-phaseask" title={fill(t('ws_phase_ask_tip'), { list })}>
                                  {canMove ? <>{t('ws_phase_ask')}{' '}{choices.map((c, k) => <Fragment key={c.id}>{k > 0 && ' · '}<button className="linkbtn" onClick={() => pickPhase(it, c)}>{c.name}</button></Fragment>)}</> : fill(t('ws_phase_ask_view'), { list })}
                                </div>
                              );
                            })()}
                          </div>
                          <div className="pg-track" style={{ width }}
                            onPointerDown={(e) => {
                              if (!canMove || v.start !== null) return;
                              const w = weekAt(e.clientX, e.currentTarget); trackRef.current = e.currentTarget; capture(e.currentTarget, e.pointerId);
                              setDrag({ kind: 'draw', itemId: it.id, from: w, startAt: w, endAt: w, moved: false });
                            }}
                            onDoubleClick={(e) => { if (!canMove) return; placeAt(it.id, weekAt(e.clientX, e.currentTarget)); }}>
                            <GridLines first={first} last={last} colW={colW} current={ds.current} />
                            {v.start === null && canMove && !drag && <span className="pg-drawhint small faint">{t('draw_bar_hint')}</span>}
                            {drag?.kind === 'draw' && drag.itemId === it.id && drag.moved && <div className="pg-bar ghost" style={{ left: x(drag.startAt), width: (drag.endAt - drag.startAt + 1) * colW }} />}
                            {v.start !== null && v.end !== null && (
                              <>
                                {it.plannedStart !== undefined && it.plannedEnd !== undefined && (it.plannedStart !== v.start || it.plannedEnd !== v.end) && (
                                  <div className="pg-bar planned" style={{ left: x(it.plannedStart), width: (it.plannedEnd - it.plannedStart + 1) * colW }}
                                    title={fill(t('planned_outline_tip'), { from: short(ds.weeks[it.plannedStart].start), to: short(fridayOf(it.plannedEnd)), shift: shiftWords((v.end !== it.plannedEnd ? v.end - it.plannedEnd : v.start - it.plannedStart) || 0) })} />
                                )}
                                <div className={`pg-bar ${canMove ? 'movable' : ''}`} style={{ left: x(v.start), width: (v.end - v.start + 1) * colW, ...cssVar(col) }} title={tip}
                                  onPointerDown={(e) => down(e, { kind: 'move', itemId: it.id, from: weekAt(e.clientX, e.currentTarget.parentElement!), startAt: v.start!, endAt: v.end! })}
                                  onClick={(e) => {
                                    if (justDragged.current || compact) return;
                                    const w = weekAt(e.clientX, e.currentTarget.parentElement!);
                                    if (clickTimer.current) clearTimeout(clickTimer.current);
                                    // Wait a moment so a double-click can place a deliverable instead.
                                    clickTimer.current = setTimeout(() => (editable ? addInWeek(it.id, w) : toggleWs(it.id)), canMove ? cfg.views.timeline.doubleClickMs : 0);
                                  }}
                                  onDoubleClick={(e) => { if (clickTimer.current) clearTimeout(clickTimer.current); if (!canMove) return; e.stopPropagation(); placeAt(it.id, weekAt(e.clientX, e.currentTarget.parentElement!)); }}>
                                  <div className="pg-fill" style={{ width: `${Math.round((r?.fill ?? 0) * 100)}%` }} />
                                  {colW >= 22 && !compact && Array.from({ length: v.end - v.start + 1 }, (_, i) => v.start! + i).map((w) => {
                                    // Every week shows done of planned ("2/2", and "0/1" for a week still to come), on the same white chip.
                                    const inWeek = weekItems(ms, w, ds.current);
                                    const ok = inWeek.filter((m) => m.commitments.find((c) => c.week === w)?.outcome === 'achieved').length;
                                    const coming = w > ds.current;
                                    const label = weekFigure(ok, inWeek.length);
                                    // Judged only once its week is over (weekOver): this week shows green when all is done, else no colour.
                                    const color = !inWeek.length || w > ds.current ? undefined : ok === inWeek.length ? kept('green') : !weekOver(ds, w) ? undefined : ok === 0 ? kept('red') : kept('amber');
                                    const vars = { date: short(ds.weeks[w].start), n: inWeek.length, done: ok };
                                    const sentence = !inWeek.length ? `${fill(t('week_fig_none'), vars)} · ${t('plan_week_hint')}`
                                      : fill(t(coming ? 'week_fig_next' : w === ds.current ? 'week_fig_now' : 'week_fig_past', inWeek.length), vars);
                                    return (
                                      <span key={w} className={`pg-cell ${inWeek.length ? '' : 'empty'} ${coming ? 'coming' : ''}`} style={{ left: (w - v.start!) * colW, width: colW, color }}
                                        title={sentence}>{label && <span className="pg-cellv">{label}</span>}</span>
                                    );
                                  })}
                                  {canMove && <span className="pg-handle l" onPointerDown={(e) => down(e, { kind: 'start', itemId: it.id, from: weekAt(e.clientX, e.currentTarget.parentElement!.parentElement!), startAt: v.start!, endAt: v.end! })} />}
                                  {canMove && <span className="pg-handle r" onPointerDown={(e) => down(e, { kind: 'end', itemId: it.id, from: weekAt(e.clientX, e.currentTarget.parentElement!.parentElement!), startAt: v.start!, endAt: v.end! })} />}
                                </div>
                                {editable && !compact && (
                                  <button className="pg-adddel hov" style={{ left: x(v.end + 1) + 8 }} title={t('add_deliverable_short')} aria-label={t('add_deliverable_short')}
                                    onPointerDown={(e) => e.stopPropagation()} aria-expanded={placing?.activityId === it.id}
                                    onClick={(e) => { e.stopPropagation(); setPlacing(placing?.activityId === it.id ? null : { activityId: it.id, date: notPast(fridayOf(v.end!)), week: v.end! }); }}>◇+</button>
                                )}
                              </>
                            )}
                            {clusterDels(dels).map((cl) => {
                              const { d, left, st } = cl.rep;
                              const done = category(cfg, 'deliverable', d.status) === 'done';
                              const openD = () => { const sp = itemSpec(s, d.id); if (sp) s.openDrill(sp); };
                              const many = cl.items.length > 1;
                              const fl = delivFlags(s, d);
                              const tip = cl.items.map((c) => `${c.d.title} · ${c.st.text}`).join('\n');
                              // The same days late already on the workstream's line: the label keeps only the date, in the lateness
                              // colour, and the sentence waits for pointing. A different number stays on the label.
                              const sameLate = !many && !st.delivered && !!st.late && wsLateShown === st.late;
                              // What the label prints follows the deliverable row record ("What each row shows").
                              const dFacts = pickFacts(cfg, 'deliverable', [{ key: 'state', text: st.text }, { key: 'progress', text: dProg(d) }]);
                              const stateOn = dFacts.glance.some((f) => f.key === 'state');
                              const progOn = !many && dFacts.glance.some((f) => f.key === 'progress');
                              return (
                                <span key={d.id}>
                                  <span className={`pg-marker low big ${done ? 'done' : ''} ${many ? 'many' : ''}`} data-id={d.id} style={{ left }} title={tip}
                                    onPointerDown={(e) => {
                                      e.stopPropagation();
                                      // Several in one place open the row at its deliverables; one alone can be dragged to another week.
                                      if (many) { openCluster(cl.items.map((c) => c.d.id), d.baseline, it.name); return; }
                                      // Delivered is a fact with its date: it opens, it is never dragged.
                                      if (!editable || d.deliveredOn) { openD(); return; }
                                      trackRef.current = e.currentTarget.parentElement as HTMLDivElement; if (editable) capture(e.currentTarget, e.pointerId);
                                      const w = weekAt(e.clientX, trackRef.current); setDrag({ kind: 'move', marker: d.id, from: w, startAt: w, endAt: w, moved: false });
                                    }}>{many && <span className="pg-mcount">{cl.items.length}</span>}</span>
                                  {!compact && (
                                    <span className={`pg-dlabel ${cl.side === 'left' ? 'left' : ''}`} data-id={d.id} data-planned={d.baseline} data-ready={fl.allDone ? '1' : '0'} style={cl.side === 'left' ? { right: width - left + 12 } : { left: left + 12, maxWidth: Math.max(80, width - left - 16) }} onPointerDown={(e) => e.stopPropagation()} title={many || sameLate || !stateOn ? tip : undefined}>
                                      {renaming === d.id
                                        ? <input autoFocus className="pg-dname-edit" defaultValue={d.title} aria-label={t('rename')}
                                            onKeyDown={(e) => { if (e.key === 'Enter') { const v = e.currentTarget.value; setRenaming(null); if (v.trim() && v !== d.title) s.edit(p.id, `${s.level('deliverable').name}: ${v}`, (dd) => M.renameItem(dd, d.id, v)); } if (e.key === 'Escape') setRenaming(null); }}
                                            onBlur={(e) => { const v = e.currentTarget.value; setRenaming(null); if (v.trim() && v !== d.title) s.edit(p.id, `${s.level('deliverable').name}: ${v}`, (dd) => M.renameItem(dd, d.id, v)); }} />
                                        : <button className="linkbtn pg-dname" onClick={openD}>{d.title}</button>}
                                      {editable && renaming !== d.id && <button className="pg-ren hov" title={t('rename')} aria-label={`${t('rename')}: ${d.title}`} onClick={() => setRenaming(d.id)}>✎</button>}
                                      {stateOn && (st.reopened
                                        ? <span className="pg-dstate" style={{ color: st.color, fontWeight: 600 }}>· {st.text}</span>
                                        : <span className={`pg-dstate ${sameLate ? 'latecol' : ''}`} style={sameLate ? { color: st.color } : undefined}>· {st.delivered
                                            ? <span style={{ color: st.color }}>✓ {short(d.deliveredOn!)}</span>
                                            : <DateEdit date={d.baseline} editable={editable} onSave={(v2) => s.edit(p.id, delivDateMsg(d.id, v2), (dd) => M.setDeliverableDate(cfg, dd, d.id, v2, plan))} />}
                                          {/* Moved after its date was fixed: ↔, with the planned date on pointing. */}
                                          {!st.delivered && d.agreedDate && <span className="faint pg-moved" title={fill(t('deliv_moved'), { date: short(d.agreedDate) })}> ↔</span>}</span>)}
                                      {stateOn && !st.delivered && st.late && !sameLate ? <span className="pg-dstate" style={{ color: st.color }}>· {fill(t('deliv_late', st.late), { n: st.late })}</span> : null}
                                      {progOn && <span className="pg-dstate">· {dProg(d)}</span>}
                                      <DeliverableLinks d={d} editable={false} add={false} />
                                      {/* Delivered with no link: said in amber; "+ link" on pointing. Due now (or all work done): "Mark delivered". */}
                                      {!many && fl.noLink && <span className="pg-dstate" style={{ color: bandColor('amber', cfg) }}>· {t('deliv_no_link_short')}</span>}
                                      {!many && fl.noLink && editable && <span className="hov pg-dlink"><DeliverableLinks d={d} editable add showMarks={false} /></span>}
                                      {!many && editable && (fl.dueNow || fl.allDone) && <span className="pg-dmark"><MarkDelivered d={d} compact /></span>}
                                      {many && <button className="linkbtn pg-dmore" onClick={() => openCluster(cl.items.map((c) => c.d.id), d.baseline, it.name)} title={fill(t('deliv_cluster_open'), { n: cl.items.length })}>· {fill(t('deliv_more'), { n: cl.items.length - 1 })}</button>}
                                    </span>
                                  )}
                                </span>
                              );
                            })}
                            {placing?.activityId === it.id && (
                              <DeliverableAdder key={`${placing.date}-${placing.week}`} projectId={p.id} activityId={it.id} date={placing.date} style={{ left: Math.max(0, Math.min(x(placing.week), width - 380)) }} onClose={() => setPlacing(null)} />
                            )}
                          </div>
                        </div>
                        {isOpen && openRows(it)}
                      </div>
                    );
                  })}
                  {/* One phase shown and none of its workstreams start in it: said in one line, not an empty chart. */}
                  {selPhase && !rows.length && (
                    <div className="pg-row" style={{ ...grid, minHeight: 46 }}>
                      <div className="pg-label small muted">{fill(t('phase_none'), { name: selPhase.name })}</div>
                      {emptyTrack()}
                    </div>
                  )}
                  {/* While one phase is shown the add line waits (a new workstream may not be in it): Show all brings it back. */}
                  {editable && !compact && !phaseSel && (
                    <div className="pg-row pg-addrow" style={{ ...grid, minHeight: rows.length ? 46 : rowH }}>
                      <div className="pg-label">
                        <AddLine placeholder={rows.length ? t('add_activity') : t('first_activity')} onAdd={(rws) => s.edit(p.id, addedMsg(rws.map((r) => r[0])), (dd) => {
                          for (const r of rws) { const { a, b } = M.typedWeeks(ds, r[1], r[2]); M.addPlanItem(cfg, dd, p.id, lv.key, r[0], a, b); }
                        })} />
                      </div>
                      {emptyTrack()}
                    </div>
                  )}
                  {editable && !compact && !phaseSel && rows.length < cfg.views.timeline.minRows && Array.from({ length: cfg.views.timeline.minRows - rows.length }, (_, i) => (
                    <div key={`ghost-${i}`} className="pg-row pg-ghostrow" style={{ ...grid, minHeight: rowH }} aria-hidden>
                      <div className="pg-label" />
                      {emptyTrack()}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {!compact && <KeyFold><PlanKey /></KeyFold>}
      {readOnly && <div style={{ marginTop: 6 }}><button className="btn sm" onClick={() => router.push(planHref('plan', { p: p.id }))}>{t('open_plan')} ›</button></div>}
      {phaseTipAt && !drag && !picker && typeof document !== 'undefined' && (() => {
        const ph = items.find((i) => i.id === phaseTipAt.id);
        // Above the phase (below it when the phase is near the window's top); from its left edge, or in the window's
        // right half ending at its right edge, so it stays on the page.
        const below = phaseTipAt.top < 48;
        const right = phaseTipAt.left > window.innerWidth / 2;
        return ph ? createPortal(
          <div className={`pg-landtip pg-phasetip ${below ? 'below' : 'above'} ${right ? 'fromright' : ''}`}
            style={{ left: right ? Math.min(window.innerWidth - 8, phaseTipAt.right) : Math.max(8, phaseTipAt.left), top: below ? phaseTipAt.bottom + 6 : phaseTipAt.top - 6 }}>{phaseTip(ph)}</div>, portalRoot()) : null;
      })()}
      {/* While a box or a task's mark is dragged, where it will land shows beside the pointer. */}
      {tip && drag?.dragged && !drag.fixed && (drag.micro || drag.task) && typeof document !== 'undefined' && createPortal(
        // Beside the pointer, on the side with room (left of it in the window's right half, below it near the top), so it stays on the page.
        <div className="pg-landtip" style={{ left: tip.x > window.innerWidth / 2 ? tip.x - 14 : tip.x + 14, top: tip.y < 40 ? tip.y + 18 : tip.y - 30,
          transform: tip.x > window.innerWidth / 2 ? 'translateX(-100%)' : undefined }}>
          {drag.task && drag.date
            ? fill(t('lands_day'), { weekday: WEEKDAYS[dayOfWeek(drag.date)].slice(0, 3), date: short(drag.date) })
            // Where it would not be allowed, the label says why instead (the same line a drop there gives).
            : (drag.micro && ds.micro.get(drag.micro) && drag.endAt !== weekOf(ds.micro.get(drag.micro)!) && refuseWeek(ds.micro.get(drag.micro)!, drag.endAt)) || fill(t('lands_week'), { date: short(ds.weeks[drag.endAt].start) })}
        </div>, portalRoot())}
    </div>
    </ScaleCtx.Provider>
  );
}

/** The typing line at the end of an open workstream. Enter with a required box empty keeps the line. */
function AddMicroLine({ placeholder, onAdd, focusSignal, onFocused, onText }: { placeholder: string; onAdd: (rows: string[][]) => boolean | void; focusSignal: number; onFocused: () => void; onText?: (has: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const { t } = useStore();
  const [v, setRaw] = useState('');
  const setV = (x: string) => { setRaw(x); onText?.(!!x.trim()); };
  // A request to focus the line is used once and then cleared, so reopening the row later does not take focus.
  useEffect(() => {
    if (!focusSignal) return;
    ref.current?.focus();
    ref.current?.scrollIntoView({ block: 'nearest' });
    onFocused();
  }, [focusSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input ref={ref} className="addline" placeholder={placeholder} aria-label={placeholder} title={t('add_micro_tip')} value={v} onClick={(e) => e.stopPropagation()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { if (onAdd([v.split('\t')]) !== false) setV(''); } if (e.key === 'Escape') setV(''); }}
      onPaste={(e) => {
        const text = e.clipboardData.getData('text');
        if (!/[\n\t]/.test(text)) return;
        e.preventDefault();
        const rows = text.split(/\r?\n/).map((l) => l.split('\t')).filter((r) => r[0]?.trim());
        if (rows.length) onAdd(rows);
      }} />
  );
}


export { Link };
