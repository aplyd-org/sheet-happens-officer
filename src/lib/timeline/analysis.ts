import type { Comparator, Config, HealthKey, SignalDef, StatusCategory } from './types';
import { addDays, addWorkingDays, dayOfWeek, diffDays, workingDays } from './dates';
import type { Blocker, Commitment, Dataset, Deliverable, Micro, PlanItem, Project, Task } from './model';

// Calculation engines. Every limit comes from the configuration, and every
// result carries the records behind it, so any number on screen can open them.

/** A pointer to the records behind a number. */
export type Ref =
  | { kind: 'commitment'; microId: string; week: number }
  | { kind: 'micro'; microId: string }
  | { kind: 'deliverable'; id: string }
  | { kind: 'blocker'; id: string; projectId: string }
  | { kind: 'task'; id: string; projectId: string; microId: string | null }
  | { kind: 'checkin'; projectId: string; week: number };

export type Vars = Record<string, string | number>;

export type SignalResult = {
  def: SignalDef;
  value: number | null;
  num?: number;
  den?: number;
  vars: Vars;
  refs: Ref[];
  /** too few items to judge (below minSample) */
  thin: boolean;
  band: HealthKey | 'none';
};

export type Health = { key: HealthKey; signals: SignalResult[]; reasons: SignalResult[] };

export type Expected = { date: string | null; remaining: number; pace: number; late: number; done: number; total: number };

export type ProjectView = {
  project: Project;
  now: Health;
  last: Health;
  worsened: boolean;
  improved: boolean;
  hitSeries: { week: number; committed: number; achieved: number; rate: number | null }[];
  hit: SignalResult | undefined;
  nextDeliverable: Deliverable | null;
  worst: { deliverable: Deliverable; late: number } | null;
  teamLoad: { pct: number; booked: number; available: number; overbooked: number; size: number };
  openBlockers: Blocker[];
  lastCheckin: boolean | null;
};

export type PersonWeek = { bookedHours: number; actualHours: number | null; available: number; projects: number; pct: number; actualPct: number | null };

export type Analysis = {
  projects: ProjectView[];
  byId: Map<string, ProjectView>;
  personWeeks: Map<string, Map<number, PersonWeek>>;
  expected: Map<string, Expected>;
  cfg: Config;
};

/**
 * When a micro achievement or a week figure counts as late: only once its week is over, that is from the first day of the
 * next week. Inside its own week, weekend included, nothing in it is late. (Deliverables and workstreams keep their own
 * day-based rule.)
 */
export const weekOver = (ds: Dataset, w: number) => w < ds.current;
/**
 * A micro achievement's delay in whole weeks, as a fact, counted from the week it was first promised for: done = the weeks
 * after that week it was done in; open = this week minus that week, once that week is over; never promised or dropped = 0.
 */
export function microWeeksLate(cfg: Config, ds: Dataset, m: Micro): number {
  if (!m.commitments.length || category(cfg, 'commitment', m.status) === 'dropped') return 0;
  const first = Math.min(...m.commitments.map((k) => k.week));
  if (category(cfg, 'commitment', m.status) === 'done') return Math.max(0, (m.achievedWeek ?? first) - first);
  return weekOver(ds, first) ? ds.current - first : 0;
}

export function category(cfg: Config, role: keyof Config['statuses'], key: string): StatusCategory | undefined {
  return cfg.statuses[role]?.find((s) => s.key === key)?.category;
}

/** Names in a sentence: "A", "A and B", "A, B and C" (the joining word comes from the labels). */
export function joinNames(names: string[], and: string): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`;
}

export function fill(template: string, vars: Vars): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined ? `{${k}}` : String(vars[k])));
}

function cmp(op: Comparator, v: number, t: number) {
  return op === 'gt' ? v > t : op === 'gte' ? v >= t : op === 'lt' ? v < t : v <= t;
}

export function band(def: SignalDef, value: number | null, thin = false): HealthKey | 'none' {
  if (!def.enabled || value === null || thin) return 'none';
  if (cmp(def.op, value, def.red)) return def.maxLevel === 'amber' ? 'amber' : 'red';
  if (cmp(def.op, value, def.amber)) return 'amber';
  return 'green';
}

export function rank(cfg: Config, key: HealthKey | 'none'): number {
  return cfg.health.bands.find((b) => b.key === key)?.rank ?? 0;
}

export const micros = (p: Project): Micro[] => p.deliverables.flatMap((d) => d.micros);

export function weekCommitments(p: Project, w: number) {
  // A promise postponed before its week began was never that week's promise.
  return micros(p).flatMap((x) => x.commitments.filter((c) => c.week === w && !c.ahead).map((c) => ({ micro: x, c })));
}

/** Kept and missed promises in a week; promises not yet reported are left out. */
export function hitFor(p: Project, w: number) {
  const list = weekCommitments(p, w).filter((k) => k.c.outcome === 'achieved' || k.c.outcome === 'missed');
  const achieved = list.filter((k) => k.c.outcome === 'achieved').length;
  return { committed: list.length, achieved, rate: list.length ? Math.round((100 * achieved) / list.length) : null, list };
}

/** The one week a micro achievement sits in: the week it is promised for now (the last promise), or its planned week if not yet promised. */
export function weekOf(x: Micro): number {
  return x.commitments.length ? x.commitments[x.commitments.length - 1].week : x.targetWeek;
}

export function carryCount(x: Micro, beforeWeek: number) {
  return x.commitments.filter((c) => c.week < beforeWeek && c.outcome === 'missed').length;
}

export function isOpenAt(x: Micro, w: number) {
  return x.achievedWeek === null || x.achievedWeek >= w;
}

const isDone = (cfg: Config, t: Task) => category(cfg, 'task', t.status) === 'done';

/** The latest week whose update was due, when looking from week w. */
export const updateWeek = (ds: Dataset, w: number) => ds.checkinWeek - (ds.current - w);

/**
 * Facts, not forecasts (the timeline). While on, lateness is only what has happened: a workstream is late once its
 * planned end has passed and its work is not finished; a deliverable once its date has passed and it is not delivered.
 * Nothing is pushed by earlier work and nothing is predicted. Off the timeline the forecasts stay.
 * Every computation here is synchronous, so the switch is set around one call and put back after it.
 */
let FACTS = false;
export function withFacts<T>(on: boolean, fn: () => T): T {
  const was = FACTS;
  FACTS = on;
  try { return fn(); } finally { FACTS = was; }
}

export type ActivityRoll = {
  /** counts of micro achievements on the row (every one listed when it opens; dropped ones counted apart) */
  doneN: number; totalN: number; droppedN: number;
  item: PlanItem;
  done: number;
  total: number;
  fill: number;
  pace: number;
  plannedEnd: string | null;
  expectedEnd: string | null;
  /** working days late in total, including any push from the work before it */
  late: number;
  /** working days late from this row's own pace alone */
  ownLate: number;
  /** when the delay comes from earlier work: the row that causes it */
  pushedBy?: PlanItem;
  band: HealthKey | 'none';
};
export type PlanRoll = { activities: Map<string, ActivityRoll>; phases: Map<string, HealthKey | 'none'> };

/**
 * What the plan screen shows: counts and fill are live; judgments (expected end, days late, pushes, colours) come from
 * the project as of its last weekly update, so they move only when an update is sent.
 */
export function planView(cfg: Config, ds: Dataset, live: Project, published: Project | undefined, w: number): PlanRoll {
  const now = planRollup(cfg, ds, live, w);
  if (!published || published === live) return now;
  const held = planRollup(cfg, ds, { ...live, deliverables: published.deliverables }, w);
  const activities = new Map<string, ActivityRoll>();
  for (const [id, r] of now.activities) {
    const h = held.activities.get(id);
    activities.set(id, h ? { ...h, item: r.item, doneN: r.doneN, totalN: r.totalN, droppedN: r.droppedN, fill: r.fill } : r);
  }
  return { activities, phases: held.phases, preview: now } as PlanRoll & { preview: PlanRoll };
}

const barLevels = (cfg: Config) => new Set(cfg.levels.filter((l) => l.shape === 'bar').map((l) => l.key));
const bandLevels = (cfg: Config) => new Set(cfg.levels.filter((l) => l.shape === 'band').map((l) => l.key));

/**
 * How the plan is going at week w: each activity bar fills as its micro achievements are done; its expected end
 * comes from its own pace; a late activity pushes the ones that start after it. A phase shows its worst activity.
 */
export function planRollup(cfg: Config, ds: Dataset, p: Project, w: number): PlanRoll {
  const cw = updateWeek(ds, w);
  const asOf = addDays(ds.today, -7 * (ds.current - w));
  const fri = (k: number) => addDays(ds.weeks[Math.min(Math.max(k, 0), ds.weeks.length - 1)].start, 4);
  const slipDef = cfg.signals.find((s) => s.kind === 'deliverable_slip');
  const bars = barLevels(cfg);
  const acts = p.plan.items.filter((x) => bars.has(x.level));
  const out = new Map<string, ActivityRoll>();
  const visit = (it: PlanItem, depth = 0): ActivityRoll => {
    const have = out.get(it.id);
    if (have) return have;
    // Dropped work is no longer owed, so it does not keep the row open.
    const ms = micros(p).filter((m) => m.activityId === it.id && category(cfg, 'commitment', m.status) !== 'dropped');
    const total = ms.reduce((s, m) => s + m.weight, 0);
    const done = ms.filter((m) => m.achievedWeek !== null && m.achievedWeek <= cw).reduce((s, m) => s + m.weight, 0);
    const from = Math.max(it.start ?? cw, cw - 3);
    const recent = ms.filter((m) => m.achievedWeek !== null && m.achievedWeek >= from && m.achievedWeek <= cw).reduce((s, m) => s + m.weight, 0);
    const pace = recent / Math.max(1, cw - from + 1);
    const pEnd = it.plannedEnd ?? it.end;
    const plannedEnd = pEnd === null || pEnd === undefined ? null : fri(pEnd);
    const before = it.after && depth < 20 ? acts.find((x) => x.id === it.after) : undefined;
    const prev = before ? visit(before, depth + 1) : undefined;
    const pushed = FACTS ? 0 : prev?.late ?? 0;
    const finished = total > 0 && done >= total;
    // Its own pace first; then the push from the work it starts after.
    let ownEnd: string | null = plannedEnd;
    if (FACTS) ownEnd = plannedEnd && !finished && plannedEnd < asOf ? asOf : plannedEnd;
    else if (plannedEnd && !finished && (it.start ?? Infinity) <= cw && total > 0)
      ownEnd = pace > 0 ? addWorkingDays(asOf, Math.ceil(((total - done) / pace) * 5)) : null;
    if (plannedEnd && finished) ownEnd = fri(Math.max(...ms.map((m) => m.achievedWeek ?? cw)));
    const ownLate = plannedEnd ? Math.max(0, workingDays(ownEnd ?? asOf, plannedEnd)) : 0;
    const late = finished ? ownLate : Math.max(ownLate, pushed);
    const expectedEnd = FACTS || !plannedEnd ? null : late === ownLate ? ownEnd : addWorkingDays(plannedEnd, late);
    const pushedBy = !finished && pushed > ownLate && prev ? (prev.pushedBy ?? prev.item) : undefined;
    // Colour follows the warning sign: only a row's own lateness past the limit colours it. A push from the work
    // before it is shown in words, since the delay is counted once, at its cause.
    const b = finished ? 'green' : slipDef && plannedEnd ? band(slipDef, ownLate) : 'none';
    const all = micros(p).filter((m) => m.activityId === it.id);
    // Counts and fill are live: anything marked done shows at once. Judgments (expected end, days late) hold to the last update.
    const isDoneNow = (m: Micro) => category(cfg, 'commitment', m.status) === 'done';
    const liveDone = ms.filter(isDoneNow).reduce((s, m) => s + m.weight, 0);
    const r: ActivityRoll = { doneN: all.filter(isDoneNow).length, totalN: all.length, droppedN: all.length - ms.length, item: it, done, total, fill: total ? liveDone / total : 0, pace, plannedEnd, expectedEnd, late, ownLate, pushedBy, band: b };
    out.set(it.id, r);
    return r;
  };
  for (const a of acts) visit(a);
  const phases = new Map<string, HealthKey | 'none'>();
  const phaseItems = p.plan.items.filter((x) => bandLevels(cfg).has(x.level));
  for (const ph of phaseItems) {
    // Phases may run side by side: a workstream belongs to the phase it is linked to. One with no link counts only
    // where exactly one phase covers its first week (never "the" phase at a date when several overlap).
    const kids = [...out.values()].filter((r) => r.item.parentId === ph.id || (!r.item.parentId && phaseOfStart(phaseItems, r.item.start) === ph.id));
    const worst = kids.reduce<HealthKey | 'none'>((acc, r) => (rank(cfg, r.band) > rank(cfg, acc) ? r.band : acc), 'none');
    phases.set(ph.id, worst);
  }
  return { activities: out, phases };
}

/** Expected finish dates from delivery pace: share still to do ÷ share done per week over the last 4 weeks. */
export function expectedFor(cfg: Config, ds: Dataset, p: Project, w: number): Map<string, Expected> {
  const cw = updateWeek(ds, w);
  const asOf = addDays(ds.today, -7 * (ds.current - w));
  const from = Math.max(p.startWeek, cw - 3);
  const weeksIn = Math.max(1, cw - from + 1);
  let doneShares = 0;
  for (const x of micros(p)) if (x.achievedWeek !== null && x.achievedWeek >= from && x.achievedWeek <= cw) doneShares += x.weight;
  const pace = doneShares / weeksIn;
  const out = new Map<string, Expected>();
  let cumulative = 0;
  let shift = 0; // slip carried into deliverables that have not started yet
  const ordered = [...p.deliverables].sort((a, b) => a.baseline.localeCompare(b.baseline));
  for (const d of ordered) {
    const total = d.micros.reduce((s, x) => s + x.weight, 0) || 1;
    const done = d.micros.filter((x) => x.achievedWeek !== null && x.achievedWeek <= cw).reduce((s, x) => s + x.weight, 0);
    const remaining = total - done;
    if (d.deliveredOn && d.deliveredOn <= asOf) {
      out.set(d.id, { date: d.deliveredOn, remaining: 0, pace, late: Math.max(0, workingDays(d.deliveredOn, dueOf(d))), done, total });
      continue;
    }
    let date: string | null = null;
    if (FACTS) {
      // Late only once its date has passed and it is not delivered; no expected date.
      out.set(d.id, { date: null, remaining, pace, late: dueOf(d) < asOf ? Math.max(0, workingDays(asOf, dueOf(d))) : 0, done, total });
      continue;
    }
    if (d.startDate > asOf) {
      // Not started: it moves by the slip of the work ahead of it.
      date = addWorkingDays(d.baseline, shift);
    } else {
      cumulative += remaining;
      if (remaining === 0) date = asOf;
      else if (pace > 0) {
        date = addWorkingDays(asOf, Math.ceil((cumulative / pace) * 5));
        if (dayOfWeek(date) === 0 || dayOfWeek(date) === 6) date = addWorkingDays(date, 1);
      }
    }
    const late = date ? Math.max(0, workingDays(date, dueOf(d))) : Math.max(0, workingDays(asOf, dueOf(d)));
    shift = Math.max(shift, late);
    out.set(d.id, { date, remaining, pace, late, done, total });
  }
  // With a plan, a deliverable on an activity row moves with that row (a forecast: not on the timeline).
  if (p.plan?.items.length && !FACTS) {
    const roll = planRollup(cfg, ds, p, w);
    for (const d of p.deliverables) {
      const r = d.activityId ? roll.activities.get(d.activityId) : undefined;
      const e = out.get(d.id);
      if (!r || !e || (d.deliveredOn && d.deliveredOn <= asOf)) continue;
      const date = r.expectedEnd === null ? null : addWorkingDays(d.baseline, r.late);
      // The row's lateness, plus the deliverable's own move from its planned date (↔) once that date is fixed.
      const own = d.agreedDate ? Math.max(0, workingDays(addWorkingDays(d.baseline, r.late), dueOf(d))) : r.late;
      out.set(d.id, { ...e, date, late: Math.max(r.late, own), pace: r.pace });
    }
  }
  return out;
}

function signal(cfg: Config, ds: Dataset, p: Project, def: SignalDef, w: number, exp: Map<string, Expected>): SignalResult {
  const lag = ds.current - w;
  const cw = updateWeek(ds, w);
  const at = addDays(ds.today, -7 * lag);
  const r = (value: number | null, vars: Vars, refs: Ref[], num?: number, den?: number): SignalResult => {
    const thin = den !== undefined && def.minSample !== undefined && den < def.minSample;
    return { def, value, vars: { value: value ?? '—', ...vars }, refs, num, den, thin, band: band(def, value, thin) };
  };
  switch (def.kind) {
    case 'hit_rate': {
      const weeks = def.windowWeeks ?? 1;
      const refs: Ref[] = [];
      let num = 0, den = 0;
      for (let k = Math.max(p.startWeek, cw - weeks + 1); k <= cw; k++) {
        const h = hitFor(p, k);
        num += h.achieved;
        den += h.committed;
        for (const x of h.list) refs.push({ kind: 'commitment', microId: x.micro.id, week: k });
      }
      return r(den ? Math.round((100 * num) / den) : null, { num, den, weeks }, refs, num, den);
    }
    case 'deliverable_slip': {
      // With a plan, a delay counts once: at the row that causes it, not again on every row it pushes.
      if (p.plan?.items.length) {
        const roll = planRollup(cfg, ds, p, w);
        let cause: ActivityRoll | null = null;
        for (const a of roll.activities.values()) if (a.fill < 1 && a.plannedEnd && (!cause || a.ownLate > cause.ownLate)) cause = a;
        if (cause) {
          const d = p.deliverables.filter((x) => x.activityId === cause!.item.id && !(x.deliveredOn && x.deliveredOn <= at)).sort((a, b) => a.baseline.localeCompare(b.baseline))[0];
          return r(cause.ownLate, { deliverable: d?.title ?? cause.item.name, planned: cause.plannedEnd ?? '—', expected: cause.expectedEnd ?? '—' },
            d ? [{ kind: 'deliverable', id: d.id }] : []);
        }
      }
      let worst: Deliverable | null = null, late = -1;
      for (const d of p.deliverables) {
        const e = exp.get(d.id);
        if (!e || (d.deliveredOn && d.deliveredOn <= at)) continue;
        if (e.late > late) { late = e.late; worst = d; }
      }
      if (!worst) return r(null, {}, []);
      const e = exp.get(worst.id)!;
      return r(late, { deliverable: worst.title, planned: worst.baseline, expected: e.date ?? '—' }, [{ kind: 'deliverable', id: worst.id }]);
    }
    case 'carry_overs': {
      const list = micros(p).filter((x) => isOpenAt(x, w) && carryCount(x, w + 1) >= cfg.sizing.carryFlagAt);
      return r(list.length, { times: cfg.sizing.carryFlagAt }, list.map((x) => ({ kind: 'micro', microId: x.id })));
    }
    case 'blocker_age': {
      const open = p.blockers.filter((b) => b.openedOn <= at && (!b.resolvedOn || b.resolvedOn > at))
        .sort((a, b) => a.openedOn.localeCompare(b.openedOn));
      if (!open.length) return r(0, { who: '—', count: 0 }, []);
      return r(diffDays(at, open[0].openedOn), { who: open[0].needs, count: open.length },
        open.map((b) => ({ kind: 'blocker', id: b.id, projectId: p.id })));
    }
    case 'low_confidence': {
      // Only promises still open: one already answered (done or not done) or a finished item cannot be "unsure".
      // Looking back at an earlier week, an answer counts only if it was known then (its week's update had come in).
      const decided = (c: Commitment) => c.outcome !== 'pending';
      const answered = (k: { micro: Micro; c: Commitment }) => (lag === 0
        ? decided(k.c) || category(cfg, 'commitment', k.micro.status) === 'done'
        : decided(k.c) && k.c.week <= cw);
      const stillOpen = (wk: number) => weekCommitments(p, wk).filter((k) => !answered(k));
      let list = stillOpen(cw + 1);
      if (!list.length) list = stillOpen(w);
      const low = new Set(cfg.confidence.filter((c) => c.isLow).map((c) => c.key));
      const unsure = list.filter((k) => low.has(k.c.confidence));
      return r(list.length ? Math.round((100 * unsure.length) / list.length) : null, { num: unsure.length, den: list.length },
        unsure.map((k) => ({ kind: 'commitment', microId: k.micro.id, week: k.c.week })), unsure.length, list.length);
    }
    case 'missed_checkins': {
      const refs: Ref[] = [];
      for (let k = cw; k >= p.startWeek; k--) {
        if (p.checkins[k]?.submitted) break;
        if (p.checkins[k]) refs.push({ kind: 'checkin', projectId: p.id, week: k });
      }
      return r(refs.length, {}, refs);
    }
    case 'no_tasks': {
      const offset = (d: number) => (d - cfg.cadence.weekStartDay + 7) % 7;
      if (lag === 0 && offset(dayOfWeek(ds.today)) < offset(cfg.sizing.noTasksByWeekday)) return r(0, {}, []);
      const list = weekCommitments(p, w).filter((k) => !k.micro.tasks.length);
      return r(list.length, {}, list.map((k) => ({ kind: 'micro', microId: k.micro.id })));
    }
    case 'overdue_tasks': {
      const refs: Ref[] = [];
      for (const k of weekCommitments(p, w))
        for (const t of k.micro.tasks) if (!isDone(cfg, t) && workingDays(at, t.dueDate) > 0) refs.push({ kind: 'task', id: t.id, projectId: p.id, microId: k.micro.id });
      return r(refs.length, {}, refs);
    }
    case 'stuck_tasks': {
      const refs: Ref[] = [];
      for (const x of micros(p))
        for (const t of x.tasks)
          if (t.blockedSince && addDays(t.blockedSince, cfg.sizing.stuckTaskDays) <= at) refs.push({ kind: 'task', id: t.id, projectId: p.id, microId: x.id });
      return r(refs.length, { days: cfg.sizing.stuckTaskDays }, refs);
    }
    case 'unplanned_share': {
      const { start, end } = ds.weeks[w];
      const inWeek = (t: Task) => t.dueDate >= start && t.dueDate <= end;
      const un = p.unplanned.filter(inWeek);
      const num = un.reduce((s, t) => s + t.effortHours, 0);
      const den = num + micros(p).flatMap((x) => x.tasks).filter(inWeek).reduce((s, t) => s + t.effortHours, 0);
      return r(den ? Math.round((100 * num) / den) : null, { num, den },
        un.map((t) => ({ kind: 'task', id: t.id, projectId: p.id, microId: null })), num, den);
    }
  }
}

export function health(cfg: Config, ds: Dataset, p: Project, w: number, exp: Map<string, Expected>): Health {
  const signals = cfg.signals.map((def) => signal(cfg, ds, p, def, w, exp));
  const reasons = signals
    .filter((s) => s.band === 'red' || s.band === 'amber')
    .sort((a, b) => rank(cfg, b.band) - rank(cfg, a.band) || b.def.weight - a.def.weight);
  let key: HealthKey;
  const update = p.checkins[updateWeek(ds, w)];
  if (cfg.health.missingCheckinIsNoData && update && !update.submitted) key = 'nodata';
  else if (cfg.health.method === 'weighted') {
    const live = signals.filter((s) => s.band !== 'none');
    const total = live.reduce((s, x) => s + x.def.weight, 0) || 1;
    const score = live.reduce((s, x) => s + x.def.weight * (x.band === 'red' ? 1 : x.band === 'amber' ? 0.5 : 0), 0) / total;
    key = score >= cfg.health.weightedRedAt ? 'red' : score >= cfg.health.weightedAmberAt ? 'amber' : 'green';
  } else key = reasons.some((s) => s.band === 'red') ? 'red' : reasons.length ? 'amber' : 'green';
  return { key, signals, reasons };
}

/** One plain sentence: the status and why. */
export function statusSentence(cfg: Config, h: Health, lead?: string): string {
  const name = cfg.health.bands.find((b) => b.key === h.key)?.name ?? h.key;
  if (h.key === 'nodata') {
    const extra = h.reasons.filter((r) => r.def.kind !== 'missed_checkins').slice(0, 1).map((r) => fill(r.def.phrase, r.vars));
    return `${name}: ${lead ? `${lead} has` : 'the lead has'} not sent this week’s update${extra.length ? `; also ${extra[0]}` : ''}.`;
  }
  if (!h.reasons.length) return `${name}: no warning signs this week.`;
  const parts = h.reasons.slice(0, 2).map((r) => fill(r.def.phrase, r.vars));
  const more = h.reasons.length > 2 ? ` (+${h.reasons.length - 2} more)` : '';
  return `${name}: ${parts.join(', and ')}${more}.`;
}

export function limitsText(cfg: Config, def: SignalDef, words: { amber: string; red: string; off: string }): string {
  if (!def.enabled) return words.off;
  const op = { gt: 'over', gte: 'at or over', lt: 'under', lte: 'at or under' }[def.op];
  const u = def.unit === '%' ? '%' : ` ${def.unit}`;
  const amberBand = cfg.health.bands.find((b) => b.key === 'amber')?.name ?? words.amber;
  const redBand = cfg.health.bands.find((b) => b.key === 'red')?.name ?? words.red;
  let s = `${amberBand} when ${op} ${def.amber}${u}`;
  s += def.maxLevel === 'amber' ? `. It never turns ${redBand.toLowerCase()}: it looks ahead, nothing has gone wrong yet.` : `; ${redBand.toLowerCase()} when ${op} ${def.red}${u}.`;
  if (def.minSample) s += ` Not judged with fewer than ${def.minSample}.`;
  return s;
}

export function analyse(cfg: Config, ds: Dataset): Analysis {
  const H = cfg.utilization.hoursPerWeek;
  // Person × week workload across every project, in hours.
  const personWeeks = new Map<string, Map<number, PersonWeek>>();
  for (const p of ds.projects)
    for (const m of p.members)
      for (const [wk, pct] of Object.entries(m.planned)) {
        const w = Number(wk);
        const per = personWeeks.get(m.personId) ?? new Map<number, PersonWeek>();
        personWeeks.set(m.personId, per);
        const available = ds.person.get(m.personId)?.capacityHours ?? H;
        const cell = per.get(w) ?? { bookedHours: 0, actualHours: null, available, projects: 0, pct: 0, actualPct: null };
        cell.bookedHours += (pct * H) / 100;
        cell.projects += pct > 0 ? 1 : 0;
        const a = m.actual[w];
        if (a !== undefined) cell.actualHours = (cell.actualHours ?? 0) + (a * H) / 100;
        per.set(w, cell);
      }
  for (const per of personWeeks.values())
    for (const c of per.values()) {
      c.pct = Math.round((100 * c.bookedHours) / c.available);
      c.actualPct = c.actualHours === null ? null : Math.round((100 * c.actualHours) / c.available);
    }

  const expected = new Map<string, Expected>();
  const views = projectViewsAt(cfg, ds, ds.current, personWeeks, expected);
  return { projects: views, byId: new Map(views.map((v) => [v.project.id, v])), personWeeks, expected, cfg };
}

/** Project views as seen at week w (the current week, or an earlier one). */
export function projectViewsAt(cfg: Config, ds: Dataset, w: number, personWeeks: Map<string, Map<number, PersonWeek>>, expectedOut?: Map<string, Expected>, only?: Project[]): ProjectView[] {
  // Projects starting later still show this week (so a newly set-up project is visible), not in past weeks.
  return (only ?? ds.projects).filter((p) => p.startWeek <= w || w >= ds.current).map((p): ProjectView => {
    const expNow = expectedFor(cfg, ds, p, w);
    if (expectedOut) for (const [k, v] of expNow) expectedOut.set(k, v);
    const now = health(cfg, ds, p, w, expNow);
    const last = health(cfg, ds, p, w - 1, expectedFor(cfg, ds, p, w - 1));
    const hitSeries = [];
    const cw = updateWeek(ds, w);
    for (let k = Math.max(p.startWeek, cw - cfg.views.project.trendWeeks + 1); k <= cw; k++) {
      const h = hitFor(p, k);
      hitSeries.push({ week: k, committed: h.committed, achieved: h.achieved, rate: h.rate });
    }
    const at = addDays(ds.today, -7 * (ds.current - w));
    const open = p.deliverables.filter((d) => !d.deliveredOn || d.deliveredOn > at).sort((a, b) => a.baseline.localeCompare(b.baseline));
    let worst: ProjectView['worst'] = null;
    for (const d of open) {
      const late = expNow.get(d.id)?.late ?? 0;
      if (!worst || late > worst.late) worst = { deliverable: d, late };
    }
    let booked = 0, available = 0, overbooked = 0;
    for (const m of p.members) {
      const c = personWeeks.get(m.personId)?.get(w);
      if (!c) continue;
      booked += c.bookedHours;
      available += c.available;
      if (c.pct > cfg.utilization.overloadPct) overbooked++;
    }
    return {
      project: p, now, last,
      worsened: rank(cfg, now.key) > rank(cfg, last.key),
      improved: rank(cfg, now.key) < rank(cfg, last.key),
      hitSeries,
      hit: now.signals.find((s) => s.def.kind === 'hit_rate'),
      nextDeliverable: open[0] ?? null,
      worst,
      teamLoad: { pct: available ? Math.round((100 * booked) / available) : 0, booked: Math.round(booked), available: Math.round(available), overbooked, size: p.members.length },
      openBlockers: p.blockers.filter((b) => b.openedOn <= at && (!b.resolvedOn || b.resolvedOn > at)),
      lastCheckin: p.checkins[cw]?.submitted ?? null,
    };
  });
}

/** Sort groups (portfolios, clients…) by the configured health counts, most first. */
export function groupSortKey(cfg: Config, list: ProjectView[]) {
  return cfg.views.cockpit.groupSort.map((k) => list.filter((v) => v.now.key === k).length);
}

export function sortWorstFirst(cfg: Config, list: ProjectView[]) {
  return [...list].sort(
    (a, b) => rank(cfg, b.now.key) - rank(cfg, a.now.key) || Number(b.worsened) - Number(a.worsened) ||
      (a.hit?.value ?? 101) - (b.hit?.value ?? 101) || a.project.name.localeCompare(b.project.name),
  );
}

/** A deliverable's progress in micro achievements (count), with the weighted share for the percentage. */
/** The date a deliverable is measured against: the agreed date when it was moved after agreement, else its own date. */
export const dueOf = (d: Deliverable) => d.agreedDate ?? d.baseline;

export function deliverableProgress(cfg: Config, d: Deliverable) {
  const total = d.micros.reduce((s, x) => s + x.weight, 0) || 1;
  const done = d.micros.filter((x) => category(cfg, 'commitment', x.status) === 'done').reduce((s, x) => s + x.weight, 0);
  const doneN = d.micros.filter((x) => category(cfg, 'commitment', x.status) === 'done').length;
  return { done, total, share: done / total, doneN, totalN: d.micros.length };
}

/** Delivered deliverables with no link to what was delivered (only while the link field is in use). */
export function noDeliverableLink(cfg: Config, projects: Project[]): Ref[] {
  const f = cfg.fields.find((x) => x.level === 'deliverable' && x.builtin === 'links');
  if (!f) return [];
  const out: Ref[] = [];
  for (const p of projects) {
    const rule = p.fieldRules?.[f.key]?.rule ?? f.rule ?? 'optional';
    if (rule === 'unused') continue;
    for (const d of p.deliverables) if (d.deliveredOn && !(d.links ?? []).length) out.push({ kind: 'deliverable', id: d.id });
  }
  return out;
}

export type { Commitment };

/** Promises marked done this week (or in the latest update) that have no proof yet. */
export function noProof(ds: Dataset, projects: Project[]): Ref[] {
  const weeks = [...new Set([ds.checkinWeek, ds.current])];
  const out: Ref[] = [];
  for (const p of projects)
    for (const w of weeks)
      for (const k of weekCommitments(p, w))
        if (k.c.outcome === 'achieved' && !k.micro.evidence?.url) out.push({ kind: 'commitment', microId: k.micro.id, week: w });
  return out;
}

/** The one phase covering a week, or none when no phase or several (side by side) cover it. */
export function phaseOfStart(phases: { id: string; start: number | null; end: number | null }[], w: number | null) {
  if (w === null) return null;
  const cover = phases.filter((ph) => ph.start !== null && ph.end !== null && ph.start <= w && w <= ph.end);
  return cover.length === 1 ? cover[0].id : null;
}

/**
 * How late a project is now, as a fact (the timeline's one definition): its most late unfinished workstream or overdue
 * undelivered deliverable, in working days. Used for "running late", the dot before a project and its thin bar.
 */
export function lateNow(cfg: Config, ds: Dataset, p: Project): { days: number; band: HealthKey } {
  return withFacts(true, () => {
    const roll = planRollup(cfg, ds, p, ds.current);
    let days = 0;
    for (const a of roll.activities.values()) if (a.fill < 1 && a.totalN > 0) days = Math.max(days, a.ownLate);
    for (const d of p.deliverables) if (!d.deliveredOn && dueOf(d) < ds.today) days = Math.max(days, workingDays(ds.today, dueOf(d)));
    const slip = cfg.signals.find((x) => x.kind === 'deliverable_slip');
    const b = slip ? band(slip, days) : 'none';
    return { days, band: b === 'red' || b === 'amber' ? b : 'green' };
  });
}
