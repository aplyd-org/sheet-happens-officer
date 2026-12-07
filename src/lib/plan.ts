// Timeline tab (project plan). Standard names, top to bottom:
//   Project > Phase > Workstream > (Deliverable = dated marker) > Micro achievement > Task.
// A micro achievement belongs to exactly one week, Monday to Sunday (India time). Tasks are the project's
// ordinary tasks: a task may point at one micro achievement, so List, Board and Timeline show the same work.
// Who may change the plan: the project Leader, Editors and Admins (the same people who may change tasks).
// Anyone who can see the project can see its plan.
import { db } from "@/lib/db";
import { ApiError, notFound } from "@/lib/http";
import { activeMember, isActive, projectAccess, requireWrite, type Actor, type Tx } from "@/lib/access";
import { addDays, formatDueDate, parseDueDate, startOfTodayIST } from "@/lib/dates";
import { logAction } from "@/lib/notify";
import { awaiting, canClose, createTask } from "@/lib/tasks";

const DAY_MS = 86_400_000;

/** A "YYYY-MM-DD" India day as the stored instant; rejects impossible dates such as 2026-02-31. */
export function dayAt(s: string, what = "date"): Date {
  const d = parseDueDate(s);
  if (!Number.isFinite(d.getTime()) || formatDueDate(d) !== s) throw new ApiError(400, `Enter a valid ${what}.`);
  return d;
}
const day = (d: Date | null) => formatDueDate(d);

/** Monday of the week (India days) that holds `s` ("YYYY-MM-DD"). */
export function mondayOf(s: string): string {
  const d = new Date(`${s}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return new Date(d.getTime() - dow * DAY_MS).toISOString().slice(0, 10);
}
export const addDaysTo = (s: string, n: number) => new Date(new Date(`${s}T00:00:00Z`).getTime() + n * DAY_MS).toISOString().slice(0, 10);
export const todayDay = (now = new Date()) => formatDueDate(startOfTodayIST(now))!;
/** Whole weeks from Monday `a` to Monday `b` (negative when b is earlier). */
export const weeksBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / (7 * DAY_MS));

/** A micro achievement's week must start on a Monday: the one-week rule. */
function weekAt(s: string): Date {
  dayAt(s, "week");
  if (mondayOf(s) !== s) throw new ApiError(400, "A micro achievement runs for one week, Monday to Sunday. Pick the Monday.");
  return dayAt(s, "week");
}

function range(start: string | null | undefined, end: string | null | undefined) {
  const s = start ? dayAt(start, "start date") : null;
  const e = end ? dayAt(end, "end date") : null;
  if (s && e && e < s) throw new ApiError(400, "The end date is before the start date.");
  return { s, e };
}

async function readAccess(user: Actor, projectId: string) {
  return projectAccess(user, projectId);
}
async function writeAccess(user: Actor, projectId: string) {
  const a = await projectAccess(user, projectId, { write: true });
  requireWrite(a);
  return a;
}

/** Load a plan record, then check the caller may change its project. Outsiders get the record's 404, never a 403. */
async function recordForWrite<T extends { projectId: string }>(user: Actor, row: T | null, what: string) {
  if (!row) throw notFound(what);
  try {
    await writeAccess(user, row.projectId);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) throw notFound(what);
    throw e;
  }
  return row;
}

/** Routes call these before reading the body, so an outsider or a Viewer is refused first (APL-2651). */
export const checkProjectWrite = (user: Actor, projectId: string) => writeAccess(user, projectId).then(() => undefined);
export async function checkRecordWrite(user: Actor, kind: "phase" | "workstream" | "deliverable" | "micro" | "task", id: string) {
  const find = {
    phase: () => db.planPhase.findUnique({ where: { id }, select: { projectId: true } }),
    workstream: () => db.planWorkstream.findUnique({ where: { id }, select: { projectId: true } }),
    deliverable: () => db.planDeliverable.findUnique({ where: { id }, select: { projectId: true } }),
    micro: () => db.microAchievement.findUnique({ where: { id }, select: { projectId: true } }),
    task: () => db.task.findFirst({ where: { id, deletedAt: null }, select: { projectId: true } }),
  }[kind];
  const what = { phase: "Phase", workstream: "Workstream", deliverable: "Deliverable", micro: "Micro achievement", task: "Task" }[kind];
  await recordForWrite(user, await find(), what);
}

const log = (tx: Tx, user: Actor, projectId: string, targetId: string, action: string, before?: unknown, after?: unknown) =>
  logAction(tx, { actorId: user.id, projectId, targetType: "plan", targetId, action, before, after });

// ---------------------------------------------------------------- read

const taskSelect = {
  id: true, title: true, completedAt: true, dueDate: true, plannedHours: true, actualHours: true, updatedAt: true,
  sectionId: true, approverId: true, assigneeId: true, microAchievementId: true,
  assignee: { select: { id: true, name: true } },
} as const;

/** Everything the Timeline tab draws for one project. */
export async function getPlan(user: Actor, projectId: string) {
  const a = await readAccess(user, projectId);
  const [phases, workstreams, tasks, members] = await Promise.all([
    db.planPhase.findMany({ where: { projectId }, orderBy: [{ position: "asc" }, { startDate: "asc" }] }),
    db.planWorkstream.findMany({
      where: { projectId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      include: {
        deliverables: { orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }] },
        microAchievements: { orderBy: [{ weekStart: "asc" }, { position: "asc" }, { createdAt: "asc" }], include: { owner: { select: { id: true, name: true } } } },
      },
    }),
    db.task.findMany({ where: { projectId, parentId: null, deletedAt: null }, select: taskSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    db.projectMember.findMany({ where: { projectId }, include: { user: { select: { id: true, name: true, deactivatedAt: true, emailVerifiedAt: true } } } }),
  ]);
  const viewer = { id: user.id, role: a.role };
  const shapeTask = (t: (typeof tasks)[number]) => ({
    id: t.id, title: t.title, done: !!t.completedAt, dueDate: day(t.dueDate),
    plannedHours: t.plannedHours, actualHours: t.actualHours, updatedAt: t.updatedAt,
    assignee: t.assignee, awaitingApproval: awaiting(t), canClose: canClose(viewer.id, viewer.role, t),
  });
  const byMicro = new Map<string, ReturnType<typeof shapeTask>[]>();
  const unplanned: ReturnType<typeof shapeTask>[] = [];
  for (const t of tasks) {
    if (t.microAchievementId) byMicro.set(t.microAchievementId, [...(byMicro.get(t.microAchievementId) ?? []), shapeTask(t)]);
    else unplanned.push(shapeTask(t));
  }
  const today = todayDay();
  return {
    canEdit: a.role !== "VIEWER" && !a.project.archivedAt,
    today,
    thisWeek: mondayOf(today),
    phases: phases.map((p) => ({ id: p.id, name: p.name, startDate: day(p.startDate)!, endDate: day(p.endDate)!, position: p.position })),
    workstreams: workstreams.map((w) => ({
      id: w.id, name: w.name, phaseId: w.phaseId, startDate: day(w.startDate), endDate: day(w.endDate), position: w.position,
      deliverables: w.deliverables.map((d) => ({ id: d.id, name: d.name, dueDate: day(d.dueDate)!, deliveredAt: d.deliveredAt, proofUrl: d.proofUrl })),
      microAchievements: w.microAchievements.map((m) => ({
        id: m.id, title: m.title, weekStart: day(m.weekStart)!, plannedWeekStart: day(m.plannedWeekStart)!,
        owner: m.owner, done: !!m.completedAt, completedAt: m.completedAt,
        tasks: byMicro.get(m.id) ?? [],
      })),
    })),
    unplanned,
    // Your existing users: everyone on this project, for picking an owner or an assignee.
    people: members
      .filter((m) => isActive(m.user))
      .map((m) => ({ id: m.user.id, name: m.user.name, role: m.role }))
      .sort((x, y) => x.name.localeCompare(y.name)),
  };
}

// ---------------------------------------------------------------- phases

export async function addPhase(user: Actor, projectId: string, input: { name: string; startDate: string; endDate: string }) {
  await writeAccess(user, projectId);
  const { s, e } = range(input.startDate, input.endDate);
  return db.$transaction(async (tx) => {
    const last = await tx.planPhase.findFirst({ where: { projectId }, orderBy: { position: "desc" }, select: { position: true } });
    const p = await tx.planPhase.create({ data: { projectId, name: input.name, startDate: s!, endDate: e!, position: (last?.position ?? -1) + 1 } });
    await log(tx, user, projectId, p.id, "plan.phase_added", undefined, { name: p.name, startDate: input.startDate, endDate: input.endDate });
    return { id: p.id };
  });
}

export async function updatePhase(user: Actor, id: string, input: { name?: string; startDate?: string; endDate?: string }) {
  const p = await recordForWrite(user, await db.planPhase.findUnique({ where: { id } }), "Phase");
  const { s, e } = range(input.startDate ?? day(p.startDate), input.endDate ?? day(p.endDate));
  return db.$transaction(async (tx) => {
    await tx.planPhase.update({ where: { id }, data: { name: input.name ?? p.name, startDate: s!, endDate: e! } });
    await log(tx, user, p.projectId, id, "plan.phase_updated",
      { name: p.name, startDate: day(p.startDate), endDate: day(p.endDate) },
      { name: input.name ?? p.name, startDate: day(s), endDate: day(e) });
  });
}

export async function removePhase(user: Actor, id: string) {
  const p = await recordForWrite(user, await db.planPhase.findUnique({ where: { id } }), "Phase");
  await db.$transaction(async (tx) => {
    // Workstreams in the phase stay; they simply no longer sit in a phase.
    await tx.planPhase.delete({ where: { id } });
    await log(tx, user, p.projectId, id, "plan.phase_removed", { name: p.name, startDate: day(p.startDate), endDate: day(p.endDate) });
  });
}

// ---------------------------------------------------------------- workstreams

async function phaseInProject(tx: Tx, projectId: string, phaseId: string | null | undefined) {
  if (!phaseId) return null;
  const ph = await tx.planPhase.findFirst({ where: { id: phaseId, projectId }, select: { id: true } });
  if (!ph) throw notFound("Phase");
  return ph.id;
}

export async function addWorkstream(user: Actor, projectId: string, input: { name: string; phaseId?: string | null; startDate?: string | null; endDate?: string | null }) {
  await writeAccess(user, projectId);
  const { s, e } = range(input.startDate, input.endDate);
  return db.$transaction(async (tx) => {
    const phaseId = await phaseInProject(tx, projectId, input.phaseId);
    const last = await tx.planWorkstream.findFirst({ where: { projectId }, orderBy: { position: "desc" }, select: { position: true } });
    const w = await tx.planWorkstream.create({ data: { projectId, name: input.name, phaseId, startDate: s, endDate: e, position: (last?.position ?? -1) + 1 } });
    await log(tx, user, projectId, w.id, "plan.workstream_added", undefined, { name: w.name });
    return { id: w.id };
  });
}

export async function updateWorkstream(user: Actor, id: string, input: { name?: string; phaseId?: string | null; startDate?: string | null; endDate?: string | null; position?: number }) {
  const w = await recordForWrite(user, await db.planWorkstream.findUnique({ where: { id } }), "Workstream");
  const start = input.startDate === undefined ? day(w.startDate) : input.startDate;
  const end = input.endDate === undefined ? day(w.endDate) : input.endDate;
  const { s, e } = range(start, end);
  return db.$transaction(async (tx) => {
    const phaseId = input.phaseId === undefined ? w.phaseId : await phaseInProject(tx, w.projectId, input.phaseId);
    if (input.position !== undefined && input.position !== w.position) {
      // Move the row: everything between the old and new place shifts by one.
      const rows = await tx.planWorkstream.findMany({ where: { projectId: w.projectId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true } });
      const order = rows.map((r) => r.id).filter((x) => x !== id);
      order.splice(Math.min(input.position, order.length), 0, id);
      for (const [i, rid] of order.entries()) await tx.planWorkstream.update({ where: { id: rid }, data: { position: i } });
    }
    await tx.planWorkstream.update({ where: { id }, data: { name: input.name ?? w.name, phaseId, startDate: s, endDate: e } });
    await log(tx, user, w.projectId, id, "plan.workstream_updated",
      { name: w.name, phaseId: w.phaseId, startDate: day(w.startDate), endDate: day(w.endDate) },
      { name: input.name ?? w.name, phaseId, startDate: day(s), endDate: day(e), ...(input.position !== undefined ? { position: input.position } : {}) });
  });
}

export async function removeWorkstream(user: Actor, id: string) {
  const w = await recordForWrite(user, await db.planWorkstream.findUnique({ where: { id }, include: { _count: { select: { microAchievements: true, deliverables: true } } } }), "Workstream");
  await db.$transaction(async (tx) => {
    // Its micro achievements and deliverables go with it. Tasks stay in the project, just no longer in the plan.
    await tx.planWorkstream.delete({ where: { id } });
    await log(tx, user, w.projectId, id, "plan.workstream_removed", { name: w.name, microAchievements: w._count.microAchievements, deliverables: w._count.deliverables });
  });
}

// ---------------------------------------------------------------- deliverables

export async function addDeliverable(user: Actor, workstreamId: string, input: { name: string; dueDate: string }) {
  const w = await recordForWrite(user, await db.planWorkstream.findUnique({ where: { id: workstreamId } }), "Workstream");
  const due = dayAt(input.dueDate, "due date");
  return db.$transaction(async (tx) => {
    const d = await tx.planDeliverable.create({ data: { projectId: w.projectId, workstreamId, name: input.name, dueDate: due } });
    await log(tx, user, w.projectId, d.id, "plan.deliverable_added", undefined, { name: d.name, dueDate: input.dueDate, workstream: w.name });
    return { id: d.id };
  });
}

export async function updateDeliverable(user: Actor, id: string, input: { name?: string; dueDate?: string; delivered?: boolean; proofUrl?: string | null }) {
  const d = await recordForWrite(user, await db.planDeliverable.findUnique({ where: { id } }), "Deliverable");
  const due = input.dueDate ? dayAt(input.dueDate, "due date") : d.dueDate;
  const deliveredAt = input.delivered === undefined ? d.deliveredAt : input.delivered ? (d.deliveredAt ?? new Date()) : null;
  const proofUrl = input.proofUrl === undefined ? d.proofUrl : input.proofUrl || null;
  return db.$transaction(async (tx) => {
    await tx.planDeliverable.update({ where: { id }, data: { name: input.name ?? d.name, dueDate: due, deliveredAt, proofUrl } });
    const action = input.delivered === true && !d.deliveredAt ? "plan.deliverable_delivered"
      : input.delivered === false && d.deliveredAt ? "plan.deliverable_reopened" : "plan.deliverable_updated";
    await log(tx, user, d.projectId, id, action,
      { name: d.name, dueDate: day(d.dueDate), proofUrl: d.proofUrl },
      { name: input.name ?? d.name, dueDate: day(due), proofUrl });
  });
}

export async function removeDeliverable(user: Actor, id: string) {
  const d = await recordForWrite(user, await db.planDeliverable.findUnique({ where: { id } }), "Deliverable");
  await db.$transaction(async (tx) => {
    await tx.planDeliverable.delete({ where: { id } });
    await log(tx, user, d.projectId, id, "plan.deliverable_removed", { name: d.name, dueDate: day(d.dueDate) });
  });
}

// ---------------------------------------------------------------- micro achievements

async function ownerOk(tx: Tx, projectId: string, ownerId: string | null | undefined) {
  if (!ownerId) return null;
  // Any active member of the project may own a micro achievement.
  if (!(await activeMember(tx, projectId, ownerId))) throw new ApiError(400, "The owner must be an active member of this project.");
  return ownerId;
}

export async function addMicro(user: Actor, workstreamId: string, input: { title: string; weekStart: string; ownerId?: string | null }) {
  const w = await recordForWrite(user, await db.planWorkstream.findUnique({ where: { id: workstreamId } }), "Workstream");
  const week = weekAt(input.weekStart);
  return db.$transaction(async (tx) => {
    const ownerId = await ownerOk(tx, w.projectId, input.ownerId);
    const count = await tx.microAchievement.count({ where: { workstreamId, weekStart: week } });
    const m = await tx.microAchievement.create({
      data: { projectId: w.projectId, workstreamId, title: input.title, weekStart: week, plannedWeekStart: week, ownerId, position: count },
    });
    await log(tx, user, w.projectId, m.id, "plan.micro_added", undefined, { title: m.title, weekStart: input.weekStart, ownerId, workstream: w.name });
    return { id: m.id };
  });
}

export async function updateMicro(user: Actor, id: string, input: { title?: string; ownerId?: string | null; done?: boolean; postpone?: true; weekStart?: string; replan?: boolean }) {
  const m = await recordForWrite(user, await db.microAchievement.findUnique({ where: { id } }), "Micro achievement");
  let weekStart = m.weekStart;
  let plannedWeekStart = m.plannedWeekStart;
  if (input.postpone) {
    if (m.completedAt) throw new ApiError(409, "This micro achievement is already done.");
    weekStart = addDays(m.weekStart, 7);
  }
  if (input.weekStart) {
    weekStart = weekAt(input.weekStart);
    if (input.replan) plannedWeekStart = weekStart;
  }
  const completedAt = input.done === undefined ? m.completedAt : input.done ? (m.completedAt ?? new Date()) : null;
  return db.$transaction(async (tx) => {
    const ownerId = input.ownerId === undefined ? m.ownerId : await ownerOk(tx, m.projectId, input.ownerId);
    await tx.microAchievement.update({ where: { id }, data: { title: input.title ?? m.title, ownerId, completedAt, weekStart, plannedWeekStart } });
    const action = input.done === true && !m.completedAt ? "plan.micro_done"
      : input.done === false && m.completedAt ? "plan.micro_reopened"
        : input.postpone ? "plan.micro_postponed"
          : input.weekStart ? "plan.micro_moved" : "plan.micro_updated";
    await log(tx, user, m.projectId, id, action,
      { title: m.title, ownerId: m.ownerId, weekStart: day(m.weekStart), plannedWeekStart: day(m.plannedWeekStart) },
      { title: input.title ?? m.title, ownerId, weekStart: day(weekStart), plannedWeekStart: day(plannedWeekStart) });
  });
}

export async function removeMicro(user: Actor, id: string) {
  const m = await recordForWrite(user, await db.microAchievement.findUnique({ where: { id }, include: { _count: { select: { tasks: true } } } }), "Micro achievement");
  await db.$transaction(async (tx) => {
    // Its tasks stay in the project; they move to "Tasks not in the plan".
    await tx.microAchievement.delete({ where: { id } });
    await log(tx, user, m.projectId, id, "plan.micro_removed", { title: m.title, weekStart: day(m.weekStart), tasks: m._count.tasks });
  });
}

/** Add a task straight under a micro achievement: an ordinary project task, due on the Sunday of that week unless a date is given. */
export async function addMicroTask(user: Actor, microId: string, input: { title: string; assigneeId?: string; plannedHours?: number | null; dueDate?: string }) {
  const m = await recordForWrite(user, await db.microAchievement.findUnique({ where: { id: microId } }), "Micro achievement");
  const dueDate = input.dueDate ?? addDaysTo(day(m.weekStart)!, 6);
  const id = await createTask(user, m.projectId, {
    title: input.title, dueDate, assigneeId: input.assigneeId, microAchievementId: microId, plannedHours: input.plannedHours ?? null,
  });
  return { id };
}

// ---------------------------------------------------------------- a task's place in the plan, and its hours

export async function setTaskPlan(user: Actor, taskId: string, input: { microAchievementId?: string | null; plannedHours?: number | null; actualHours?: number | null }) {
  const t = await db.task.findUnique({ where: { id: taskId }, select: { id: true, projectId: true, parentId: true, deletedAt: true, title: true, microAchievementId: true, plannedHours: true, actualHours: true } });
  if (!t || t.deletedAt) throw notFound("Task");
  await recordForWrite(user, t, "Task");
  if (input.microAchievementId !== undefined && input.microAchievementId !== null && t.parentId) {
    throw new ApiError(400, "Subtasks follow their parent task in the plan.");
  }
  return db.$transaction(async (tx) => {
    if (input.microAchievementId) {
      const ma = await tx.microAchievement.findFirst({ where: { id: input.microAchievementId, projectId: t.projectId }, select: { id: true } });
      if (!ma) throw notFound("Micro achievement");
    }
    const next = {
      microAchievementId: input.microAchievementId === undefined ? t.microAchievementId : input.microAchievementId,
      plannedHours: input.plannedHours === undefined ? t.plannedHours : input.plannedHours,
      actualHours: input.actualHours === undefined ? t.actualHours : input.actualHours,
    };
    const row = await tx.task.update({ where: { id: taskId }, data: next });
    await logAction(tx, {
      actorId: user.id, projectId: t.projectId, targetType: "task", targetId: taskId, action: "task.plan_changed",
      before: { microAchievementId: t.microAchievementId, plannedHours: t.plannedHours, actualHours: t.actualHours },
      after: next,
    });
    return { updatedAt: row.updatedAt };
  });
}
