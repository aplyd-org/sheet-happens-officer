import type { Config } from './types';
import { addDays, isDay, isWorkingDay, lastWorkingDay, parse, workingDaysOfWeek } from './dates';
import { planFromTemplate, planLevels, statusKey } from './generate';
import type { Commitment, Dataset, Deliverable, Micro, PlanItem, Project, Task } from './model';

// In-memory edits. Each takes what the screen already knows (project, week,
// deliverable) so the person only types a title or taps a choice.

// ───────────── one rule, one place ─────────────

/** A week kept inside the calendar. */
const inCal = (ds: Dataset, w: number) => Math.min(ds.weeks.length - 1, Math.max(0, w));
/** The last working day of a week (working days from settings): where a week's work and its deliverables are due. */
export const endOfWeek = (ds: Dataset, w: number) => lastWorkingDay(ds.weeks[inCal(ds, w)].start);
/** The week a day falls in (kept inside the calendar). */
export function weekOfDate(ds: Dataset, iso: string) {
  const i = ds.weeks.findIndex((w) => w.start <= iso && iso <= w.end);
  return i >= 0 ? i : iso < ds.weeks[0].start ? 0 : ds.weeks.length - 1;
}
/** Where a deliverable sits: the day it was delivered once delivered (a fact), else its planned date. */
/** Is a day on the calendar (its first week to its last)? */
const onCalendar = (ds: Dataset, iso: string) => iso >= ds.weeks[0].start && iso <= ds.weeks[ds.weeks.length - 1].end;
export const deliverableDay = (d: Deliverable) => d.deliveredOn ?? d.baseline;
export const deliverableWeek = (ds: Dataset, d: Deliverable) => weekOfDate(ds, deliverableDay(d));
const isDropped = (cfg: Config, m: Micro) => cfg.statuses.commitment.find((x) => x.key === m.status)?.category === 'dropped';
/** Is this level drawn as a band (phases)? Bands are plain periods: no planned dates, no lateness. */
export const isBandLevel = (cfg: Config, level: string) => cfg.levels.find((l) => l.key === level)?.shape === 'band';
/** A day not already past: the week's last working day, or today when that day is over. */
const notPastEnd = (ds: Dataset, iso: string) => (iso >= ds.today ? iso : endOfWeek(ds, ds.current) >= ds.today ? endOfWeek(ds, ds.current) : ds.today);

/**
 * Promises make themselves: this week is always promised, and at the end of this week's weekly update day (the day
 * set under cadence) next week is promised too. The same clock fixes planned dates (fixDay). Returns the last promised week.
 */
export function promisedThrough(cfg: Config, ds: Dataset) {
  const cw = ds.current;
  return ds.today > updateDayOf(cfg, ds) ? Math.min(cw + 1, ds.weeks.length - 1) : cw;
}
/** This week's weekly update day. */
export function updateDayOf(cfg: Config, ds: Dataset) {
  return addDays(ds.weeks[ds.current].start, (cfg.cadence.checkinDay - cfg.cadence.weekStartDay + 7) % 7);
}
/** Is something added now for this week promised at once? Only this week; a coming week starts as a draft. */
export function promisedOnAdd(ds: Dataset, week: number) {
  return week <= ds.current;
}
/**
 * Every draft planned for a week now promised becomes a promise for that week. A draft for next week added after this
 * week's update day stays a draft until its week begins (a slip of the hand can still be removed). Returns how many changed.
 */
export function autoPromise(cfg: Config, ds: Dataset, micros: Micro[]) {
  const through = promisedThrough(cfg, ds);
  const cat = (m: Micro) => cfg.statuses.commitment.find((x) => x.key === m.status)?.category;
  let n = 0;
  for (const m of micros) {
    if (m.commitments.length || m.achievedWeek !== null || cat(m) !== 'draft') continue;
    if (m.targetWeek < ds.current || m.targetWeek > through) continue;
    if (m.targetWeek > ds.current && m.addedOn && m.addedOn > updateDayOf(cfg, ds)) continue;
    m.commitments.push({ week: m.targetWeek, outcome: 'pending', confidence: cfg.confidence[0]?.key ?? 'high', reason: '' });
    m.status = statusKey(cfg, 'commitment', 'planned');
    n++;
  }
  return n;
}

/** Unfinished tasks sit inside their micro achievement's week and move with it. */
/**
 * Open tasks move with their micro achievement, keeping their weekday. Given the dataset, an open task never lands on a
 * day already past: it lands on today, or (today not a working day) on this week's last working day before today.
 */
function moveTasks(cfg: Config, m: Micro, weeks: number, ds?: Dataset) {
  if (!weeks) return;
  for (const t of m.tasks) {
    if (cfg.statuses.task.find((x) => x.key === t.status)?.category === 'done') continue;
    t.dueDate = addDays(t.dueDate, weeks * 7);
    if (ds && t.dueDate < ds.today) t.dueDate = notPastDay(ds);
  }
}
/** Today when it is a working day; else the latest working day of this week before today (or the first after it). */
function notPastDay(ds: Dataset) {
  if (isWorkingDay(ds.today)) return ds.today;
  const days = workingDaysOfWeek(ds.weeks[ds.current].start);
  return [...days].reverse().find((d) => d < ds.today) ?? days.find((d) => d > ds.today) ?? ds.today;
}

// New ids. One change is replayed on the server exactly as it ran on the screen, so ids come from a seed the change
// carries (seedIds); without one they are random.
let SEED: { base: string; n: number } | null = null;
export function seedIds(base: string | null) { SEED = base ? { base, n: 0 } : null; }
const uid = (prefix: string) => `${prefix}-${SEED ? `${SEED.base}${(SEED.n++).toString(36)}` : `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`}`;

function openDeliverable(p: Project): Deliverable | undefined {
  return [...p.deliverables].filter((d) => !d.deliveredOn).sort((a, b) => a.baseline.localeCompare(b.baseline))[0] ?? p.deliverables[p.deliverables.length - 1];
}

export function addMicro(cfg: Config, ds: Dataset, projectId: string, title: string, week: number, opts: { deliverableId?: string; ownerName?: string } = {}) {
  const p = ds.project.get(projectId);
  if (!p) return;
  const d = (opts.deliverableId && p.deliverables.find((x) => x.id === opts.deliverableId)) || openDeliverable(p);
  if (!d) return;
  const owner = opts.ownerName ? ds.people.find((x) => x.name.toLowerCase() === opts.ownerName!.toLowerCase().trim())?.id : undefined;
  // This week and as many weeks ahead as the cadence says are promised at once; later weeks start as drafts.
  const committed = promisedOnAdd(ds, week);
  const m: Micro = {
    id: uid(d.id + '-m'), projectId, deliverableId: d.id, title: title.trim(), doneMeans: '', ownerId: owner ?? p.leadId, weight: 1,
    // Tasks by aplyd: it sits on its deliverable's workstream (every micro achievement here has one).
    ...(d.activityId ? { activityId: d.activityId } : {}),
    status: statusKey(cfg, 'commitment', committed ? 'planned' : 'draft'), targetWeek: week,
    confidence: cfg.confidence[0]?.key ?? 'high',
    commitments: committed ? [{ week, outcome: 'pending', confidence: cfg.confidence[0]?.key ?? 'high', reason: '' }] : [],
    achievedWeek: null, evidence: null, tasks: [], addedOn: ds.today,
  };
  d.micros.push(m);
}

/** Was this week's promise postponed (a later promise is waiting)? Recognised from the data, not from any wording. */
export function isPostponed(m: Micro, c: Commitment | undefined) {
  return !!c && c.outcome === 'missed' && m.commitments.some((x) => x.week > c.week && x.outcome === 'pending');
}

/** Take back exactly what this week's answer did: the later promise, the moved tasks and week, done and proof. */
function undoAnswer(cfg: Config, m: Micro, c: Commitment) {
  if (isPostponed(m, c)) {
    const later = m.commitments.filter((x) => x.week > c.week && x.outcome === 'pending');
    const moved = Math.max(...later.map((x) => x.week)) - c.week;
    m.commitments = m.commitments.filter((x) => !(x.week > c.week && x.outcome === 'pending'));
    moveTasks(cfg, m, -moved);
    m.targetWeek = c.week;
  }
  if (c.outcome === 'achieved') { m.achievedWeek = null; m.evidence = null; }
  c.outcome = 'pending';
  delete c.postponed; delete c.ahead; delete c.before;
  m.status = statusKey(cfg, 'commitment', 'active');
}

/** One tap in the weekly update: done, not done, or postpone to next week. Tapping the same choice again clears it exactly. */
export function setOutcome(cfg: Config, ds: Dataset, microId: string, week: number, choice: 'achieved' | 'missed' | 'postpone', proof?: string) {
  const m = ds.micro.get(microId);
  if (!m) return;
  let c = m.commitments.find((x) => x.week === week);
  if (!c) { c = { week, outcome: 'pending', confidence: m.confidence, reason: '' }; m.commitments.push(c); }
  const wasPostponed = isPostponed(m, c);
  const same = (choice === 'achieved' && c.outcome === 'achieved') || (choice === 'missed' && c.outcome === 'missed' && !wasPostponed) || (choice === 'postpone' && wasPostponed);
  // Done on work postponed from a week that is not over takes the postponement back (undoAnswer): done in that week.
  undoAnswer(cfg, m, c);
  if (same) { c.reason = ''; return; }
  if (choice === 'achieved') {
    for (const t of m.tasks) { if (cfg.statuses.task.find((x) => x.key === t.status)?.category !== 'done') t.doneOn = ds.today; t.status = statusKey(cfg, 'task', 'done'); }
    m.status = statusKey(cfg, 'commitment', 'done');
    if (week < ds.current) {
      // Its week is over: done now, this week, which is a fact. The week it was promised for keeps its mark, so it
      // reads "done N weeks late" (never moved back into the week it was promised for).
      c.outcome = 'missed'; c.postponed = true;
      m.commitments.push({ week: ds.current, outcome: 'achieved', confidence: m.confidence, reason: '' });
      m.achievedWeek = ds.current;
      m.targetWeek = ds.current;
      m.evidence = proof ? { label: cfg.labels.evidence ?? '', url: proof, week: ds.current } : null;
      return;
    }
    c.outcome = 'achieved';
    c.reason = '';
    m.achievedWeek = week;
    m.evidence = proof ? { label: cfg.labels.evidence ?? '', url: proof, week } : null;
  } else if (choice === 'missed') {
    c.outcome = 'missed';
    m.status = statusKey(cfg, 'commitment', 'missed');
  } else postponeFrom(cfg, ds, m, c, week > ds.current);
}

/**
 * Postpone: to the week after its own, or to this week if that has already passed (never a week that is over). Open
 * tasks move with it, keeping their weekday, and never onto a day already past.
 */
function postponeFrom(cfg: Config, ds: Dataset, m: Micro, c: Commitment, ahead = false) {
  const to = Math.max(c.week + 1, ds.current);
  c.outcome = 'missed';
  c.postponed = true;
  if (ahead) c.ahead = true;
  m.commitments.push({ week: to, outcome: 'pending', confidence: m.confidence, reason: '', auto: 'postponed' });
  m.targetWeek = to;
  m.status = statusKey(cfg, 'commitment', 'carried');
  moveTasks(cfg, m, to - c.week, ds);
  fitTasks(cfg, ds, m);
}

/**
 * The days an open task of a micro achievement may sit on. Its own week; once postponed (a week it was promised for and
 * left behind), any working day from the first day of the week it was first promised for to the last working day of
 * the week it is in now, since some of the work is often still done in the original week. Never a day already past
 * (that is for whoever moves it: a task already on a past day stays, as a fact).
 */
export function taskSpan(ds: Dataset, m: Micro): { from: string; to: string } {
  const now = microWeek(m);
  const postponed = m.commitments.some((c) => c.outcome === 'missed' && c.postponed && m.commitments.some((x) => x.week > c.week));
  const first = postponed ? Math.min(...m.commitments.map((c) => c.week)) : now;
  const wk = (w: number) => ds.weeks[Math.min(Math.max(0, w), ds.weeks.length - 1)];
  return { from: wk(first).start, to: lastWorkingDay(wk(now).start) };
}
/** The working days a task may be put on now: inside its span, from today on (its current day kept when it is earlier). */
export function taskDays(ds: Dataset, m: Micro): string[] {
  const { from, to } = taskSpan(ds, m);
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkingDay(d) && d >= ds.today) out.push(d);
  return out;
}
/** Open tasks beyond their span come back inside it: after its end to its last working day, before its start to its first. */
function fitTasks(cfg: Config, ds: Dataset, m: Micro) {
  const { from, to } = taskSpan(ds, m);
  const firstWork = (() => { for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkingDay(d)) return d; return from; })();
  for (const t of m.tasks) {
    if (cfg.statuses.task.find((x) => x.key === t.status)?.category === 'done') continue;
    if (t.dueDate > to) t.dueDate = to;
    else if (t.dueDate < from) t.dueDate = t.dueDate < ds.today ? (notPastDay(ds) < firstWork ? firstWork : notPastDay(ds)) : firstWork;
  }
}

/** Move a micro achievement to another week. Only a draft moves this way; once promised it moves only by postponing. */
export function setMicroWeek(cfg: Config, ds: Dataset, microId: string, week: number) {
  const m = ds.micro.get(microId);
  if (!m || m.commitments.length || cfg.statuses.commitment.find((x) => x.key === m.status)?.category !== 'draft') return;
  // A draft is placed in this week or later only.
  const w = Math.min(Math.max(ds.current, week), ds.weeks.length - 1);
  if (w === m.targetWeek) return;
  moveTasks(cfg, m, w - m.targetWeek, ds);
  m.targetWeek = w;
}

/** Proof can be added or replaced at any time, done or not, and is kept. */
export function setProof(ds: Dataset, microId: string, url: string) {
  const m = ds.micro.get(microId);
  if (m) m.evidence = url ? { label: '', url, week: m.achievedWeek ?? m.targetWeek } : null;
}

/** A micro achievement's confidence (and its open promise's), from the settings values. */
export function setMicroConfidence(ds: Dataset, microId: string, confidence: string) {
  const m = ds.micro.get(microId);
  if (!m) return;
  m.confidence = confidence;
  const open = [...m.commitments].reverse().find((c) => c.outcome === 'pending');
  if (open) open.confidence = confidence;
}

/** What a move means: Track measures it against the plan; Edit plan changes the plan itself (nothing reads late or moved). */
export type MoveMode = 'track' | 'plan';

/**
 * Move an open micro achievement to another week (this week onward). A draft just moves. Its state says where it is now
 * against where it was promised:
 * - Track: a promised one moved later is a postponement (one record, made by the move). Moved back to the week it was
 *   promised for while that week is not over, the postponement is taken back completely (as if it never moved); moved to
 *   a week in between, it stays one postponement, now to that week; moved earlier than promised, it simply moves.
 *   A postponement from a week already over is a fact and stays.
 * - Edit plan: the promise itself moves to the new week (no missed record, no Postponed status); records from weeks
 *   already over stay.
 * Open tasks keep their weekday and never land on a day already past; done ones stay where they were done.
 */
export function moveMicroWeek(cfg: Config, ds: Dataset, microId: string, week: number, mode: MoveMode = 'track') {
  const m = ds.micro.get(microId);
  if (!m || m.achievedWeek !== null || week < ds.current || week >= ds.weeks.length) return;
  const cat = cfg.statuses.commitment.find((x) => x.key === m.status)?.category;
  if (cat === 'done' || cat === 'dropped') return;
  const oi = m.commitments.map((c) => c.outcome).lastIndexOf('pending');
  const open = oi >= 0 ? m.commitments[oi] : undefined;
  const from = open?.week ?? m.targetWeek;
  if (week === from) return;
  if (!open) { moveTasks(cfg, m, week - m.targetWeek, ds); m.targetWeek = week; return; }
  // A postponement from a week that is not over yet (made by a move or by Postpone) can still be taken back: the earliest
  // such record just before the open promise is where it was promised.
  let origin = -1;
  for (let j = oi - 1; j >= 0; j--) {
    const c = m.commitments[j];
    if (c.outcome !== 'missed' || !c.postponed || c.week < ds.current) break;
    origin = j;
  }
  if (origin >= 0) {
    const o = m.commitments[origin];
    if (week <= o.week) {
      // Back where it was promised (or earlier): taken back completely, tasks back where they were. A postponement made
      // by a move remembers what it was before; one made by Postpone goes back to promised.
      const b = o.before ?? { status: statusKey(cfg, 'commitment', 'planned'), targetWeek: o.week };
      moveTasks(cfg, m, o.week - from);
      m.commitments.splice(origin + 1, oi - origin);
      o.outcome = 'pending'; delete o.postponed; delete o.ahead; delete o.before;
      m.status = b.status; m.targetWeek = b.targetWeek;
      if (week < o.week) { moveTasks(cfg, m, week - o.week, ds); o.week = week; m.targetWeek = week; }
      // Back to one week: a task pulled earlier or left later comes inside it.
      fitTasks(cfg, ds, m);
      return;
    }
    // Further on, or in between: still one postponement, now to this week.
    m.commitments.splice(origin + 1, oi - origin - 1);
    open.week = week;
    moveTasks(cfg, m, week - from, ds);
    m.targetWeek = week;
    fitTasks(cfg, ds, m);
    return;
  }
  if (week > from && mode === 'track') {
    const before = { status: m.status, targetWeek: m.targetWeek };
    open.outcome = 'missed'; open.postponed = true;
    // Postponed before its week began: that coming week no longer holds it, then or later.
    if (from > ds.current) open.ahead = true;
    // Made by a move while its week is not over: moving it back takes it back.
    if (from >= ds.current) open.before = before;
    m.commitments.push({ week, outcome: 'pending', confidence: m.confidence, reason: '', auto: 'postponed' });
    m.status = statusKey(cfg, 'commitment', 'carried');
  } else open.week = week;
  moveTasks(cfg, m, week - from, ds);
  m.targetWeek = week;
  // Moved earlier, a task now beyond its week comes back to that week's last working day.
  fitTasks(cfg, ds, m);
}

/**
 * Records that cannot be, left by moves before postponements could be taken back: a postponement from a week that is not
 * before where the item is promised now (moved back onto it, or past it). They are removed; an item left with no
 * postponement is promised again, not Postponed. So a red (Postponed) box always has the week it failed in before it.
 */
export function tidyPostponements(cfg: Config, ds: Dataset) {
  let n = 0;
  const catOf = (m: Micro) => cfg.statuses.commitment.find((x) => x.key === m.status)?.category;
  for (const p of ds.projects) for (const m of p.deliverables.flatMap((d) => d.micros)) {
    // Two answers only (Done, Postpone): a week recorded as plain "not done" (no later promise, not dropped or done) is
    // not an answer. It is open again, and late by the usual rule once its week is over.
    if (m.achievedWeek === null && catOf(m) !== 'dropped' && catOf(m) !== 'done') {
      const last = m.commitments.reduce<Commitment | undefined>((a, c) => (!a || c.week >= a.week ? c : a), undefined);
      if (last && last.outcome === 'missed') {
        last.outcome = 'pending'; delete last.postponed; delete last.ahead; delete last.before;
        m.status = statusKey(cfg, 'commitment', 'planned');
        n++;
      }
    }
    const oi = m.commitments.map((c) => c.outcome).lastIndexOf('pending');
    if (oi < 0) continue;
    const open = m.commitments[oi];
    const bad = m.commitments.filter((c, i) => i < oi && c.outcome === 'missed' && c.postponed && c.week >= open.week);
    if (!bad.length) continue;
    m.commitments = m.commitments.filter((c) => !bad.includes(c));
    delete open.auto;
    if (cfg.statuses.commitment.find((x) => x.key === m.status)?.category === 'carried' && !m.commitments.some((c) => c.outcome === 'missed' && c.postponed))
      m.status = statusKey(cfg, 'commitment', 'planned');
    n++;
  }
  return n;
}


/**
 * Move a micro achievement to a week (see moveMicroWeek). Outside its workstream's bar the bar stretches to cover it, in
 * the same edit, moving nothing else on it (as a hand stretch does), unless settings say a move stops at the bar's edge
 * (lockRules.outsideBar = 'refuse').
 */
/**
 * THE weeks a micro achievement may be moved to (the screen holds a drag inside them and says why; the move refuses the
 * rest): from this week to the calendar's end; inside its workstream's bar too when settings say a move stops at the bar
 * (bar is then that workstream). Otherwise the bar stretches to cover it (in settle).
 */
export function microWeeks(cfg: Config, ds: Dataset, m: Micro): { lo: number; hi: number; bar: PlanItem | null } {
  const it = m.activityId ? ds.project.get(m.projectId)?.plan.items.find((x) => x.id === m.activityId) : undefined;
  const bar = (cfg.lockRules?.outsideBar ?? 'stretch') === 'refuse' && it && it.start !== null && it.end !== null ? it : null;
  return { lo: Math.max(ds.current, bar ? bar.start! : 0), hi: Math.min(ds.weeks.length - 1, bar ? bar.end! : ds.weeks.length - 1), bar };
}
export function moveMicroWeekStretch(cfg: Config, ds: Dataset, microId: string, week: number, mode: MoveMode = 'track') {
  const m = ds.micro.get(microId);
  if (!m) return;
  const r = microWeeks(cfg, ds, m);
  if (week < r.lo || week > r.hi) return;
  moveMicroWeek(cfg, ds, microId, week, mode);
}

/** A task's due day (inside its micro achievement's week). */
export function setTaskDue(ds: Dataset, taskId: string, date: string) {
  const t = ds.task.get(taskId)?.task;
  if (t && isDay(date) && onCalendar(ds, date)) t.dueDate = date;
}

/**
 * A row changes place only when a person drags it or uses Move up / Move down. The by-week order is only the starting
 * order: before any change to a project, each workstream's order as shown is saved, so a later change of week, a
 * postponement, a tick or a reopen never moves a row. Returns true when it wrote anything.
 */
export function freezeOrder(p: Project): boolean {
  const lastWeek = microWeek;
  const all = p.deliverables.flatMap((d) => d.micros);
  let wrote = false;
  for (const ws of new Set(all.map((m) => m.activityId))) {
    const row = all.filter((m) => m.activityId === ws);
    if (row.every((m) => m.order !== undefined)) continue;
    // Same sequence the screen shows: saved order first (if any), then by week, then name.
    row.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || lastWeek(a) - lastWeek(b) || a.title.localeCompare(b.title));
    row.forEach((m, i) => { m.order = i; });
    wrote = true;
  }
  return wrote;
}

/** The week a micro achievement sits in now: its latest promise (its first target stays in targetWeek), else its planned week. */
export function microWeek(m: Micro): number {
  return m.commitments.length ? m.commitments[m.commitments.length - 1].week : m.targetWeek;
}

/** Re-order a workstream's micro achievements: the new sequence becomes their saved order. */
export function reorderMicros(ds: Dataset, projectId: string, ids: string[]) {
  const p = ds.project.get(projectId);
  if (!p) return;
  const all = p.deliverables.flatMap((d) => d.micros);
  ids.forEach((id, i) => { const m = all.find((x) => x.id === id); if (m) m.order = i; });
}

/** Re-order a micro achievement's tasks (the list order is their saved order). */
export function reorderTasks(ds: Dataset, microId: string, ids: string[]) {
  const m = ds.micro.get(microId);
  if (!m) return;
  const byId = new Map(m.tasks.map((t) => [t.id, t]));
  const next = ids.map((id) => byId.get(id)).filter((t): t is Task => !!t);
  if (next.length === m.tasks.length) m.tasks = next;
}

/** Move an open task to another open micro achievement in the same project: it takes that one's week, keeping its weekday. */
export function moveTaskTo(cfg: Config, ds: Dataset, taskId: string, toMicroId: string) {
  const hit = ds.task.get(taskId);
  const to = ds.micro.get(toMicroId);
  if (!hit || !to || hit.micro.id === to.id || hit.micro.projectId !== to.projectId) return;
  const t = hit.task;
  const from = hit.micro;
  // The same weekday in the new week when that is a working day, else that week's last working day.
  const wd = (parse(t.dueDate).getDay() - parse(ds.weeks[microWeek(from)].start).getDay() + 7) % 7;
  from.tasks = from.tasks.filter((x) => x.id !== taskId);
  const wkStart = ds.weeks[microWeek(to)].start;
  const same = addDays(wkStart, wd);
  t.dueDate = isWorkingDay(same) ? same : lastWorkingDay(wkStart);
  if (t.dueDate < ds.today) t.dueDate = notPastDay(ds);
  to.tasks.push(t);
}

export function setNextWeekConfidence(ds: Dataset, projectId: string, week: number, confidence: string) {
  const p = ds.project.get(projectId);
  if (!p) return;
  for (const d of p.deliverables) for (const m of d.micros) for (const c of m.commitments) if (c.week === week + 1) { c.confidence = confidence; m.confidence = confidence; }
  const ci = p.checkins[week];
  if (ci) ci.confidenceNext = confidence; else p.checkins[week] = { submitted: false, summary: '', confidenceNext: confidence };
}

/** Send the weekly update; anything planned for next week becomes a promise. */
export function sendUpdate(cfg: Config, ds: Dataset, projectId: string, week: number) {
  const p = ds.project.get(projectId);
  if (!p) return;
  const all = p.deliverables.flatMap((d) => d.micros);
  // A micro achievement lives in one week: anything still unanswered when the week's update is sent counts as not done.
  for (const m of all) for (const c of m.commitments) if (c.week === week && c.outcome === 'pending') { c.outcome = 'missed'; if (!c.reason) c.auto = 'no_answer'; }
  const reported = all.flatMap((m) => m.commitments.filter((c) => c.week === week && c.outcome !== 'pending'));
  const kept = reported.filter((c) => c.outcome === 'achieved').length;
  const conf = p.checkins[week]?.confidenceNext ?? cfg.confidence[0]?.key ?? 'high';
  p.checkins[week] = { submitted: true, summary: (cfg.labels.update_summary ?? '').replace('{kept}', String(kept)).replace('{n}', String(reported.length)), confidenceNext: conf };
  for (const m of all)
    if (m.achievedWeek === null && m.targetWeek <= week + 1 && !m.commitments.some((c) => c.week === week + 1) && m.status !== statusKey(cfg, 'commitment', 'dropped')) {
      if (m.commitments.some((c) => c.week === week && c.outcome === 'missed')) moveTasks(cfg, m, 1);
      m.commitments.push({ week: week + 1, outcome: 'pending', confidence: conf, reason: '', ...(m.commitments.some((c) => c.outcome === 'missed') ? { auto: 'carried' as const } : {}) });
      m.status = statusKey(cfg, 'commitment', m.commitments.some((c) => c.outcome === 'missed') ? 'carried' : 'planned');
    }
}

export function teamAsPlanned(ds: Dataset, projectId: string, week: number) {
  const p = ds.project.get(projectId);
  if (!p) return;
  for (const m of p.members) if (m.planned[week] !== undefined) m.actual[week] = m.planned[week];
}

export function renameItem(ds: Dataset, id: string, title: string) {
  const v = title.trim();
  if (!v) return;
  const p = ds.project.get(id);
  if (p) { p.name = v; return; }
  const d = ds.deliverable.get(id);
  if (d) { d.title = v; return; }
  const m = ds.micro.get(id);
  if (m) { m.title = v; return; }
  const t = ds.task.get(id)?.task;
  if (t) t.title = v;
}

export function setOwner(ds: Dataset, id: string, personId: string) {
  const m = ds.micro.get(id);
  if (m) { m.ownerId = personId; return; }
  const t = ds.task.get(id)?.task;
  if (t) t.ownerId = personId;
}

export function setDoneMeans(ds: Dataset, microId: string, text: string) {
  const m = ds.micro.get(microId);
  if (m) m.doneMeans = text;
}

export function addTask(cfg: Config, ds: Dataset, microId: string, title: string, ownerId?: string, values?: Record<string, number | string>) {
  const m = ds.micro.get(microId);
  if (!m || !title.trim()) return;
  const week = m.commitments.length ? m.commitments[m.commitments.length - 1].week : m.targetWeek;
  const t: Task = {
    id: uid(`${m.id}-t`), title: title.trim(), ownerId: ownerId ?? m.ownerId, status: statusKey(cfg, 'task', 'draft'),
    dueDate: lastWorkingDay(ds.weeks[Math.min(week, ds.weeks.length - 1)].start), effortHours: cfg.sizing.defaultTaskHours, blockedSince: null,
    ...(values && Object.keys(values).length ? { values: { ...values } } : {}),
  };
  m.tasks.push(t);
}

/** Set (or clear, with undefined) a field value on a task. */
export function setTaskValue(ds: Dataset, taskId: string, key: string, value: number | string | undefined) {
  const t = ds.task.get(taskId)?.task;
  if (!t) return;
  const v = { ...(t.values ?? {}) };
  if (value === undefined || value === '' || (typeof value === 'number' && !Number.isFinite(value))) delete v[key]; else v[key] = value;
  t.values = v;
}

/** A project's own choice for one field; null puts it back to the default. */
export function setFieldRule(ds: Dataset, projectId: string, key: string, o: import('./types').FieldOverride | null) {
  const p = ds.project.get(projectId);
  if (!p) return;
  const all = { ...(p.fieldRules ?? {}) };
  if (!o) delete all[key]; else all[key] = { ...(all[key] ?? {}), ...o };
  p.fieldRules = all;
}

export function setTaskStatus(cfg: Config, ds: Dataset, taskId: string, status: string) {
  const hit = ds.task.get(taskId);
  const t = hit?.task;
  if (!t) return;
  const was = cfg.statuses.task.find((s) => s.key === t.status)?.category;
  const now = cfg.statuses.task.find((s) => s.key === status)?.category;
  // Unticking a finished task removes what was answered when it was marked done.
  if (was === 'done' && now !== 'done' && t.values) {
    const p = ds.project.get(hit!.micro.projectId);
    const doneKeys = cfg.fields.filter((f) => f.level === 'task' && ((p?.fieldRules?.[f.key]?.ask ?? f.ask) === 'done')).map((f) => f.key);
    const v = { ...t.values };
    for (const k of doneKeys) delete v[k];
    t.values = v;
  }
  t.status = status;
  t.blockedSince = cfg.statuses.task.find((s) => s.key === status)?.category === 'blocked' ? (t.blockedSince ?? ds.today) : null;
  // The day it was ticked done, so "done N days late" is exact; unticking forgets it.
  if (now === 'done' && was !== 'done') t.doneOn = ds.today;
  if (now !== 'done') t.doneOn = undefined;
}

export function addDeliverable(cfg: Config, ds: Dataset, projectId: string, title: string) {
  const p = ds.project.get(projectId);
  if (!p) return;
  p.deliverables.push({
    id: uid(`${projectId}-d`), projectId, title: title.trim(), ownerId: p.leadId, status: statusKey(cfg, 'deliverable', 'draft'), weight: 1,
    startDate: ds.weeks[ds.current].start, baseline: p.endDate, deliveredOn: null, micros: [],
  });
}

export function setPortfolioNote(ds: Dataset, key: string, text: string) {
  ds.portfolioNotes.set(key, text);
}

/** A new project from three answers: name, portfolio, template. The template draws the plan; a blank one starts empty. */
export function createProject(cfg: Config, ds: Dataset, a: { name: string; portfolio: string; template: string; leadId: string; startWeek?: number; custom?: Record<string, string> }): string | null {
  if (!a.name.trim()) return null;
  const id = uid('p');
  const start = Math.min(Math.max(0, a.startWeek ?? ds.current), ds.weeks.length - 20);
  const friday = (w: number) => endOfWeek(ds, w);
  const members = a.leadId ? [{ personId: a.leadId, role: cfg.labels.lead_role ?? '', planned: {} as Record<number, number>, actual: {} as Record<number, number> }] : [];
  const p: Project = {
    id, name: a.name.trim(), client: '', type: '', portfolio: a.portfolio, leadId: a.leadId, custom: { ...(a.custom ?? {}) },
    status: statusKey(cfg, 'project', 'draft'), startWeek: start, endWeek: start,
    startDate: ds.weeks[start].start, endDate: friday(start),
    members, unplanned: [], blockers: [], checkins: {}, openSeats: [], deliverables: [],
    plan: { items: [], agreed: false },
  };
  ds.projects.unshift(p);
  if (a.template) applyTemplate(cfg, ds, id, a.template, start);
  return id;
}

/** Start an empty plan from a template (the "Start from:" line on an empty plan): its phases, workstreams and deliverables. */
export function applyTemplate(cfg: Config, ds: Dataset, projectId: string, template: string, startWeek?: number) {
  const p = ds.project.get(projectId) ?? ds.projects.find((x) => x.id === projectId);
  const tpl = cfg.templates.find((x) => x.key === template);
  if (!p || !tpl || p.plan.items.length || p.deliverables.length) return;
  const id = p.id;
  // Picked on or before this week's update day: it starts this week; after that day it starts next week.
  const first = startWeek ?? (ds.today > updateDayOf(cfg, ds) ? ds.current + 1 : ds.current);
  const start = Math.min(Math.max(0, first), ds.weeks.length - 20);
  const weeks = tpl.durationWeeks;
  const friday = (w: number) => endOfWeek(ds, w);
  for (const m of p.members) for (let w = start; w < start + weeks; w++) if (m.personId === p.leadId) m.planned[w] = cfg.utilization.newLeadPct;
  const deliverables: Deliverable[] = tpl.deliverables.map((td, di) => {
    const did = `${id}-d${di + 1}`;
    const span = Math.max(1, td.dueWeek - td.startWeek);
    return {
      id: did, projectId: id, title: td.title, ownerId: p.leadId, status: statusKey(cfg, 'deliverable', 'draft'),
      weight: td.micro.reduce((s2, x) => s2 + x.weight, 0) || 1, startDate: ds.weeks[start + td.startWeek]?.start ?? ds.weeks[start].start,
      baseline: friday(start + td.dueWeek - 1), deliveredOn: null, drawnOn: ds.today,
      micros: td.micro.map((tm, j): Micro => ({
        id: `${did}-m${j + 1}`, projectId: id, deliverableId: did, title: tm.title, doneMeans: tm.doneMeans, ownerId: p.leadId,
        weight: tm.weight, status: statusKey(cfg, 'commitment', 'draft'),
        targetWeek: start + td.startWeek + Math.floor((j * span) / td.micro.length),
        confidence: cfg.confidence[0]?.key ?? 'high', commitments: [], achievedWeek: null, evidence: null, tasks: [], addedOn: ds.today,
      })),
    };
  });
  p.deliverables = deliverables;
  p.plan = planFromTemplate(cfg, tpl, id, start, deliverables, false);
  // Drawn now: planned dates follow until the end of the next weekly update day. Phases take the colours in order.
  for (const it of p.plan.items) if (it.start !== null && it.end !== null && !isBandLevel(cfg, it.level)) { it.plannedStart = it.start; it.plannedEnd = it.end; it.drawnOn = ds.today; }
  const bandKeys = new Set(cfg.levels.filter((l) => l.shape === 'band').map((l) => l.key));
  p.plan.items.filter((it) => bandKeys.has(it.level)).forEach((it, i) => { if (cfg.phaseColors?.length) it.color = cfg.phaseColors[i % cfg.phaseColors.length].key; });
  p.type = tpl.key;
  p.openSeats = [...tpl.roles];
  p.status = statusKey(cfg, 'project', 'active');
  p.startWeek = start; p.endWeek = start + weeks - 1;
  p.startDate = ds.weeks[start].start; p.endDate = friday(start + weeks - 1);
  // The same rule as typed ones: this week's are promises at once, any coming week's start as drafts.
  for (const m of deliverables.flatMap((d) => d.micros)) if (promisedOnAdd(ds, m.targetWeek)) {
    m.commitments.push({ week: m.targetWeek, outcome: 'pending', confidence: cfg.confidence[0]?.key ?? 'high', reason: '' });
    m.status = statusKey(cfg, 'commitment', 'planned');
  }
}

/** Can a project be removed? Only while it is empty: nothing drawn on its plan and no deliverables. */
export function canRemoveProject(ds: Dataset, projectId: string) {
  const p = ds.project.get(projectId);
  return !!p && !p.plan.items.length && !p.deliverables.length;
}
export function removeProject(ds: Dataset, projectId: string) {
  if (!canRemoveProject(ds, projectId)) return;
  ds.projects = ds.projects.filter((x) => x.id !== projectId);
}

// ───────────── the plan ─────────────

/**
 * THE reader for dates typed or pasted on an add line (phases and workstreams alike), as weeks: a date written
 * 2027-01-15, 15/01/2027 (day first) or 15 Jan 2027. One date = that week only; none, or one that cannot be read or is
 * off the calendar = no dates (the row is added without a bar).
 */
export function typedWeeks(ds: Dataset, from?: string, to?: string): { a: number | null; b: number | null } {
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const read = (v?: string): number | null => {
    const x = v?.trim() ?? '';
    let k: RegExpExecArray | null;
    let ymd: [number, number, number] | null = null;
    if ((k = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(x))) ymd = [+k[1], +k[2], +k[3]];
    else if ((k = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(x))) ymd = [+k[3], +k[2], +k[1]];
    else if ((k = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})$/.exec(x)) && MON.includes(k[2].toLowerCase())) ymd = [+k[3], MON.indexOf(k[2].toLowerCase()) + 1, +k[1]];
    if (!ymd) return null;
    const iso = `${ymd[0]}-${String(ymd[1]).padStart(2, '0')}-${String(ymd[2]).padStart(2, '0')}`;
    if (!isDay(iso)) return null;
    const w = ds.weeks.findIndex((wk) => wk.start <= iso && iso <= wk.end);
    return w >= 0 ? w : null;
  };
  const a = read(from), b = read(to);
  if (a === null && b === null) return { a: null, b: null };
  const x = a ?? b!, y = b ?? a!;
  return { a: Math.min(x, y), b: Math.max(x, y) };
}

/**
 * Add a band or bar row (phase, workstream, or a level added in settings) by typing its name. Dates are both given or
 * both left out, earliest first. A bar gets planned dates the moment it is drawn (free to correct until the end of the
 * next weekly update day); a band is a plain period and has none. A phase takes its colour here (addPhase).
 */
export function addPlanItem(cfg: Config, ds: Dataset, projectId: string, level: string, name: string, start: number | null = null, end: number | null = null) {
  const p = ds.project.get(projectId);
  if (!p || !name.trim() || !cfg.levels.some((l) => l.key === level && (l.shape === 'band' || l.shape === 'bar'))) return null;
  let a = start === null ? null : inCal(ds, start), b = end === null ? null : inCal(ds, end);
  if (a === null || b === null) a = b = null;
  else if (a > b) [a, b] = [b, a];
  // A band without dates could never be drawn or removed: it starts this week, as long as settings say.
  if (isBandLevel(cfg, level) && a === null) { a = ds.current; b = inCal(ds, ds.current + Math.max(1, cfg.views.timeline.newPhaseWeeks) - 1); }
  const id = uid(`${projectId}-i`);
  const it: PlanItem = { id, level, name: name.trim(), start: a, end: b };
  if (isBandLevel(cfg, level)) it.color = nextPhaseColor(cfg, p, level);
  else if (a !== null && b !== null) { it.plannedStart = a; it.plannedEnd = b; it.drawnOn = ds.today; }
  p.plan.items.push(it);
  return id;
}

/**
 * Planned dates set themselves. Everything gets planned dates the moment it is drawn; they follow it until the end of
 * the next weekly update day (the one cadence setting) and are fixed after that. Once fixed, a move keeps them: the bar
 * shows its outline, a deliverable shows ↔, and lateness counts from the plan. Drawn at project start = already fixed.
 */
/** The weekly update day on or after a date: the last day something drawn then is still free to correct. */
export function fixDay(cfg: Config, drawnOn: string) {
  const day = parse(drawnOn).getDay();
  return addDays(drawnOn, (cfg.cadence.checkinDay - day + 7) % 7);
}
const fixedSince = (cfg: Config, ds: Dataset, drawnOn: string | undefined) => !drawnOn || ds.today > fixDay(cfg, drawnOn);
/** Are a bar's planned dates fixed? A band (phase) has no planned dates, so never. */
export function itemFixed(cfg: Config, ds: Dataset, it: PlanItem) {
  return !isBandLevel(cfg, it.level) && fixedSince(cfg, ds, it.drawnOn);
}
export function deliverableFixed(cfg: Config, ds: Dataset, d: Deliverable) {
  return fixedSince(cfg, ds, d.drawnOn);
}
/**
 * THE rule for what a bar covers: the weeks of the work on its row — every micro achievement not dropped (where it sits
 * now) and every deliverable (delivered: the day it was delivered; else its date). Used by the first drawing and by
 * settle after every change; nothing else decides it.
 */
export function rowWeeks(cfg: Config, ds: Dataset, p: Project, itemId: string): number[] {
  const ms = p.deliverables.flatMap((d) => d.micros).filter((m) => m.activityId === itemId && !isDropped(cfg, m));
  return [...ms.map((m) => anchorWeek(cfg, m) ?? m.targetWeek), ...p.deliverables.filter((d) => d.activityId === itemId).map((d) => deliverableWeek(ds, d))];
}

/** Where a micro achievement sits now: the week it was done, else the latest week it was promised for; null = not promised. */
function anchorWeek(cfg: Config, m: Micro): number | null {
  if (cfg.statuses.commitment.find((x) => x.key === m.status)?.category === 'dropped') return null;
  if (m.achievedWeek !== null) return m.achievedWeek;
  return m.commitments.length ? Math.max(...m.commitments.map((c) => c.week)) : null;
}

/**
 * A bar covers what is on it. What is promised, done or delivered stays where it is, so the bar may not start
 * after the earliest of them or end before the latest. lo/hi = those weeks (null = nothing holds it), with what holds it.
 */
export type MoveLimits = { lo: number | null; hi: number | null; loWhy: StopWhy | null; hiWhy: StopWhy | null };
export type StopWhy = { kind: 'promised' | 'done'; n: number } | { kind: 'delivered'; name: string };
export function moveLimits(cfg: Config, ds: Dataset, projectId: string, itemId: string): MoveLimits {
  const p = ds.project.get(projectId);
  const out: MoveLimits = { lo: null, hi: null, loWhy: null, hiWhy: null };
  if (!p) return out;
  const pins: { w: number; why: StopWhy }[] = [];
  const ms = p.deliverables.flatMap((d) => d.micros).filter((m) => m.activityId === itemId);
  const byWeek = new Map<number, { promised: number; done: number }>();
  for (const m of ms) {
    const w = anchorWeek(cfg, m);
    if (w === null) continue;
    const e = byWeek.get(w) ?? { promised: 0, done: 0 };
    if (m.achievedWeek !== null) e.done++; else e.promised++;
    byWeek.set(w, e);
  }
  for (const [w, e] of byWeek) pins.push({ w, why: e.promised ? { kind: 'promised', n: e.promised } : { kind: 'done', n: e.done } });
  for (const d of p.deliverables) if (d.activityId === itemId && d.deliveredOn) pins.push({ w: deliverableWeek(ds, d), why: { kind: 'delivered', name: d.title } });
  if (!pins.length) return out;
  const first = pins.reduce((a, b2) => (b2.w < a.w ? b2 : a));
  const last = pins.reduce((a, b2) => (b2.w > a.w ? b2 : a));
  return { lo: first.w, hi: last.w, loWhy: first.why, hiWhy: last.why };
}

/**
 * How far a whole bar may move: not past its first or last held week. A bar that already has held work on both sides
 * of it (work done after its end, say) cannot cover both, so it does not move at all.
 */
export function clampShift(shift: number, start: number, end: number, lim: MoveLimits) {
  const most = lim.lo !== null ? lim.lo - start : Infinity;
  const least = lim.hi !== null ? lim.hi - end : -Infinity;
  if (least > most) return 0;
  return Math.max(least, Math.min(most, shift));
}

/**
 * Move a whole bar (mode "move") or stretch one end (mode "resize"). While its dates are free the planned dates follow;
 * once fixed they stay and the move is written in its history. A whole-bar move carries its undelivered deliverables and
 * its micro achievements not yet promised by the same number of weeks; stretching moves nothing else. The bar is held so
 * it still covers what is promised, done or delivered on it.
 */
// opts.plan (Edit plan): the planned dates move with it, so nothing reads earlier or later than planned afterwards.
export function setItemWeeks(cfg: Config, ds: Dataset, projectId: string, itemId: string, start: number, end: number, opts: { mode?: 'move' | 'resize'; plan?: boolean } = {}) {
  const p = ds.project.get(projectId);
  const it = p?.plan.items.find((x) => x.id === itemId);
  if (!p || !it) return;
  // Kept inside the calendar, whatever the drag reported.
  const clamp = (w: number) => Math.min(ds.weeks.length - 1, Math.max(0, w));
  let [a, b] = start <= end ? [clamp(start), clamp(end)] : [clamp(end), clamp(start)];
  // First drawing of a bar: these become its planned dates, free to correct until fixed.
  if (it.start === null || it.end === null) {
    // Tasks by aplyd: a bar covers what is on it, from its first drawing too. Work already on the row (put there before
    // the bar was drawn) stretches the drawing to reach it.
    const on = rowWeeks(cfg, ds, p, itemId);
    if (on.length) { a = Math.min(a, ...on); b = Math.max(b, ...on); }
    it.start = a; it.end = b;
    if (!isBandLevel(cfg, it.level)) { it.plannedStart = a; it.plannedEnd = b; it.drawnOn = ds.today; }
    return;
  }
  const mode = opts.mode ?? (a - it.start === b - it.end ? 'move' : 'resize');
  // Held so it still covers what is promised, done or delivered.
  const lim = moveLimits(cfg, ds, projectId, itemId);
  if (mode === 'move') {
    const shift = clampShift(a - it.start, it.start, it.end, lim);
    a = it.start + shift; b = it.end + shift;
  } else {
    // Stretching one end limits only that end.
    if (a !== it.start && lim.lo !== null && a > lim.lo) a = lim.lo;
    if (b !== it.end && lim.hi !== null && b < lim.hi) b = lim.hi;
  }
  if (a === it.start && b === it.end) return;
  const shift = mode === 'move' ? a - it.start : 0;
  setBarDates(cfg, ds, it, a, b, !!opts.plan);
  if (shift) {
    // What is on it and not yet promised or delivered goes with it, never into a week or day already over.
    for (const d of p.deliverables) if (d.activityId === itemId && !d.deliveredOn) setDeliverableDate(cfg, ds, d.id, notPastEnd(ds, addDays(d.baseline, shift * 7)), opts.plan);
    for (const m of p.deliverables.flatMap((d) => d.micros)) {
      if (m.activityId !== itemId || anchorWeek(cfg, m) !== null || m.achievedWeek !== null || m.commitments.length || isDropped(cfg, m)) continue;
      const w = Math.max(ds.current, clamp(m.targetWeek + shift));
      moveTasks(cfg, m, w - m.targetWeek, ds);
      m.targetWeek = w;
    }
  }
}

/**
 * THE rule for giving a row new dates. Free (or Edit plan): the planned dates follow. Fixed: they stay where they were,
 * so the row reads earlier or later than planned. A band (phase) has no planned dates at all.
 */
function setBarDates(cfg: Config, ds: Dataset, it: PlanItem, a: number, b: number, plan: boolean) {
  const band = isBandLevel(cfg, it.level);
  const fixed = !band && itemFixed(cfg, ds, it) && !plan;
  if (fixed && (it.plannedStart === undefined || it.plannedEnd === undefined)) { it.plannedStart = it.start ?? a; it.plannedEnd = it.end ?? b; }
  it.start = a;
  it.end = b;
  if (band) { delete it.plannedStart; delete it.plannedEnd; delete it.drawnOn; }
  else if (!fixed) { it.plannedStart = a; it.plannedEnd = b; }
}

/**
 * Settle the plan after a change: run once at the end of every change, on the screen and again on the server, so each
 * rule below holds after every action without each action having to remember it.
 *  - Promises make themselves (this week's drafts are promised; old postponement records are tidied).
 *  - A bar covers its work: work now outside a workstream's bar (added, moved, postponed, reopened, a deliverable moved
 *    or delivered late) stretches the bar to reach it, by the same rule as a hand stretch (setBarDates).
 * mode: 'plan' when the change was made in Edit plan (planned dates follow), else 'track'.
 */
export function settle(cfg: Config, ds: Dataset, projectId: string, mode: 'track' | 'plan' = 'track') {
  const p = ds.project.get(projectId);
  if (!p) return;
  tidyPostponements(cfg, ds);
  autoPromise(cfg, ds, p.deliverables.flatMap((d) => d.micros));
  coverWork(cfg, ds, projectId, mode);
}

/**
 * THE cover rule applied to every bar: a workstream's bar reaches every week its work is in (rowWeeks). Run after every
 * change (in settle) and whenever a plan is read, so a plan saved before this rule (or by an older screen) is shown,
 * and kept, the way the rule says: no later change moves a bar by surprise.
 */
export function coverWork(cfg: Config, ds: Dataset, projectId: string, mode: 'track' | 'plan' = 'track') {
  const p = ds.project.get(projectId);
  if (!p) return;
  for (const it of p.plan.items) {
    if (it.start === null || it.end === null || isBandLevel(cfg, it.level)) continue;
    const on = rowWeeks(cfg, ds, p, it.id);
    if (!on.length) continue;
    const a = Math.min(it.start, ...on), b = Math.max(it.end, ...on);
    if (a !== it.start || b !== it.end) setBarDates(cfg, ds, it, a, b, mode === 'plan');
  }
}

export function renamePlanItem(ds: Dataset, projectId: string, itemId: string, name: string) {
  const it = ds.project.get(projectId)?.plan.items.find((x) => x.id === itemId);
  if (it && name.trim()) it.name = name.trim();
}

/**
 * What keeps a plan row from being removed (null = nothing): something delivered on it, or work on it that was ever
 * promised — done, still promised, or dropped (dropped work stays on record).
 */
export type RemoveBlock = 'delivered' | 'done' | 'promised' | 'dropped';
export function removeBlock(cfg: Config, ds: Dataset, projectId: string, itemId: string): RemoveBlock | null {
  const p = ds.project.get(projectId);
  if (!p) return null;
  if (p.deliverables.some((d) => d.activityId === itemId && d.deliveredOn)) return 'delivered';
  const ms = p.deliverables.flatMap((d) => d.micros).filter((m) => m.activityId === itemId);
  if (ms.some((m) => m.achievedWeek !== null)) return 'done';
  if (ms.some((m) => m.commitments.length && !isDropped(cfg, m))) return 'promised';
  if (ms.some((m) => m.commitments.length)) return 'dropped';
  return null;
}
export const canRemovePlanItem = (cfg: Config, ds: Dataset, projectId: string, itemId: string) => removeBlock(cfg, ds, projectId, itemId) === null;

/** Open tasks of removed micro achievements go back to "Not in the plan yet"; done ones simply leave the plan. */
function tasksBack(cfg: Config, p: Project, ms: Micro[]) {
  for (const m of ms) for (const t of m.tasks) if (cfg.statuses.task.find((x) => x.key === t.status)?.category !== 'done') p.unplanned.push(t);
}

/** Remove a plan row. A workstream goes with its drafts and its undelivered deliverables (Undo brings them back). */
export function deletePlanItem(cfg: Config, ds: Dataset, projectId: string, itemId: string) {
  const p = ds.project.get(projectId);
  if (!p || !p.plan.items.some((x) => x.id === itemId) || removeBlock(cfg, ds, projectId, itemId)) return;
  p.plan.items = p.plan.items.filter((x) => x.id !== itemId);
  for (const x of p.plan.items) { if (x.parentId === itemId) x.parentId = undefined; if (x.after === itemId) x.after = undefined; }
  tasksBack(cfg, p, p.deliverables.flatMap((d) => d.micros).filter((m) => m.activityId === itemId));
  p.deliverables = p.deliverables.filter((d) => d.activityId !== itemId);
  for (const d of p.deliverables) d.micros = d.micros.filter((m) => m.activityId !== itemId);
}

/** A phase's colour: the one chosen, else the list's colour for its place among the phases (saved data may have none). */
export function phaseColorOf(cfg: Config, p: Project, it: PlanItem) {
  const list = cfg.phaseColors ?? [];
  if (!list.length) return null;
  const chosen = it.color ? list.find((c) => c.key === it.color) : undefined;
  if (chosen) return chosen;
  const i = p.plan.items.filter((x) => x.level === it.level).findIndex((x) => x.id === it.id);
  return list[Math.max(0, i) % list.length];
}
/** The colour a new phase takes by itself: the first in the list no phase on the project uses; when all are used, by order. */
export function nextPhaseColor(cfg: Config, p: Project, level: string) {
  const list = cfg.phaseColors ?? [];
  if (!list.length) return undefined;
  const phases = p.plan.items.filter((x) => x.level === level);
  const used = new Set(phases.map((x) => phaseColorOf(cfg, p, x)?.key));
  return (list.find((c) => !used.has(c.key)) ?? list[phases.length % list.length]).key;
}
export function setPhaseColor(cfg: Config, ds: Dataset, projectId: string, itemId: string, color: string) {
  const it = ds.project.get(projectId)?.plan.items.find((x) => x.id === itemId);
  if (it && isBandLevel(cfg, it.level) && (cfg.phaseColors ?? []).some((c) => c.key === color)) it.color = color;
}

export function setAfter(ds: Dataset, projectId: string, itemId: string, afterId: string) {
  const it = ds.project.get(projectId)?.plan.items.find((x) => x.id === itemId);
  if (it) it.after = afterId || undefined;
}

/** Tasks by aplyd: move a row one place up (-1) or down (1) among the rows of its own level (the new order is saved). */
export function movePlanItem(ds: Dataset, projectId: string, itemId: string, by: -1 | 1) {
  const p = ds.project.get(projectId);
  if (!p) return;
  const items = p.plan.items;
  const i = items.findIndex((x) => x.id === itemId);
  if (i < 0) return;
  const level = items[i].level;
  let j = i + by;
  while (j >= 0 && j < items.length && items[j].level !== level) j += by;
  if (j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
}

/**
 * THE rule for which phase a workstream is in: the phase its bar starts in. When phases overlap there, the person picks
 * one (setItemPhase) and that choice holds while it still covers the start; until then `choices` lists the phases to
 * pick from. No bar yet, or no phase at its start: no phase.
 */
export function phaseOf(cfg: Config, p: Project, it: PlanItem): { phase: PlanItem | null; choices: PlanItem[] } {
  if (it.start === null) return { phase: null, choices: [] };
  const at = p.plan.items.filter((x) => isBandLevel(cfg, x.level) && x.start !== null && x.end !== null && x.start <= it.start! && it.start! <= x.end)
    .sort((x, y) => x.start! - y.start! || x.end! - y.end!);
  if (at.length <= 1) return { phase: at[0] ?? null, choices: [] };
  return { phase: at.find((x) => x.id === it.parentId) ?? null, choices: at };
}

/** Pick the phase a workstream counts toward, where phases overlap at its start ('' = take the choice back). */
export function setItemPhase(cfg: Config, ds: Dataset, projectId: string, itemId: string, phaseId: string) {
  const p = ds.project.get(projectId);
  const it = p?.plan.items.find((x) => x.id === itemId);
  if (!p || !it || isBandLevel(cfg, it.level)) return;
  if (phaseId && !phaseOf(cfg, p, it).choices.some((x) => x.id === phaseId)) return;
  it.parentId = phaseId || undefined;
}

/** Place a deliverable on an activity row at the end of a week. */
export function placeDeliverable(cfg: Config, ds: Dataset, projectId: string, activityId: string, when: number | string, title: string) {
  const p = ds.project.get(projectId);
  if (!p || !title.trim()) return;
  // A date, or the end (Friday) of a week.
  if (typeof when === 'string' && !(isDay(when) && onCalendar(ds, when))) return;
  const date = typeof when === 'string' ? when : endOfWeek(ds, when);
  const wk = ds.weeks.find((w) => w.start <= date && date <= w.end) ?? ds.weeks[ds.current];
  p.deliverables.push({
    id: uid(`${projectId}-d`), projectId, activityId, title: title.trim(), ownerId: p.leadId, status: statusKey(cfg, 'deliverable', 'draft'), weight: 1,
    startDate: wk.start, baseline: date, deliveredOn: null, micros: [], drawnOn: ds.today,
  });
}

/**
 * Give a deliverable another date. While its date is free this re-plans it; once fixed the move is kept as a change:
 * its planned date is remembered (↔) and lateness is counted from the plan.
 */
// plan (Edit plan): its planned date moves with it, so it never reads as moved from plan.
export function setDeliverableDate(cfg: Config, ds: Dataset, deliverableId: string, date: string, plan = false) {
  const d = ds.deliverable.get(deliverableId);
  const p = d ? ds.project.get(d.projectId) : undefined;
  // Delivered is a fact: its date no longer changes (take the delivery back first).
  if (!d || !p || !isDay(date) || !onCalendar(ds, date) || date === d.baseline || d.deliveredOn) return;
  if (plan || !deliverableFixed(cfg, ds, d)) d.agreedDate = undefined;
  else if (d.agreedDate === undefined) d.agreedDate = d.baseline;
  if (d.agreedDate === date) d.agreedDate = undefined;
  d.baseline = date;
}

/** Move a deliverable marker to the end of another week. */
export function moveDeliverable(cfg: Config, ds: Dataset, deliverableId: string, week: number, plan = false) {
  setDeliverableDate(cfg, ds, deliverableId, endOfWeek(ds, week), plan);
}

/** Which deliverable a micro achievement counts toward. */
export function setMicroDeliverable(ds: Dataset, microId: string, deliverableId: string) {
  const m = ds.micro.get(microId);
  const to = ds.deliverable.get(deliverableId);
  const from = m ? ds.deliverable.get(m.deliverableId) : undefined;
  if (!m || !to || !from || from === to) return;
  from.micros = from.micros.filter((x) => x.id !== microId);
  to.micros.push(m);
  m.deliverableId = to.id;
}


/**
 * A person on the project from an id, or from a name typed or pasted (only when exactly one person has that name; two
 * people with one name must be picked from the list).
 */
export function personOf(ds: Dataset, p: Project, who: string): string | undefined {
  if (ds.person.has(who)) return who;
  const n = who.toLowerCase().trim();
  const hits = ds.people.filter((x) => x.name.toLowerCase() === n && p.members.some((mm) => mm.personId === x.id));
  return hits.length === 1 ? hits[0].id : undefined;
}

/** Type a micro achievement into an activity's week. It counts toward the next deliverable on that row. */
export function addMicroInCell(cfg: Config, ds: Dataset, projectId: string, activityId: string, week: number, title: string, owner?: string, values?: Record<string, string | number>) {
  const p = ds.project.get(projectId);
  if (!p || !title.trim()) return;
  const onRow = p.deliverables.filter((d) => d.activityId === activityId).sort((a, b) => a.baseline.localeCompare(b.baseline));
  // The next deliverable by date that is not yet delivered; never a delivered one if any other is open.
  let d = onRow.find((x) => x.baseline >= ds.weeks[week].start && !x.deliveredOn) ?? [...onRow].reverse().find((x) => !x.deliveredOn) ?? onRow[onRow.length - 1];
  if (!d) {
    // No deliverable on this row yet: hold the work under one named after the activity, at the bar's end.
    const act = p.plan.items.find((x) => x.id === activityId);
    placeDeliverable(cfg, ds, projectId, activityId, act?.end ?? week, act?.name ?? title);
    d = p.deliverables[p.deliverables.length - 1];
  }
  const ownerId = owner ? personOf(ds, p, owner) : undefined;
  // This week and as many weeks ahead as the cadence says are promised at once; later weeks start as drafts.
  const committed = promisedOnAdd(ds, week);
  // (The bar stretches to cover it in settle, by the one rule for every change.)
  // New items go to the end of a saved order.
  const rowMicros = p.deliverables.flatMap((x) => x.micros).filter((x) => x.activityId === activityId);
  const order = rowMicros.some((x) => x.order !== undefined) ? Math.max(...rowMicros.map((x) => x.order ?? -1)) + 1 : undefined;
  d.micros.push({ ...(order !== undefined ? { order } : {}),
    id: uid(`${d.id}-m`), projectId, deliverableId: d.id, activityId, title: title.trim(), doneMeans: '', ownerId: ownerId ?? p.leadId, weight: 1,
    status: statusKey(cfg, 'commitment', committed ? 'planned' : 'draft'), targetWeek: week, confidence: cfg.confidence[0]?.key ?? 'high',
    commitments: committed ? [{ week, outcome: 'pending', confidence: cfg.confidence[0]?.key ?? 'high', reason: '' }] : [],
    achievedWeek: null, evidence: null, tasks: [], addedOn: ds.today, ...(values && Object.keys(values).length ? { values: { ...values } } : {}),
  });
}

export { planLevels };

// ───────────── items waiting on someone ─────────────

export function settleBlocker(ds: Dataset, projectId: string, blockerId: string) {
  const b = ds.project.get(projectId)?.blockers.find((x) => x.id === blockerId);
  if (b) b.resolvedOn = ds.today;
}

export function handBlocker(ds: Dataset, projectId: string, blockerId: string, to: { role: 'ceo' | 'manager' | 'client' | 'lead'; name: string }) {
  const b = ds.project.get(projectId)?.blockers.find((x) => x.id === blockerId);
  if (b) { b.needsRole = to.role; b.needs = to.name; }
}

// ───────────── weekly update details ─────────────

/** The reason chosen after "Not done", and what happens next: postpone or drop. */
export function setMissReason(cfg: Config, ds: Dataset, microId: string, week: number, reason: string, next: 'postpone' | 'drop' | null) {
  const m = ds.micro.get(microId);
  if (!m) return;
  const c = m.commitments.find((x) => x.week === week);
  if (!c) return;
  // Only the reason changes when it is already postponed and stays so.
  if (next === 'postpone' && isPostponed(m, c)) { c.reason = reason; return; }
  undoAnswer(cfg, m, c);
  c.outcome = 'missed';
  c.reason = reason;
  if (next === 'postpone') postponeFrom(cfg, ds, m, c);
  else if (next === 'drop') { c.outcome = 'dropped'; m.status = statusKey(cfg, 'commitment', 'dropped'); }
  else m.status = statusKey(cfg, 'commitment', 'missed');
}

/** The words for why a promise exists or was missed: what the person chose, else the app's own reason from labels. */
export function reasonText(cfg: Config, c: Commitment) {
  return c.reason || (c.auto ? cfg.labels[`reason_${c.auto}`] ?? '' : '');
}

export function setTaskProof(ds: Dataset, taskId: string, proof: string) {
  const t = ds.task.get(taskId)?.task;
  if (t) t.proof = proof || null;
}

export function setProjectStatus(ds: Dataset, projectId: string, status: string) {
  const p = ds.project.get(projectId);
  if (p) p.status = status;
}

export function setCustom(ds: Dataset, projectId: string, field: string, value: string) {
  const p = ds.project.get(projectId);
  if (p) p.custom = { ...p.custom, [field]: value };
}

export function setMicroStatus(ds: Dataset, microId: string, status: string) {
  const m = ds.micro.get(microId);
  if (m) m.status = status;
}

/** Fill an open seat (or the project manager seat) with a person, booked for the rest of the project. */
export function fillSeat(cfg: Config, ds: Dataset, projectId: string, seat: string, personId: string, asLead = false) {
  const p = ds.project.get(projectId);
  if (!p || !personId) return;
  if (asLead) p.leadId = personId;
  if (!p.members.some((m) => m.personId === personId)) {
    const m = { personId, role: asLead ? cfg.labels.lead_role ?? '' : seat, planned: {} as Record<number, number>, actual: {} as Record<number, number> };
    for (let w = Math.max(p.startWeek, ds.current); w <= p.endWeek; w++) m.planned[w] = asLead ? cfg.utilization.newLeadPct : cfg.utilization.newMemberPct;
    p.members.push(m);
  }
  if (!asLead && p.openSeats) {
    const i = p.openSeats.indexOf(seat);
    if (i >= 0) p.openSeats.splice(i, 1);
  }
}

// ───────────── removing what was added ─────────────

/** Remove a task. */
export function removeTask(ds: Dataset, taskId: string) {
  const hit = ds.task.get(taskId);
  if (!hit) return;
  hit.micro.tasks = hit.micro.tasks.filter((t) => t.id !== taskId);
  ds.task.delete(taskId);
}

/** Remove a micro achievement that is still a draft (never promised); promised ones are dropped instead. */
/** Drop a promised micro achievement: kept on record as Dropped (its latest open promise reads as dropped). */
export function dropMicro(cfg: Config, ds: Dataset, microId: string) {
  const m = ds.micro.get(microId);
  if (!m || m.achievedWeek !== null) return;
  const open = [...m.commitments].reverse().find((c) => c.outcome === 'pending');
  if (open) open.outcome = 'dropped';
  m.status = statusKey(cfg, 'commitment', 'dropped');
}

export function removeMicro(cfg: Config, ds: Dataset, microId: string) {
  const m = ds.micro.get(microId);
  if (!m || m.commitments.length || cfg.statuses.commitment.find((x) => x.key === m.status)?.category !== 'draft') return;
  const d = ds.deliverable.get(m.deliverableId);
  const p = ds.project.get(m.projectId);
  if (p) tasksBack(cfg, p, [m]);
  if (d) d.micros = d.micros.filter((x) => x.id !== microId);
  ds.micro.delete(microId);
}

/** Remove a deliverable while nothing on it has been promised; its draft micro achievements go with it. */
export function removeDeliverable(cfg: Config, ds: Dataset, deliverableId: string) {
  const d = ds.deliverable.get(deliverableId);
  const p = d ? ds.project.get(d.projectId) : undefined;
  if (!d || !p || d.deliveredOn || d.micros.some((m) => m.commitments.length)) return;
  tasksBack(cfg, p, d.micros);
  p.deliverables = p.deliverables.filter((x) => x.id !== deliverableId);
  ds.deliverable.delete(deliverableId);
  for (const m of d.micros) ds.micro.delete(m.id);
}

/** Can a deliverable still be removed? Only while nothing on it was promised. */
export const canRemoveDeliverable = (ds: Dataset, deliverableId: string) => { const d = ds.deliverable.get(deliverableId); return !!d && !d.deliveredOn && !d.micros.some((m) => m.commitments.length); };

/** Reopen a done micro achievement because work was added. It lives in one week: from an earlier week it moves into
 * this week, leaving a mark behind; the earlier week's figure is not changed. */
/** Take back a drop: its dropped promise is open again (this week if that week is over). */
export function undropMicro(cfg: Config, ds: Dataset, microId: string) {
  const m = ds.micro.get(microId);
  if (!m) return;
  const c = [...m.commitments].reverse().find((x) => x.outcome === 'dropped');
  if (c && c.week >= ds.current) c.outcome = 'pending';
  else if (c) { c.outcome = 'missed'; m.commitments.push({ week: ds.current, outcome: 'pending', confidence: m.confidence, reason: '' }); m.targetWeek = ds.current; }
  m.status = statusKey(cfg, 'commitment', m.commitments.length ? 'planned' : 'draft');
}

export function reopenMicro(cfg: Config, ds: Dataset, microId: string) {
  const m = ds.micro.get(microId);
  if (!m || m.achievedWeek === null) return;
  const was = m.achievedWeek;
  const reopenedKey = cfg.statuses.commitment.find((x) => x.special === 'reopened')?.key ?? statusKey(cfg, 'commitment', 'active');
  m.reopened = { week: was, on: ds.today, tasks: m.tasks.length };
  m.achievedWeek = null;
  m.status = reopenedKey;
  if (was < ds.current) {
    m.commitments = m.commitments.filter((x) => x.week <= was || x.outcome !== 'pending');
    m.commitments.push({ week: ds.current, outcome: 'pending', confidence: m.confidence, reason: '', auto: 'reopened' });
    m.targetWeek = ds.current;
    for (const t of m.tasks) if (cfg.statuses.task.find((x) => x.key === t.status)?.category !== 'done') t.dueDate = lastWorkingDay(ds.weeks[ds.current].start);
  } else {
    const c = m.commitments.find((x) => x.week === was);
    if (c) c.outcome = 'pending';
  }
}

// ───────────── deliverables ─────────────

/** Mark a deliverable delivered today, or take it back. */
export function markDelivered(cfg: Config, ds: Dataset, deliverableId: string, on: boolean) {
  const d = ds.deliverable.get(deliverableId);
  if (!d) return;
  d.deliveredOn = on ? ds.today : null;
  d.status = statusKey(cfg, 'deliverable', on ? 'done' : 'active');
}

/** Add a link (or a dropped file) to what was delivered; more than one may be added. */
export function addDeliverableLink(ds: Dataset, deliverableId: string, url: string) {
  const d = ds.deliverable.get(deliverableId);
  if (!d || !url.trim()) return;
  const label = url.startsWith('file:') ? url.slice(5) : url.replace(/^https?:\/\//, '').split('/')[0];
  d.links = [...(d.links ?? []), { label, url: url.trim() }];
}

export function removeDeliverableLink(ds: Dataset, deliverableId: string, index: number) {
  const d = ds.deliverable.get(deliverableId);
  if (d?.links) d.links = d.links.filter((_, i) => i !== index);
}

export function setDeliverableValue(ds: Dataset, deliverableId: string, key: string, value: number | string | undefined) {
  const d = ds.deliverable.get(deliverableId);
  if (!d) return;
  const v = { ...(d.values ?? {}) };
  if (value === undefined || value === '') delete v[key]; else v[key] = value;
  d.values = v;
}

export function setDeliverableOwner(ds: Dataset, deliverableId: string, personId: string) {
  const d = ds.deliverable.get(deliverableId);
  if (d) d.ownerId = personId;
}


// ───────────── tasks not in the plan yet (Tasks by aplyd) ─────────────

/**
 * Put one of the project's own tasks, not yet under any micro achievement, under one. It sits inside that micro
 * achievement's days like every task there (taskSpan): a due day already inside them is kept; otherwise it takes the
 * same weekday in that week (that week's last working day when the weekday is not a working day, or when it had no due
 * day), and never a day already past.
 */
export function placeTask(cfg: Config, ds: Dataset, taskId: string, toMicroId: string) {
  const to = ds.micro.get(toMicroId);
  const p = to ? ds.project.get(to.projectId) : undefined;
  if (!to || !p) return;
  const t = p.unplanned.find((x) => x.id === taskId);
  if (!t || cfg.statuses.commitment.find((x) => x.key === to.status)?.category === 'done') return;
  p.unplanned = p.unplanned.filter((x) => x.id !== taskId);
  const { from, to: last } = taskSpan(ds, to);
  const wkStart = ds.weeks[microWeek(to)].start;
  if (!t.dueDate || t.dueDate < from || t.dueDate > last) {
    const same = t.dueDate ? addDays(wkStart, (parse(t.dueDate).getDay() - parse(wkStart).getDay() + 7) % 7) : '';
    t.dueDate = same && isWorkingDay(same) ? same : lastWorkingDay(wkStart);
  }
  if (t.dueDate < ds.today && cfg.statuses.task.find((x) => x.key === t.status)?.category !== 'done') t.dueDate = notPastDay(ds);
  to.tasks.push(t);
}
