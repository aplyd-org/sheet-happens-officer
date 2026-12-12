// Timeline tab: the micro achievement tracker's project plan, on the project's own tasks. A change made on the screen is sent
// as the tracker engine's calls (with a seed for new ids), replayed and saved by the server, and undone through Undo.
// ZZ-TEST project and throwaway @aplyd.com people, cleaned up through the API in afterAll.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { account, cleanupZz, istDate, task, versionNow, zzProject, type Account } from "./helpers";
import { weekIndexOf, weekStartOf, CAL_WEEKS } from "@/lib/timeline/calendar";
import { addDays, lastWorkingDay, parse } from "@/lib/timeline/dates";

let leader: Account, editor: Account, viewer: Account, outsider: Account;
let projectId = "";
const today = istDate(0);
const thisWeek = weekIndexOf(today);
const monday = (w: number) => weekStartOf(w);

type Plan = {
  version: number;
  viewer: { canEdit: boolean };
  people: { id: string }[];
  project: {
    plan: { items: { id: string; level: string; name: string; start: number | null; end: number | null }[] };
    deliverables: { id: string; title: string; activityId: string; micros: { id: string; title: string; status: string; commitments: { week: number; outcome: string }[]; tasks: { id: string; dueDate: string; status: string }[] }[] }[];
    unplanned: { id: string; title: string; dueDate: string }[];
  };
};
const plan = async (who: Account = leader): Promise<Plan> => {
  const r = await who.c.get(`/api/projects/${projectId}/plan`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json;
};
let seedN = 0;
/** One change as the screen sends it: made on the plan version it last had (read first here), in Track mode unless said. */
const edit = async (who: Account, label: string, ops: { fn: string; args: unknown[] }[], opts: { version?: number; mode?: "track" | "plan" } = {}) => {
  const version = opts.version ?? (await who.c.get(`/api/projects/${projectId}/plan`)).json?.version ?? 0;
  return who.c.post(`/api/projects/${projectId}/plan/edit`, { label, seed: `t${(seedN++).toString(36).padStart(5, "0")}`, ops, version, mode: opts.mode ?? "track" });
};
const micros = (p: Plan) => p.project.deliverables.flatMap((d) => d.micros);

beforeAll(async () => {
  [leader, editor, viewer, outsider] = await Promise.all([account("planlead"), account("planedit"), account("planview"), account("planout")]);
  projectId = await zzProject(leader, "timeline");
  expect((await leader.c.post(`/api/projects/${projectId}/members`, { userId: editor.id, role: "EDITOR" })).status).toBe(201);
  expect((await leader.c.post(`/api/projects/${projectId}/members`, { userId: viewer.id, role: "VIEWER" })).status).toBe(201);
});
afterAll(async () => { await cleanupZz([projectId], [leader, editor, viewer, outsider]); });

describe("who may see and change the plan", () => {
  it("everyone on the project sees it; only a Leader or Editor may change it", async () => {
    expect((await plan(viewer)).viewer.canEdit).toBe(false);
    expect((await plan(editor)).viewer.canEdit).toBe(true);
    const r = await edit(viewer, "x", [{ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "phase", "Nope", thisWeek, thisWeek] }]);
    expect(r.status).toBe(403);
  });
  it("someone outside the project gets not found, before the body is read", async () => {
    expect((await outsider.c.get(`/api/projects/${projectId}/plan`)).status).toBe(404);
    const r = await outsider.c.call("POST", `/api/projects/${projectId}/plan/edit`, "not json at all");
    expect(r.status).toBe(404);
  });
  it("only the plan's own changes are accepted", async () => {
    expect((await edit(leader, "x", [{ fn: "removeProject", args: ["$ds", projectId] }])).status).toBe(400);
    expect((await edit(leader, "x", [{ fn: "renameItem", args: ["$ds", projectId, "Renamed"] }])).status).toBe(400);
    expect((await leader.c.post(`/api/projects/${projectId}/plan/edit`, { label: "x", seed: "bad seed!", ops: [] })).status).toBe(400);
  });
});

describe("a plan on the project's own tasks", () => {
  let wsId = "", microId = "", taskId = "", later = "";

  it("starts empty, with the project's open tasks waiting to be placed", async () => {
    taskId = await task(leader, projectId, { title: "Write the home page copy", dueDate: addDays(today, 21), assigneeId: editor.id });
    later = await task(leader, projectId, { title: "Pick a hosting plan", dueDate: addDays(today, 2) });
    const p = await plan();
    expect(p.project.plan.items).toEqual([]);
    expect(p.project.unplanned.map((t) => t.title).sort()).toEqual(["Pick a hosting plan", "Write the home page copy"]);
    expect(p.people.map((x) => x.id).sort()).toEqual([leader.id, editor.id, viewer.id].sort());
  });

  it("adds a phase and a workstream, and a micro achievement typed for this week is promised at once", async () => {
    const seed = "abcd1234";
    const r = await leader.c.post(`/api/projects/${projectId}/plan/edit`, { label: "Added: Design, Content", seed, version: (await plan()).version, mode: "track", ops: [
      { fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "phase", "Design", thisWeek, thisWeek + 3] },
      { fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "Content", thisWeek, thisWeek + 4] },
    ] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const items = (r.json as Plan).project.plan.items;
    expect(items.map((i) => [i.level, i.name, i.start, i.end])).toEqual([["phase", "Design", thisWeek, thisWeek + 3], ["activity", "Content", thisWeek, thisWeek + 4]]);
    // New ids come from the change's seed, so the screen and the server make the same ones.
    expect(items.every((i) => i.id.includes(seed))).toBe(true);
    wsId = items[1].id;
    const m = await edit(editor, "Added: Home page copy approved", [{ fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, wsId, thisWeek, "Home page copy approved", null, {}] }]);
    expect(m.status, JSON.stringify(m.json)).toBe(200);
    const p = m.json as Plan;
    // No deliverable on the row yet: the work is held under one named after the workstream, at the bar's end (the tracker's rule).
    expect(p.project.deliverables.map((d) => d.title)).toEqual(["Content"]);
    const mm = micros(p)[0];
    microId = mm.id;
    expect(mm.status).toBe("committed");
    expect(mm.commitments).toEqual([expect.objectContaining({ week: thisWeek, outcome: "pending" })]);
  });

  it("a waiting task put under it takes a day inside its week, and leaves the waiting list", async () => {
    const r = await edit(leader, "Write the home page copy is now under Home page copy approved", [{ fn: "placeTask", args: ["$cfg", "$ds", taskId, microId] }]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const p = r.json as Plan;
    expect(p.project.unplanned.map((t) => t.id)).toEqual([later]);
    const t = micros(p)[0].tasks[0];
    expect(t.id).toBe(taskId);
    // Same weekday in this week (or this week's last working day), never a day already past.
    expect(t.dueDate >= today || t.dueDate === lastWorkingDay(monday(thisWeek))).toBe(true);
    expect(weekIndexOf(t.dueDate)).toBe(thisWeek);
    const got = await leader.c.get(`/api/tasks/${taskId}`);
    expect(got.json.task.microAchievementId).toBe(microId);
    expect(got.json.task.dueDate).toBe(t.dueDate);
  });

  it("a task typed under it is one of the project's tasks, due on that week's last working day", async () => {
    const r = await leader.c.post(`/api/plan/micro-achievements/${microId}/tasks`, { title: "Review the copy", plannedHours: 2 });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    const got = await leader.c.get(`/api/tasks/${r.json.task.id}`);
    expect(got.json.task.dueDate).toBe(lastWorkingDay(monday(thisWeek)));
    expect(got.json.task.plannedHours).toBe(2);
    expect(got.json.task.microAchievementId).toBe(microId);
    const p = await plan();
    expect(micros(p)[0].tasks.map((t) => t.id)).toEqual([taskId, r.json.task.id]);
  });

  let doneUndo = "";
  it("Done ticks its open tasks the way List does (into the Done section), as one change Undo can take back", async () => {
    const r = await edit(leader, "Home page copy approved done", [{ fn: "setOutcome", args: ["$cfg", "$ds", microId, thisWeek, "achieved"] }]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    doneUndo = r.headers.get("x-undo-id") ?? "";
    expect(r.headers.get("x-undo-label")).toBe("Home page copy approved done");
    const p = r.json as Plan;
    expect(micros(p)[0].status).toBe("achieved");
    expect(micros(p)[0].tasks.every((t) => t.status === "done")).toBe(true);
    const got = await leader.c.get(`/api/tasks/${taskId}`);
    expect(got.json.task.completedAt).toBeTruthy();
  });

  it("Undo puts the plan back and reopens the tasks it ticked", async () => {
    const u = await leader.c.post(`/api/actions/${doneUndo}/undo`, {});
    expect(u.status, JSON.stringify(u.json)).toBe(200);
    expect(u.json.label).toBe("Home page copy approved done");
    // Said as written in "Undone: …" (names keep their capitals).
    expect(u.json.keepCase).toBe(true);
    const p = await plan();
    expect(micros(p)[0].status).toBe("committed");
    expect(micros(p)[0].tasks.every((t) => t.status !== "done")).toBe(true);
    expect((await leader.c.get(`/api/tasks/${taskId}`)).json.task.completedAt).toBeNull();
  });

  it("Undo is refused once the plan changed again since: the later change is undone first, never wiped", async () => {
    const a = await edit(leader, "Content renamed", [{ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "Copy"] }]);
    const id = a.headers.get("x-undo-id")!;
    await edit(editor, "Copy renamed", [{ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "Words"] }]);
    const u = await leader.c.post(`/api/actions/${id}/undo`, {});
    expect(u.status).toBe(409);
    expect(u.json.needsConfirm).toBeUndefined();
    // "Undo anyway" is not offered for a plan: it would also wipe the later change.
    const again = await leader.c.post(`/api/actions/${id}/undo`, { anyway: true });
    expect(again.status).toBe(409);
    expect((await plan()).project.plan.items.find((i) => i.id === wsId)?.name).toBe("Words");
  });

  it("a change made on a plan that has changed since is not saved: the screen is told to show the plan again", async () => {
    const v = (await plan()).version;
    expect((await edit(leader, "a", [{ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "Words 2"] }], { version: v })).status).toBe(200);
    const stale = await edit(editor, "b", [{ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "Words 3"] }], { version: v });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("stale_plan");
    expect((await plan()).project.plan.items.find((i) => i.id === wsId)?.name).toBe("Words 2");
    await edit(leader, "back", [{ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "Words"] }]);
  });

  it("what a change brings in is checked: weeks on the calendar, names present and not too long, no more than 50 calls", async () => {
    const bad = async (ops: { fn: string; args: unknown[] }[]) => (await edit(leader, "x", ops)).status;
    expect(await bad([{ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "Far", CAL_WEEKS + 5, CAL_WEEKS + 6] }])).toBe(400);
    expect(await bad([{ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "Half", 1.5, 3] }])).toBe(400);
    expect(await bad([{ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "  ", thisWeek, thisWeek] }])).toBe(400);
    expect(await bad([{ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "x".repeat(201)] }])).toBe(400);
    expect(await bad([{ fn: "movePlanItem", args: ["$ds", projectId, wsId, 3] }])).toBe(400);
    expect(await bad(Array.from({ length: 51 }, () => ({ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "Words"] })))).toBe(400);
    const p = (await leader.c.post(`/api/projects/${projectId}/plan/edit`, { label: "x", seed: "abcd9999", ops: [{ fn: "renamePlanItem", args: ["$ds", projectId, wsId, "Q"] }] }));
    expect(p.status).toBe(400);
  });

  it("Postpone moves it to next week with its open tasks, keeping the week it was promised for", async () => {
    const before = (await plan()).project;
    const due = micros({ project: before } as Plan)[0].tasks[0].dueDate;
    const r = await edit(leader, "postponed", [{ fn: "setOutcome", args: ["$cfg", "$ds", microId, thisWeek, "postpone"] }]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const m = micros(r.json as Plan)[0];
    expect(m.status).toBe("carried");
    expect(m.commitments.map((c) => [c.week, c.outcome])).toEqual([[thisWeek, "missed"], [thisWeek + 1, "pending"]]);
    expect(m.tasks[0].dueDate).toBe(addDays(due, 7));
    expect(parse(m.tasks[0].dueDate).getDay()).toBe(parse(due).getDay());
  });

  it("a removed draft lets its tasks go back to waiting, never to Trash", async () => {
    // Added for a coming week: a draft (not yet promised), which may be removed.
    const add = await edit(leader, "draft", [{ fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, wsId, thisWeek + 2, "Careers copy drafted", null, {}] }]);
    const draft = micros(add.json as Plan).find((m) => m.title === "Careers copy drafted")!;
    expect(draft.status).toBe("proposed");
    // Rows keep the place they were shown in: the order is saved with the change, the new one last.
    const row = micros(add.json as Plan) as unknown as { title: string; order: number | null }[];
    expect(row.every((m) => typeof m.order === "number")).toBe(true);
    expect(row.reduce((a, b) => (b.order! > a.order! ? b : a)).title).toBe("Careers copy drafted");
    await edit(leader, "placed", [{ fn: "placeTask", args: ["$cfg", "$ds", later, draft.id] }]);
    const r = await edit(leader, "removed", [{ fn: "removeMicro", args: ["$cfg", "$ds", draft.id] }]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((r.json as Plan).project.unplanned.map((t) => t.id)).toContain(later);
    const got = await leader.c.get(`/api/tasks/${later}`);
    expect(got.status).toBe(200);
    expect(got.json.task.deletedAt ?? null).toBeNull();
    expect(got.json.task.microAchievementId).toBeNull();
  });

  it("each change is one line in Activity, in its own words", async () => {
    const r = await leader.c.get(`/api/projects/${projectId}/activity`);
    expect(r.status).toBe(200);
    const text = JSON.stringify(r.json);
    expect(text).toContain("changed the plan: Home page copy approved done");
  });

  it("nothing about a plan change reaches a task's name or owner", async () => {
    const r = await edit(leader, "x", [{ fn: "setOwner", args: ["$ds", taskId, leader.id] }]);
    expect(r.status).toBe(400);
    const v = await versionNow(leader, taskId);
    expect(typeof v).toBe("string");
  });
});

describe("workstreams: order, phase link and remove", () => {
  let build = "", alpha = "", beta = "", draftTask = "";
  const acts = (p: Plan) => p.project.plan.items.filter((i) => i.level === "activity");
  const item = (p: Plan, id: string) => p.project.plan.items.find((i) => i.id === id) as (Plan["project"]["plan"]["items"][number] & { parentId?: string | null }) | undefined;

  it("a workstream moves up or down among the workstreams, and the order is kept", async () => {
    const r = await edit(leader, "Added: Build, Alpha, Beta", [
      { fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "phase", "Build", thisWeek + 1, thisWeek + 6] },
      { fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "Alpha", thisWeek + 1, thisWeek + 4] },
      { fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "Beta", thisWeek + 2, thisWeek + 5] },
    ]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const p = r.json as Plan;
    build = p.project.plan.items.find((i) => i.name === "Build")!.id;
    alpha = acts(p).find((i) => i.name === "Alpha")!.id;
    beta = acts(p).find((i) => i.name === "Beta")!.id;
    const m = await edit(leader, "Beta moved up", [{ fn: "movePlanItem", args: ["$ds", projectId, beta, -1] }]);
    expect(m.status, JSON.stringify(m.json)).toBe(200);
    const names = acts(await plan()).map((i) => i.name);
    expect(names.indexOf("Beta")).toBe(names.indexOf("Alpha") - 1);
    // Phases keep their own order: moving a workstream never moves past or among them.
    expect((await plan()).project.plan.items.filter((i) => i.level === "phase").map((i) => i.name)).toEqual(["Design", "Build"]);
  });

  it("where phases overlap at its start, which one a workstream is in is picked (and can be opened again)", async () => {
    // Alpha starts where Design and Build overlap.
    await edit(leader, "Alpha is now in Build", [{ fn: "setItemPhase", args: ["$cfg", "$ds", projectId, alpha, build] }]);
    expect(item(await plan(), alpha)?.parentId).toBe(build);
    await edit(leader, "open again", [{ fn: "setItemPhase", args: ["$cfg", "$ds", projectId, alpha, ""] }]);
    expect(item(await plan(), alpha)?.parentId ?? null).toBeNull();
  });

  it("a phase that does not cover the workstream's start cannot be picked", async () => {
    const r = await edit(leader, "Added: Launch", [{ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "phase", "Launch", thisWeek + 20, thisWeek + 21] }]);
    const launch = (r.json as Plan).project.plan.items.find((i) => i.name === "Launch")!.id;
    await edit(leader, "x", [{ fn: "setItemPhase", args: ["$cfg", "$ds", projectId, alpha, launch] }]);
    expect(item(await plan(), alpha)?.parentId ?? null).toBeNull();
    await edit(leader, "Removed: Launch", [{ fn: "deletePlanItem", args: ["$cfg", "$ds", projectId, launch] }]);
  });

  it("removing a workstream takes its drafts and deliverables; their tasks go back to Not in the plan yet; Undo brings it back", async () => {
    draftTask = await task(leader, projectId, { title: "Sketch the onboarding flow", dueDate: addDays(today, 14) });
    const add = await edit(leader, "draft", [{ fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, alpha, thisWeek + 2, "Onboarding sketched", null, {}] }]);
    const draft = micros(add.json as Plan).find((m) => m.title === "Onboarding sketched")!;
    expect(draft.status).toBe("proposed");
    await edit(leader, "placed", [{ fn: "placeTask", args: ["$cfg", "$ds", draftTask, draft.id] }]);
    const label = "Removed: Alpha · its open task is back in Not in the plan yet";
    const r = await edit(leader, label, [{ fn: "deletePlanItem", args: ["$cfg", "$ds", projectId, alpha] }]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    // Words a header cannot carry as they are (·, ’) go encoded, so the Undo message reads exactly as sent.
    expect(r.headers.get("x-undo-label-enc")).toBe("1");
    expect(decodeURIComponent(r.headers.get("x-undo-label")!)).toBe(label);
    const p = r.json as Plan;
    expect(item(p, alpha)).toBeUndefined();
    expect(p.project.deliverables.some((d) => d.activityId === alpha)).toBe(false);
    expect(p.project.unplanned.map((t) => t.id)).toContain(draftTask);
    const got = await leader.c.get(`/api/tasks/${draftTask}`);
    expect(got.json.task.deletedAt ?? null).toBeNull();
    const u = await leader.c.post(`/api/actions/${r.headers.get("x-undo-id")}/undo`, {});
    expect(u.status, JSON.stringify(u.json)).toBe(200);
    const back = await plan();
    expect(item(back, alpha)?.name).toBe("Alpha");
    expect(micros(back).find((m) => m.id === draft.id)?.tasks.map((t) => t.id)).toEqual([draftTask]);
    expect(back.project.unplanned.map((t) => t.id)).not.toContain(draftTask);
  });

  it("a workstream with promised work on it is not removed", async () => {
    const before = await plan();
    const words = acts(before).find((i) => micros(before).some((m) => m.commitments.length && (before.project.deliverables.find((d) => d.micros.includes(m))?.activityId === i.id)))!;
    expect(words).toBeTruthy();
    await edit(leader, "Removed", [{ fn: "deletePlanItem", args: ["$cfg", "$ds", projectId, words.id] }]);
    expect(item(await plan(), words.id)?.name).toBe(words.name);
  });

  it("a bar drawn for the first time stretches to cover work already on its row", async () => {
    // A workstream with no bar yet, and a micro achievement put on it for this week (as a drop from Not in the plan yet does).
    const add = await edit(leader, "Added: Gamma", [{ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "Gamma", null, null] }]);
    const gamma = acts(add.json as Plan).find((i) => i.name === "Gamma")!.id;
    await edit(leader, "work", [{ fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, gamma, thisWeek, "Gamma kicked off", null, {}] }]);
    // Drawn over three weeks that have passed: it still reaches this week, and that is its plan (so it is not late).
    const r = await edit(leader, "drawn", [{ fn: "setItemWeeks", args: ["$cfg", "$ds", projectId, gamma, thisWeek - 3, thisWeek - 1, { mode: "resize", plan: false }] }]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const g = item(r.json as Plan, gamma) as unknown as { start: number; end: number; plannedStart: number; plannedEnd: number };
    expect([g.start, g.end, g.plannedStart, g.plannedEnd]).toEqual([thisWeek - 3, thisWeek, thisWeek - 3, thisWeek]);
  });

  it("work added in a week before a bar starts stretches the bar's start back to it", async () => {
    const before = item(await plan(), beta) as unknown as { start: number };
    expect(before.start).toBe(thisWeek + 2);
    const r = await edit(leader, "early", [{ fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, beta, thisWeek, "Beta started early", null, {}] }]);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((item(r.json as Plan, beta) as unknown as { start: number }).start).toBe(thisWeek);
  });

  it("a delivered deliverable keeps its date", async () => {
    const p = await plan();
    const d = p.project.deliverables.find((x) => x.activityId === beta) ?? p.project.deliverables[0];
    await edit(leader, "delivered", [{ fn: "markDelivered", args: ["$cfg", "$ds", d.id, true] }]);
    const was = (await plan()).project.deliverables.find((x) => x.id === d.id) as unknown as { baseline: string };
    await edit(leader, "moved", [{ fn: "setDeliverableDate", args: ["$cfg", "$ds", d.id, addDays(was.baseline, 14)] }]);
    expect(((await plan()).project.deliverables.find((x) => x.id === d.id) as unknown as { baseline: string }).baseline).toBe(was.baseline);
    await edit(leader, "undelivered", [{ fn: "markDelivered", args: ["$cfg", "$ds", d.id, false] }]);
  });

  it("a Viewer cannot change the order, the link or remove", async () => {
    const r = await edit(viewer, "x", [{ fn: "movePlanItem", args: ["$ds", projectId, beta, 1] }]);
    expect(r.status).toBe(403);
  });
});
