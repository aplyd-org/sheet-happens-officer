// Timeline tab: shapes of GET /api/projects/:id/plan and the rules the chart draws from. Pure (no React), so it is tested
// on its own. Dates are India days "YYYY-MM-DD"; weeks are named by their Monday.
import { addDaysTo, daysBetween, mondayOf, weeksBetween } from "@/lib/plan-weeks";

export type PlanTask = {
  id: string; title: string; done: boolean; dueDate: string | null; plannedHours: number | null; actualHours: number | null;
  updatedAt: string; assignee: { id: string; name: string }; awaitingApproval: boolean; canClose: boolean;
};
export type Micro = {
  id: string; title: string; weekStart: string; plannedWeekStart: string; owner: { id: string; name: string } | null;
  done: boolean; completedAt: string | null; tasks: PlanTask[];
};
export type Deliverable = { id: string; name: string; dueDate: string; deliveredAt: string | null; proofUrl: string | null };
export type Workstream = {
  id: string; name: string; phaseId: string | null; startDate: string | null; endDate: string | null; position: number;
  deliverables: Deliverable[]; microAchievements: Micro[];
};
export type Phase = { id: string; name: string; startDate: string; endDate: string; position: number };
export type Person = { id: string; name: string; role: string };
export type Plan = {
  canEdit: boolean; today: string; thisWeek: string;
  phases: Phase[]; workstreams: Workstream[]; unplanned: PlanTask[]; people: Person[];
};

/** Phase colours, in order; the n-th phase takes the n-th colour. */
export const PHASE_COLOURS = ["#dbe6fb", "#e6dcfa", "#d7f0ea", "#fbe9cf", "#f8dde4", "#e3e7ee"];
export const PHASE_EDGES = ["#9db6ec", "#b9a1ea", "#8fcdbd", "#e8bf7d", "#e6a4b6", "#b5bdca"];

/** The weeks the chart shows: from the week before the plan (or this week) to three weeks after it; at least 14 weeks. */
export function chartWeeks(plan: Plan): string[] {
  const days: string[] = [plan.thisWeek];
  for (const p of plan.phases) days.push(p.startDate, p.endDate);
  for (const w of plan.workstreams) {
    if (w.startDate) days.push(w.startDate);
    if (w.endDate) days.push(w.endDate);
    for (const d of w.deliverables) days.push(d.dueDate);
    for (const m of w.microAchievements) days.push(m.weekStart, m.plannedWeekStart);
  }
  const sorted = days.map(mondayOf).sort();
  const first = addDaysTo(sorted[0], -7);
  let last = addDaysTo(sorted[sorted.length - 1], 21);
  if (weeksBetween(first, last) < 13) last = addDaysTo(first, 13 * 7);
  const out: string[] = [];
  for (let w = first; w <= last; w = addDaysTo(w, 7)) out.push(w);
  return out;
}

/** Where a workstream's bar runs: its own dates, else the weeks its micro achievements and deliverables use. */
export function workstreamSpan(w: Workstream): { start: string; end: string } | null {
  if (w.startDate && w.endDate) return { start: w.startDate, end: w.endDate };
  const days = [
    ...(w.startDate ? [w.startDate] : []), ...(w.endDate ? [w.endDate] : []),
    ...w.microAchievements.flatMap((m) => [m.weekStart, addDaysTo(m.weekStart, 6)]),
    ...w.deliverables.map((d) => d.dueDate),
  ].sort();
  if (!days.length) return null;
  return { start: mondayOf(days[0]), end: addDaysTo(mondayOf(days[days.length - 1]), 6) };
}

/** Micro achievements done and planned, per week, for the counts drawn inside a workstream's bar. */
export function weekCounts(w: Workstream) {
  const out = new Map<string, { done: number; total: number }>();
  for (const m of w.microAchievements) {
    const c = out.get(m.weekStart) ?? { done: 0, total: 0 };
    c.total++;
    if (m.done) c.done++;
    out.set(m.weekStart, c);
  }
  return out;
}

export type MicroState = "done" | "late" | "now" | "later";
/** Done; late (its week has passed and it is not done); now (this week); or later. */
export function microState(m: Micro, thisWeek: string): MicroState {
  if (m.done) return "done";
  if (m.weekStart < thisWeek) return "late";
  return m.weekStart === thisWeek ? "now" : "later";
}
/** Weeks later than first planned: postponed, or still open after its week. 0 when on time. */
export function weeksLate(m: Micro, thisWeek: string): number {
  const due = m.done || m.weekStart >= thisWeek ? m.weekStart : thisWeek;
  return Math.max(0, weeksBetween(m.plannedWeekStart, due));
}

/** A workstream's one short fact: how many are late, else how many are done. */
export function workstreamFact(w: Workstream, thisWeek: string): { text: string; tone: "warn" | "plain" } | null {
  const ms = w.microAchievements;
  if (!ms.length) return null;
  const late = ms.filter((m) => microState(m, thisWeek) === "late").length;
  if (late) return { text: `${late} late`, tone: "warn" };
  return { text: `${ms.filter((m) => m.done).length} of ${ms.length} done`, tone: "plain" };
}

export type DeliverableState = "delivered" | "late" | "due";
export const deliverableState = (d: Deliverable, today: string): DeliverableState =>
  d.deliveredAt ? "delivered" : d.dueDate < today ? "late" : "due";

/** "Write test cases 4h" → title "Write test cases", 4 hours. Also "2.5 h", "30m" (→ 0.5). */
export function parseTaskLine(line: string): { title: string; hours: number | null } {
  const m = /^(.*\S)\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins)$/i.exec(line.trim());
  if (!m) return { title: line.trim(), hours: null };
  const n = Number(m[2]);
  const hours = /^m/i.test(m[3]) ? Math.round((n / 60) * 4) / 4 : n;
  return { title: m[1], hours: hours > 0 && hours < 1000 ? hours : null };
}

export const hoursText = (h: number | null) => (h == null ? "" : `${Number.isInteger(h) ? h : h.toFixed(2).replace(/0$/, "")} h`);

/** Pixel offset of a day from the first Monday of the chart. Half a day in, so a one-day mark sits mid-day. */
export const xOfDay = (first: string, day: string, colW: number) => (daysBetween(first, day) / 7) * colW;
