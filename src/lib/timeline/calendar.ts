// One project's plan as the tracker's engine sees it (a Dataset with one project), shared by the server and the screen.
// Weeks are indexes into one fixed calendar of Monday-to-Sunday weeks, the same on both sides.
import { DEFAULT_CONFIG } from './config';
import { addDays, diffDays, setWorkingDays } from './dates';
import type { Config } from './types';
import type { Dataset, Person, Project } from './model';

/** The configuration the Timeline runs on: the tracker's own records (names, statuses, lateness limits, cadence, fields). */
export const CFG: Config = DEFAULT_CONFIG;
setWorkingDays(CFG.cadence.workingDays);

/** The first Monday of the calendar, and how many weeks it holds (to the end of 2031). */
export const CAL_BASE = '2024-01-01';
export const CAL_WEEKS = 418;

const WEEKS = Array.from({ length: CAL_WEEKS }, (_, i) => {
  const start = addDays(CAL_BASE, i * 7);
  return { index: i, start, end: addDays(start, 6) };
});
export const calendarWeeks = () => WEEKS;

/** The week a day falls in (clamped to the calendar). */
export function weekIndexOf(iso: string): number {
  return Math.min(CAL_WEEKS - 1, Math.max(0, Math.floor(diffDays(iso, CAL_BASE) / 7)));
}
/** The Monday of a week index. */
export const weekStartOf = (w: number) => WEEKS[Math.min(CAL_WEEKS - 1, Math.max(0, w))].start;

/** What a task row needs beyond the tracker's task: SHO's own facts about it (for ticking it the way List and Board do). */
export type TaskMeta = { updatedAt: string; approverId: string | null; canClose: boolean; awaitingApproval: boolean; openSubtasks: number; sectionId: string };

/** The plan as it travels: the project in the tracker's shape, the people who can own work, and who is looking. */
export type PlanData = {
  today: string;
  project: Project;
  people: Person[];
  taskMeta: Record<string, TaskMeta>;
  version: number;
  viewer: { id: string; canEdit: boolean; role: 'LEADER' | 'EDITOR' | 'VIEWER' };
};

/** The dataset the engine works on, rebuilt from the plan as it travels. */
export function buildDs(cfg: Config, data: Pick<PlanData, 'today' | 'project' | 'people'>): Dataset {
  const today = data.today;
  const current = weekIndexOf(today);
  const offset = (d: number) => (d - cfg.cadence.weekStartDay + 7) % 7;
  const checkinDue = offset(new Date(`${today}T00:00:00Z`).getUTCDay()) >= offset(cfg.cadence.checkinDay);
  const ds: Dataset = {
    today, current, checkinWeek: checkinDue ? current : current - 1, weeks: WEEKS,
    people: data.people, projects: [data.project], portfolioNotes: new Map(), seedNotes: [],
    person: new Map(), project: new Map(), deliverable: new Map(), micro: new Map(), task: new Map(),
  };
  return reindex(ds);
}

/** Rebuild the look-ups after a change (as the tracker's store does). */
export function reindex(ds: Dataset): Dataset {
  ds.person = new Map(ds.people.map((p) => [p.id, p]));
  ds.project = new Map(ds.projects.map((p) => [p.id, p]));
  ds.deliverable = new Map(); ds.micro = new Map(); ds.task = new Map();
  for (const p of ds.projects)
    for (const d of p.deliverables) {
      ds.deliverable.set(d.id, d);
      for (const m of d.micros) { ds.micro.set(m.id, m); for (const t of m.tasks) ds.task.set(t.id, { task: t, micro: m }); }
    }
  return ds;
}

/** The project's span on the calendar: its first and last drawn weeks (this week when nothing is drawn yet). */
export function fitSpan(p: Project, current: number) {
  const dated = p.plan.items.filter((i) => i.start !== null && i.end !== null);
  p.startWeek = dated.length ? Math.min(...dated.map((i) => i.start!)) : current;
  p.endWeek = dated.length ? Math.max(...dated.map((i) => i.end!)) : current;
  p.startDate = weekStartOf(p.startWeek);
  p.endDate = addDays(weekStartOf(p.endWeek), 4);
}

/** One change as it travels: the engine calls it made, in order, with the dataset and configuration left out. */
export type Op = { fn: string; args: unknown[] };
export const CFG_ARG = '$cfg';
export const DS_ARG = '$ds';

/**
 * The engine calls a change may make. Everything here changes only this project's plan (and, for the tasks under it,
 * their place in the plan, due day, done state and hours). Changes to a task alone (its name, owner, tick, Trash) go
 * through the task's own routes, exactly as on List and Board.
 */
export const PLAN_OPS = new Set([
  'setOutcome', 'addMicro', 'moveMicroWeekStretch', 'setMicroWeek', 'setProof', 'renameItem', 'setOwner', 'setDoneMeans', 'setTaskDue',
  'setTaskValue', 'reorderMicros', 'reorderTasks', 'moveTaskTo', 'placeTask', 'addMicroInCell', 'addPlanItem', 'setItemWeeks',
  'renamePlanItem', 'deletePlanItem', 'movePlanItem', 'setItemPhase', 'setPhaseColor', 'nextPhaseColor', 'placeDeliverable', 'setDeliverableDate', 'moveDeliverable',
  'setMicroDeliverable', 'dropMicro', 'removeMicro', 'undropMicro', 'reopenMicro', 'markDelivered', 'addDeliverableLink',
  'removeDeliverableLink', 'setDeliverableOwner', 'setDeliverableValue', 'removeDeliverable', 'applyTemplate',
]);
