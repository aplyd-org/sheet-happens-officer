// Timeline tab: the micro achievement tracker's project plan, on the project's own tasks.
//   Project > Phase > Workstream > (Deliverable = dated marker) > Micro achievement > Task.
// The rules are the tracker's own engine (src/lib/timeline), run here on one project at a time: a change made on the
// screen is replayed here call for call, saved as the difference it made, and logged once so Undo can put it back.
// Who may change the plan: the project Leader, Editors and Admins. Anyone who can see the project can see its plan.
import { db } from "@/lib/db";
import { ApiError, notFound } from "@/lib/http";
import { isActive, projectAccess, requireWrite, type Actor, type Tx } from "@/lib/access";
import { formatDueDate, parseDueDate, startOfTodayIST } from "@/lib/dates";
import { logAction } from "@/lib/notify";
import { reqCtx } from "@/lib/reqctx";
import { awaiting, canClose, createTask } from "@/lib/tasks";
import * as M from "@/lib/timeline/mutate";
import { category } from "@/lib/timeline/analysis";
import { lastWorkingDay } from "@/lib/timeline/dates";
import { statusKey } from "@/lib/timeline/generate";
import type { Commitment, Dataset, Deliverable, Micro, PlanItem, Project, Task } from "@/lib/timeline/model";
import {
  CFG, CFG_ARG, DS_ARG, PLAN_OPS, buildDs, fitSpan, isWeek, reindex, weekIndexOf, weekStartOf, type Op, type PlanData, type TaskMeta,
} from "@/lib/timeline/calendar";

const cfg = CFG;
type Role = "LEADER" | "EDITOR" | "VIEWER";
export const todayDay = (now = new Date()) => formatDueDate(startOfTodayIST(now))!;

// ---------------------------------------------------------------- dates as stored

/** A plain date column as "YYYY-MM-DD". */
const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
/** "YYYY-MM-DD" as a plain date column. */
const at = (s: string) => new Date(`${s}T00:00:00Z`);
const atOrNull = (s: string | null | undefined) => (s ? at(s) : null);
const wk = (w: number | null | undefined) => (w === null || w === undefined ? null : at(weekStartOf(w)));
const wkOf = (d: Date | null) => (d ? weekIndexOf(iso(d)!) : null);

type StoredCommitment = Omit<Commitment, "week" | "before"> & { week: string; before?: { status: string; targetWeek: string } };
const commitmentsIn = (raw: unknown): Commitment[] => (Array.isArray(raw) ? (raw as StoredCommitment[]) : []).map(({ before, week, ...c }) => ({
  ...c, week: weekIndexOf(week), ...(before ? { before: { status: before.status, targetWeek: weekIndexOf(before.targetWeek) } } : {}),
}));
const commitmentsOut = (list: Commitment[]): StoredCommitment[] => list.map((c) => {
  const { week, before, ...rest } = c;
  return { ...rest, week: weekStartOf(week), ...(before ? { before: { status: before.status, targetWeek: weekStartOf(before.targetWeek) } } : {}) };
});

// ---------------------------------------------------------------- reading a project into the tracker's shape

const TASK_SELECT = {
  id: true, title: true, assigneeId: true, approverId: true, completedAt: true, dueDate: true, blocked: true, sectionId: true,
  plannedHours: true, actualHours: true, microAchievementId: true, planPosition: true, createdAt: true, updatedAt: true,
  _count: { select: { subtasks: { where: { deletedAt: null, completedAt: null } } } },
} as const;

type Access = Awaited<ReturnType<typeof projectAccess>>;
type Loaded = { data: PlanData; ds: Dataset; access: Access };

async function load(client: Tx, user: Actor, projectId: string, access?: Access): Promise<Loaded> {
  const a = access ?? await projectAccess(user, projectId, { tx: client });
  const today = todayDay();
  const [items, dels, micros, tasks, members, proj] = await Promise.all([
    client.planItem.findMany({ where: { projectId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }),
    client.planDeliverable.findMany({ where: { projectId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }),
    client.microAchievement.findMany({ where: { projectId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    client.task.findMany({ where: { projectId, parentId: null, deletedAt: null }, select: TASK_SELECT, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    client.projectMember.findMany({ where: { projectId }, include: { user: { select: { id: true, name: true, deactivatedAt: true, emailVerifiedAt: true } } } }),
    // project-lookup-ok: projectAccess above decided who may see this project.
    client.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, name: true, planVersion: true } }),
  ]);
  const active = members.filter((m) => isActive(m.user));
  const people = active.map((m) => ({ id: m.user.id, name: m.user.name, team: "", isLead: m.role === "LEADER", capacityHours: 40 }))
    .sort((x, y) => x.name.localeCompare(y.name));
  // Owners who have left still read by name.
  const known = new Set(people.map((p) => p.id));
  const missing = [...new Set([...micros.map((m) => m.ownerId), ...dels.map((d) => d.ownerId ?? ""), ...tasks.map((t) => t.assigneeId)])].filter((id) => id && !known.has(id));
  const extra = missing.length ? await client.user.findMany({ where: { id: { in: missing } }, select: { id: true, name: true } }) : [];
  const allPeople = [...people, ...extra.map((u) => ({ id: u.id, name: u.name, team: "", isLead: false, capacityHours: 0 }))];
  const leadId = members.find((m) => m.role === "LEADER")?.userId ?? members[0]?.userId ?? user.id;

  const microWeekOf = new Map(micros.map((m) => {
    const cs = commitmentsIn(m.commitments);
    return [m.id, cs.length ? cs[cs.length - 1].week : wkOf(m.targetWeek)!] as const;
  }));
  const taskOf = (t: (typeof tasks)[number]): Task => {
    const due = formatDueDate(t.dueDate) ?? (t.microAchievementId ? lastWorkingDay(weekStartOf(microWeekOf.get(t.microAchievementId) ?? weekIndexOf(today))) : "");
    const values: Record<string, number> = {};
    if (t.plannedHours !== null) values.hours_planned = t.plannedHours;
    if (t.actualHours !== null) values.hours_taken = t.actualHours;
    return {
      id: t.id, title: t.title, ownerId: t.assigneeId,
      status: statusKey(cfg, "task", t.completedAt ? "done" : t.blocked ? "blocked" : "draft"),
      dueDate: due, ...(t.completedAt ? { doneOn: formatDueDate(t.completedAt)! } : {}),
      effortHours: 0, blockedSince: null, ...(Object.keys(values).length ? { values } : {}),
    };
  };
  const byMicro = new Map<string, (typeof tasks)[number][]>();
  for (const t of tasks) if (t.microAchievementId) byMicro.set(t.microAchievementId, [...(byMicro.get(t.microAchievementId) ?? []), t]);
  const microOf = (m: (typeof micros)[number]): Micro => ({
    id: m.id, projectId, activityId: m.workstreamId, deliverableId: m.deliverableId, title: m.title, doneMeans: m.doneMeans, ownerId: m.ownerId,
    weight: m.weight, status: m.status, targetWeek: wkOf(m.targetWeek)!, confidence: cfg.confidence[0]?.key ?? "high",
    commitments: commitmentsIn(m.commitments), achievedWeek: wkOf(m.achievedWeek),
    ...(m.order !== null ? { order: m.order } : {}), ...(m.addedOn ? { addedOn: iso(m.addedOn)! } : {}),
    evidence: m.proofUrl ? { label: "", url: m.proofUrl, week: wkOf(m.achievedWeek) ?? wkOf(m.targetWeek)! } : null,
    tasks: (byMicro.get(m.id) ?? []).sort((x, y) => (x.planPosition ?? Infinity) - (y.planPosition ?? Infinity) || x.createdAt.getTime() - y.createdAt.getTime()).map(taskOf),
    ...(m.values ? { values: m.values as Record<string, string | number> } : {}),
    ...(m.reopened ? { reopened: (() => { const r = m.reopened as { week: string; on: string; tasks: number }; return { week: weekIndexOf(r.week), on: r.on, tasks: r.tasks }; })() } : {}),
  });
  const project: Project = {
    id: projectId, name: proj.name, client: "", type: "", portfolio: "", custom: {}, leadId, status: "active",
    startWeek: 0, endWeek: 0, startDate: "", endDate: "",
    members: active.map((m) => ({ personId: m.userId, role: m.role, planned: {}, actual: {} })),
    plan: {
      agreed: false,
      items: items.map((it): PlanItem => ({
        id: it.id, level: it.level, name: it.name, start: wkOf(it.startWeek), end: wkOf(it.endWeek),
        ...(it.parentId ? { parentId: it.parentId } : {}), ...(it.color ? { color: it.color } : {}),
        ...(it.plannedStart ? { plannedStart: wkOf(it.plannedStart)! } : {}), ...(it.plannedEnd ? { plannedEnd: wkOf(it.plannedEnd)! } : {}),
        ...(it.drawnOn ? { drawnOn: iso(it.drawnOn)! } : {}),
      })),
    },
    deliverables: dels.map((d): Deliverable => ({
      id: d.id, projectId, activityId: d.workstreamId, title: d.title, ownerId: d.ownerId ?? leadId, status: d.status, weight: d.weight,
      startDate: iso(d.startDate)!, baseline: iso(d.dueDate)!, deliveredOn: iso(d.deliveredOn),
      ...(d.agreedDate ? { agreedDate: iso(d.agreedDate)! } : {}), ...(d.drawnOn ? { drawnOn: iso(d.drawnOn)! } : {}),
      links: Array.isArray(d.links) ? (d.links as { label: string; url: string }[]) : [],
      ...(d.values ? { values: d.values as Record<string, string | number> } : {}),
      micros: micros.filter((m) => m.deliverableId === d.id).map(microOf),
    })),
    // The project's own open tasks that are not under any micro achievement yet ("Not in the plan yet").
    unplanned: tasks.filter((t) => !t.microAchievementId && !t.completedAt).map(taskOf),
    blockers: [], checkins: {},
  };
  const data: PlanData = {
    today, project, people: allPeople, version: proj.planVersion,
    taskMeta: Object.fromEntries(tasks.map((t): [string, TaskMeta] => [t.id, {
      updatedAt: t.updatedAt.toISOString(), approverId: t.approverId, canClose: canClose(user.id, a.role, t),
      awaitingApproval: awaiting(t), openSubtasks: t._count.subtasks, sectionId: t.sectionId,
    }])),
    viewer: { id: user.id, role: a.role, canEdit: a.role !== "VIEWER" && !a.project.archivedAt },
  };
  const ds = buildDs(cfg, data);
  // Read as the cover rule says, every time, even when saved before the rule: what is shown never differs from it.
  M.coverWork(cfg, ds, projectId);
  fitSpan(project, ds.current);
  return { data, ds, access: a };
}

// ---------------------------------------------------------------- saving the difference a change made

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const allTasks = (p: Project) => [
  ...p.deliverables.flatMap((d) => d.micros.flatMap((m) => m.tasks.map((t, i) => ({ t, micro: m.id as string | null, pos: i as number | null })))),
  ...p.unplanned.map((t) => ({ t, micro: null as string | null, pos: null as number | null })),
];

/** Complete or reopen one of the project's tasks inside a plan change, the way List and Board do (Done section, subtasks). */
async function setTaskDone(tx: Tx, user: Actor, role: Role, id: string, done: boolean) {
  const t = await tx.task.findUnique({ where: { id } });
  if (!t || t.deletedAt || !!t.completedAt === done) return;
  if (done) {
    if (!canClose(user.id, role, t)) throw new ApiError(403, `Only the approver, the Leader or an Admin can close “${t.title}”.`);
    const now = new Date();
    const doneSec = await tx.section.findFirstOrThrow({ where: { projectId: t.projectId, isDone: true } });
    const subs = await tx.task.findMany({ where: { parentId: id, deletedAt: null, completedAt: null }, select: { id: true } });
    await tx.task.update({ where: { id }, data: { completedAt: now, sectionId: doneSec.id, previousSectionId: t.sectionId === doneSec.id ? t.previousSectionId : t.sectionId } });
    if (subs.length) await tx.task.updateMany({ where: { id: { in: subs.map((s) => s.id) } }, data: { completedAt: now } });
    await logAction(tx, { actorId: user.id, projectId: t.projectId, targetType: "task", targetId: id, action: "task.completed", primary: false,
      before: { sectionId: t.sectionId, completedAt: null, previousSectionId: t.previousSectionId },
      after: { completedAt: now.toISOString(), subtasksCompleted: subs.length, subtaskIds: subs.map((s) => s.id), byPlan: true } });
  } else {
    const prev = t.previousSectionId ? await tx.section.findFirst({ where: { id: t.previousSectionId, projectId: t.projectId, isDone: false } }) : null;
    const dest = prev ?? (await tx.section.findFirst({ where: { projectId: t.projectId, isDone: false }, orderBy: { position: "asc" } }));
    await tx.task.update({ where: { id }, data: { completedAt: null, ...(dest ? { sectionId: dest.id } : {}), previousSectionId: null } });
    await logAction(tx, { actorId: user.id, projectId: t.projectId, targetType: "task", targetId: id, action: "task.reopened", primary: false,
      before: { completedAt: t.completedAt, sectionId: t.sectionId }, after: { completedAt: null, byPlan: true } });
  }
}

async function persist(tx: Tx, user: Actor, role: Role, before: Project, after: Project) {
  const pid = after.id;
  // Rows: plan items, then deliverables, then micro achievements (each needs the one before it).
  const bItems = new Map(before.plan.items.map((x, i) => [x.id, { x, i }]));
  const aItems = after.plan.items;
  for (const [i, it] of aItems.entries()) {
    const row = {
      level: it.level, name: it.name, startWeek: wk(it.start), endWeek: wk(it.end), plannedStart: wk(it.plannedStart), plannedEnd: wk(it.plannedEnd),
      drawnOn: atOrNull(it.drawnOn), color: it.color ?? null, parentId: it.parentId ?? null, position: i,
    };
    const was = bItems.get(it.id);
    if (!was) await tx.planItem.create({ data: { id: it.id, projectId: pid, ...row } });
    else if (!same(was.x, it) || was.i !== i) await tx.planItem.update({ where: { id: it.id }, data: row });
  }
  const bDels = new Map(before.deliverables.map((d, i) => [d.id, { d, i }]));
  const stripD = (x: Deliverable) => ({ ...x, micros: undefined });
  for (const [i, d] of after.deliverables.entries()) {
    const row = {
      workstreamId: d.activityId!, title: d.title, ownerId: d.ownerId ?? null, status: d.status, weight: d.weight, startDate: at(d.startDate),
      dueDate: at(d.baseline), agreedDate: atOrNull(d.agreedDate), deliveredOn: atOrNull(d.deliveredOn), drawnOn: atOrNull(d.drawnOn),
      links: d.links ?? [], values: d.values ?? undefined, position: i,
    };
    const was = bDels.get(d.id);
    if (!was) await tx.planDeliverable.create({ data: { id: d.id, projectId: pid, ...row } });
    else if (!same(stripD(was.d), stripD(d)) || was.i !== i) await tx.planDeliverable.update({ where: { id: d.id }, data: row });
  }
  const bMicros = new Map(before.deliverables.flatMap((d) => d.micros).map((m) => [m.id, m]));
  const aMicros = after.deliverables.flatMap((d) => d.micros);
  const stripM = (x: Micro) => ({ ...x, tasks: undefined });
  for (const m of aMicros) {
    const row = {
      workstreamId: m.activityId!, deliverableId: m.deliverableId, title: m.title, doneMeans: m.doneMeans, ownerId: m.ownerId, weight: m.weight,
      status: m.status, targetWeek: wk(m.targetWeek)!, commitments: commitmentsOut(m.commitments) as object[], achievedWeek: wk(m.achievedWeek),
      order: m.order ?? null, addedOn: atOrNull(m.addedOn), proofUrl: m.evidence?.url || null,
      reopened: m.reopened ? { week: weekStartOf(m.reopened.week), on: m.reopened.on, tasks: m.reopened.tasks } : undefined,
      values: m.values ?? undefined,
    };
    const was = bMicros.get(m.id);
    if (!was) await tx.microAchievement.create({ data: { id: m.id, projectId: pid, ...row } });
    else if (!same(stripM(was), stripM(m))) {
      await tx.microAchievement.update({ where: { id: m.id }, data: row });
      if (was.reopened && !m.reopened) await tx.$executeRaw`UPDATE "MicroAchievement" SET "reopened" = NULL WHERE id = ${m.id}`;
    }
  }
  // Removed rows: micro achievements, then deliverables, then plan items. Their tasks stay, back on the list.
  const aMicroIds = new Set(aMicros.map((m) => m.id));
  const goneMicros = [...bMicros.keys()].filter((id) => !aMicroIds.has(id));
  if (goneMicros.length) {
    await tx.task.updateMany({ where: { microAchievementId: { in: goneMicros } }, data: { microAchievementId: null, planPosition: null } });
    await tx.microAchievement.deleteMany({ where: { id: { in: goneMicros }, projectId: pid } });
  }
  const aDelIds = new Set(after.deliverables.map((d) => d.id));
  const goneDels = [...bDels.keys()].filter((id) => !aDelIds.has(id));
  if (goneDels.length) await tx.planDeliverable.deleteMany({ where: { id: { in: goneDels }, projectId: pid } });
  const aItemIds = new Set(aItems.map((x) => x.id));
  const goneItems = [...bItems.keys()].filter((id) => !aItemIds.has(id));
  if (goneItems.length) await tx.planItem.deleteMany({ where: { id: { in: goneItems }, projectId: pid } });

  // The project's tasks: their place in the plan, due day, hours and done state. Name and owner change on the task itself.
  const bTasks = new Map(allTasks(before).map((x) => [x.t.id, x]));
  const seen = new Set<string>();
  const hours = (t: Task, k: string) => (typeof t.values?.[k] === "number" ? (t.values[k] as number) : null);
  for (const x of allTasks(after)) {
    seen.add(x.t.id);
    const was = bTasks.get(x.t.id);
    if (!was) continue; // a plan change never makes a task; new tasks come through the task routes
    const data: Record<string, unknown> = {};
    if (was.micro !== x.micro) data.microAchievementId = x.micro;
    if (was.pos !== x.pos || was.micro !== x.micro) data.planPosition = x.pos;
    if (was.t.dueDate !== x.t.dueDate && x.t.dueDate) data.dueDate = parseDueDate(x.t.dueDate);
    if (hours(was.t, "hours_planned") !== hours(x.t, "hours_planned")) data.plannedHours = hours(x.t, "hours_planned");
    if (hours(was.t, "hours_taken") !== hours(x.t, "hours_taken")) data.actualHours = hours(x.t, "hours_taken");
    if (Object.keys(data).length) await tx.task.updateMany({ where: { id: x.t.id, projectId: pid, deletedAt: null }, data });
    const wasDone = category(cfg, "task", was.t.status) === "done", isDone = category(cfg, "task", x.t.status) === "done";
    if (wasDone !== isDone) await setTaskDone(tx, user, role, x.t.id, isDone);
  }
  // A task that left the plan with its micro achievement is back on the list (a plan change never deletes a task).
  for (const [id, was] of bTasks) if (!seen.has(id) && was.micro) await tx.task.updateMany({ where: { id, projectId: pid }, data: { microAchievementId: null, planPosition: null } });
}

// ---------------------------------------------------------------- reading

/** The plan as the screen draws it. Promises that have come due on the clock are made first, as the tracker does. */
export async function getPlan(user: Actor, projectId: string): Promise<PlanData> {
  const first = await load(db, user, projectId);
  const p = first.data.project;
  const before = structuredClone(p);
  const tidied = M.tidyPostponements(cfg, first.ds) + M.autoPromise(cfg, first.ds, p.deliverables.flatMap((d) => d.micros));
  if (!tidied || !first.data.viewer.canEdit) return first.data;
  // Saved quietly: the clock made these, nobody did.
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
    await persist(tx, user, first.access.role, before, p);
  });
  return (await load(db, user, projectId)).data;
}

// ---------------------------------------------------------------- one change

const resolveArgs = (args: unknown[], ds: Dataset) => args.map((a) => (a === CFG_ARG ? cfg : a === DS_ARG ? ds : a));

/**
 * Where each change carries weeks and names (argument positions, counting the configuration and dataset). A week must be
 * a whole week inside the calendar; a name must be filled in and no longer than settings allow.
 */
const WEEK_ARGS: Record<string, { at: number[]; nullable?: boolean }> = {
  setItemWeeks: { at: [4, 5] }, addPlanItem: { at: [5, 6], nullable: true }, addMicroInCell: { at: [4] }, moveMicroWeekStretch: { at: [3] },
  setMicroWeek: { at: [3] }, moveDeliverable: { at: [3] }, setOutcome: { at: [3] }, addMicro: { at: [4] },
};
const NAME_ARGS: Record<string, number> = { addPlanItem: 4, renamePlanItem: 3, renameItem: 2, addMicroInCell: 5, placeDeliverable: 5, addMicro: 3 };
const bad = (msg: string) => new ApiError(400, msg);
function checkArgs(op: Op) {
  const w = WEEK_ARGS[op.fn];
  if (w) for (const i of w.at) { const v = op.args[i]; if (!(isWeek(v) || (w.nullable && v === null))) throw bad("That date is outside the calendar."); }
  if (op.fn === "placeDeliverable" && typeof op.args[4] === "number" && !isWeek(op.args[4])) throw bad("That date is outside the calendar.");
  const n = NAME_ARGS[op.fn];
  if (n !== undefined) {
    const v = op.args[n];
    if (typeof v !== "string" || !v.trim()) throw bad("A name is needed.");
    if (v.trim().length > cfg.views.timeline.nameMax) throw bad(`A name can be at most ${cfg.views.timeline.nameMax} characters.`);
  }
  if (op.fn === "movePlanItem" && op.args[3] !== -1 && op.args[3] !== 1) throw bad("That change could not be read.");
  for (const a of op.args) if (typeof a === "number" && !Number.isFinite(a)) throw bad("That change could not be read.");
}

/** Check what one engine call may touch before it runs. */
function guard(op: Op, ds: Dataset, projectId: string) {
  if (!op || typeof op.fn !== "string" || !PLAN_OPS.has(op.fn) || !Array.isArray(op.args)) throw new ApiError(400, "That change is not allowed here.");
  checkArgs(op);
  const ids = op.args.filter((a): a is string => typeof a === "string" && a !== CFG_ARG && a !== DS_ARG);
  if ((op.fn === "renameItem" || op.fn === "setOwner") && (ids[0] === projectId || ds.task.has(ids[0] ?? ""))) {
    throw new ApiError(400, "Change a task's name or owner on the task itself.");
  }
  if (op.fn === "setOwner" && !ds.project.get(projectId)!.members.some((m) => m.personId === ids[1])) throw new ApiError(400, "Choose someone on this project.");
  if (op.fn === "setDeliverableOwner" && !ds.project.get(projectId)!.members.some((m) => m.personId === ids[1])) throw new ApiError(400, "Choose someone on this project.");
  const fn = (M as unknown as Record<string, unknown>)[op.fn];
  if (typeof fn !== "function") throw new ApiError(400, "That change is not allowed here.");
  return fn as (...a: unknown[]) => unknown;
}

/**
 * One change as sent: its words (for Undo and Activity), the seed its new ids come from, its engine calls, the plan
 * version it was made on, and whether it was made in Edit plan.
 */
type EditBody = { label: string; seed: string; ops: Op[]; version: number; mode: "track" | "plan" };
export const MAX_OPS = 50;
const editBodyOk = (b: unknown): b is EditBody => {
  const x = b as Partial<EditBody> | null;
  return !!x && typeof x.label === "string" && x.label.length <= 500 && typeof x.seed === "string" && /^[a-z0-9]{4,40}$/.test(x.seed)
    && Array.isArray(x.ops) && x.ops.length > 0 && x.ops.length <= MAX_OPS && Number.isInteger(x.version) && (x.mode === "track" || x.mode === "plan");
};
/** Said when the plan changed after the screen last had it: the change is not replayed on a plan it was not made on. */
export const STALE_PLAN = "This plan was changed a moment ago (by someone else or in another tab). It is shown again as it is now: please make your change again.";

/** Check the caller may change this project's plan, before the body is read (APL-2651). */
export async function checkPlanWrite(user: Actor, projectId: string) {
  requireWrite(await projectAccess(user, projectId, { write: true }));
}

/**
 * Apply one change made on the Timeline: the engine calls it made, replayed on the saved plan, saved as the difference,
 * and logged once ("plan.edit") with the plan as it was, so Undo puts it back.
 */
export async function editPlan(user: Actor, projectId: string, body: unknown): Promise<PlanData> {
  if (!editBodyOk(body)) throw new ApiError(400, "That change could not be read.");
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
    const a = await projectAccess(user, projectId, { write: true, tx });
    requireWrite(a);
    const { data, ds } = await load(tx, user, projectId, a);
    if (body.version !== data.version) throw new ApiError(409, STALE_PLAN, { code: "stale_plan" });
    const p = data.project;
    // Rows keep the place they are shown in: the order as shown is saved with the change (as the tracker does).
    const before = structuredClone(p);
    M.freezeOrder(p);
    const frozen = structuredClone(p);
    M.seedIds(body.seed);
    try {
      for (const op of body.ops) {
        guard(op, ds, projectId)(...resolveArgs(op.args, ds));
        reindex(ds);
      }
      // The same settling step the screen ran: every rule that must hold after any change (see M.settle).
      M.settle(cfg, ds, projectId, body.mode);
      reindex(ds);
      fitSpan(p, ds.current);
    } finally { M.seedIds(null); }
    // A change that changed nothing saves nothing, not even the order.
    if (same(frozen, p)) return;
    await persist(tx, user, a.role, before, p);
    const version = data.version + 1;
    await tx.project.update({ where: { id: projectId }, data: { planVersion: version } });
    await logAction(tx, { actorId: user.id, projectId, targetType: "plan", targetId: projectId, action: "plan.edit",
      before: { project: before, version: data.version }, after: { label: body.label, version } });
    const ctx = reqCtx.getStore();
    if (ctx) ctx.undoLabel = body.label;
  }, { timeout: 20000 });
  return (await load(db, user, projectId)).data;
}

/** Undo of one plan change: is the plan still as that change left it? */
export async function planUnchangedSince(projectId: string, version: unknown) {
  // project-lookup-ok: only called by Undo after its own access check on this project.
  const p = await db.project.findUnique({ where: { id: projectId }, select: { planVersion: true } });
  return !!p && p.planVersion === version;
}

/** Put the plan back as it was before one change (inside Undo's transaction). */
export async function restorePlan(tx: Tx, user: Actor, projectId: string, snapshot: Project) {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
  const a = await projectAccess(user, projectId, { write: true, tx });
  requireWrite(a);
  const { data } = await load(tx, user, projectId, a);
  // Tasks gone since (in Trash) stay gone: only what is still there is put back.
  const live = new Set(allTasks(data.project).map((x) => x.t.id));
  const keep = (list: Task[]) => list.filter((t) => live.has(t.id));
  for (const d of snapshot.deliverables) for (const m of d.micros) m.tasks = keep(m.tasks);
  snapshot.unplanned = keep(snapshot.unplanned);
  await persist(tx, user, a.role, data.project, snapshot);
  await tx.project.update({ where: { id: projectId }, data: { planVersion: { increment: 1 } } });
}

// ---------------------------------------------------------------- a new task under a micro achievement

/**
 * A new project task typed under a micro achievement: due on that week's last working day (as the tracker adds tasks),
 * owned by the micro achievement's owner when they may hold tasks, else by whoever adds it.
 */
/** Before the body is read: the micro achievement exists and the caller may change its project (outsiders get its 404). */
export async function checkMicroWrite(user: Actor, microId: string) {
  const m = await db.microAchievement.findUnique({ where: { id: microId }, select: { projectId: true } });
  if (!m) throw notFound("Micro achievement");
  const a = await projectAccess(user, m.projectId, { write: true }).catch((e) => { throw e instanceof ApiError && e.status === 404 ? notFound("Micro achievement") : e; });
  requireWrite(a);
}

export async function addMicroTask(user: Actor, microId: string, input: { title: string; assigneeId?: string; plannedHours?: number | null }) {
  const m = await db.microAchievement.findUnique({ where: { id: microId } });
  if (!m) throw notFound("Micro achievement");
  const a = await projectAccess(user, m.projectId, { write: true }).catch((e) => { throw e instanceof ApiError && e.status === 404 ? notFound("Micro achievement") : e; });
  requireWrite(a);
  const cat = category(cfg, "commitment", m.status);
  if (cat === "done" || cat === "dropped") throw new ApiError(409, "Reopen it first to add work.");
  const cs = commitmentsIn(m.commitments);
  const week = cs.length ? cs[cs.length - 1].week : wkOf(m.targetWeek)!;
  const ownerWorks = await db.projectMember.findFirst({ where: { projectId: m.projectId, userId: m.ownerId, role: { in: ["LEADER", "EDITOR"] } } });
  const last = await db.task.aggregate({ where: { microAchievementId: microId, deletedAt: null }, _max: { planPosition: true }, _count: true });
  const id = await createTask(user, m.projectId, {
    title: input.title, dueDate: lastWorkingDay(weekStartOf(week)), assigneeId: input.assigneeId ?? (ownerWorks ? m.ownerId : user.id),
    microAchievementId: microId, plannedHours: input.plannedHours ?? null,
  });
  await db.task.update({ where: { id }, data: { planPosition: Math.max(last._max.planPosition ?? -1, last._count - 1) + 1 } });
  return { id };
}
