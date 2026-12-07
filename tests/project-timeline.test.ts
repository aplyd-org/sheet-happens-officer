// Timeline tab (project plan): phases, workstreams, deliverables, micro achievements, and the project's own tasks under them.
// ZZ-TEST project and throwaway @aplyd.com people, cleaned up through the API in afterAll.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { account, cleanupZz, istDate, task, versionNow, zzProject, type Account } from "./helpers";
import { addDaysTo, mondayOf, weeksBetween } from "@/lib/plan";

let leader: Account, editor: Account, viewer: Account, outsider: Account;
let projectId = "";
const thisMonday = mondayOf(istDate(0));
const nextMonday = addDaysTo(thisMonday, 7);
const plan = async (who: Account = leader) => {
  const r = await who.c.get(`/api/projects/${projectId}/plan`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json;
};

beforeAll(async () => {
  [leader, editor, viewer, outsider] = await Promise.all([account("planlead"), account("planedit"), account("planview"), account("planout")]);
  projectId = await zzProject(leader, "timeline");
  expect((await leader.c.post(`/api/projects/${projectId}/members`, { userId: editor.id, role: "EDITOR" })).status).toBe(201);
  expect((await leader.c.post(`/api/projects/${projectId}/members`, { userId: viewer.id, role: "VIEWER" })).status).toBe(201);
});
afterAll(async () => { await cleanupZz([projectId], [leader, editor, viewer, outsider]); });

describe("week helpers", () => {
  it("finds the Monday of any day and counts whole weeks", () => {
    expect(mondayOf("2026-12-07")).toBe("2026-12-07"); // a Monday
    expect(mondayOf("2026-12-13")).toBe("2026-12-07"); // its Sunday
    expect(mondayOf("2026-12-14")).toBe("2026-12-14");
    expect(mondayOf("2027-01-01")).toBe("2026-12-28"); // across a year end
    expect(weeksBetween("2026-12-07", "2026-12-21")).toBe(2);
    expect(weeksBetween("2026-12-21", "2026-12-07")).toBe(-2);
  });
});

describe("building a plan", () => {
  let phaseId = "", workstreamId = "", microId = "";

  it("an empty project has an empty plan and lists its people", async () => {
    const p = await plan();
    expect(p.phases).toEqual([]);
    expect(p.workstreams).toEqual([]);
    expect(p.canEdit).toBe(true);
    expect(p.thisWeek).toBe(thisMonday);
    expect(p.people.map((x: { id: string }) => x.id).sort()).toEqual([leader.id, editor.id, viewer.id].sort());
  });

  it("adds a phase, refusing an end before its start", async () => {
    const bad = await leader.c.post(`/api/projects/${projectId}/plan/phases`, { name: "Diagnose", startDate: istDate(10), endDate: istDate(0) });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/end date is before the start/);
    const r = await editor.c.post(`/api/projects/${projectId}/plan/phases`, { name: "Diagnose", startDate: istDate(0), endDate: istDate(20) });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    phaseId = r.json.phase.id;
  });

  it("adds a workstream in that phase, and a deliverable on it", async () => {
    const w = await editor.c.post(`/api/projects/${projectId}/plan/workstreams`, { name: "Field diagnostic", phaseId, startDate: thisMonday, endDate: addDaysTo(nextMonday, 6) });
    expect(w.status, JSON.stringify(w.json)).toBe(201);
    workstreamId = w.json.workstream.id;
    const d = await editor.c.post(`/api/plan/workstreams/${workstreamId}/deliverables`, { name: "Diagnostic report", dueDate: istDate(9) });
    expect(d.status).toBe(201);
    const p = await plan();
    expect(p.workstreams[0]).toMatchObject({ name: "Field diagnostic", phaseId, deliverables: [{ name: "Diagnostic report", dueDate: istDate(9), deliveredAt: null }] });
  });

  it("holds a micro achievement to one week: the week must start on a Monday", async () => {
    const tuesday = addDaysTo(thisMonday, 1);
    const bad = await editor.c.post(`/api/plan/workstreams/${workstreamId}/micro-achievements`, { title: "Contract signed", weekStart: tuesday });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/one week, Monday to Sunday/);
    const r = await editor.c.post(`/api/plan/workstreams/${workstreamId}/micro-achievements`, { title: "Contract signed", weekStart: thisMonday, ownerId: viewer.id });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    microId = r.json.microAchievement.id;
  });

  it("lets any project member own a micro achievement, but not an outsider", async () => {
    const bad = await editor.c.patch(`/api/plan/micro-achievements/${microId}`, { ownerId: outsider.id });
    expect(bad.status).toBe(400);
    const m = (await plan()).workstreams[0].microAchievements[0];
    expect(m.owner).toEqual({ id: viewer.id, name: viewer.name });
    expect(m).toMatchObject({ weekStart: thisMonday, plannedWeekStart: thisMonday, done: false, tasks: [] });
  });

  it("adds a task under the micro achievement: an ordinary project task, due that Sunday", async () => {
    const r = await editor.c.post(`/api/plan/micro-achievements/${microId}/tasks`, { title: "Prepare first draft", plannedHours: 4, assigneeId: editor.id });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    const id = r.json.task.id;
    const t = (await plan()).workstreams[0].microAchievements[0].tasks[0];
    expect(t).toMatchObject({ id, title: "Prepare first draft", plannedHours: 4, dueDate: addDaysTo(thisMonday, 6), done: false, assignee: { id: editor.id } });
    // The same task is on the List and Board.
    const list = await editor.c.get(`/api/projects/${projectId}/tasks`);
    const all = list.json.sections.flatMap((s: { tasks: { id: string; microAchievementId: string | null; plannedHours: number | null }[] }) => s.tasks);
    expect(all.find((x: { id: string }) => x.id === id)).toMatchObject({ microAchievementId: microId, plannedHours: 4 });
  });

  it("puts an existing task under the micro achievement and records hours taken when done", async () => {
    const id = await task(leader, projectId, { title: "Internal review", dueDate: istDate(2) });
    expect((await plan()).unplanned.map((x: { id: string }) => x.id)).toContain(id);
    const linked = await editor.c.patch(`/api/tasks/${id}/plan`, { microAchievementId: microId, plannedHours: 2 });
    expect(linked.status, JSON.stringify(linked.json)).toBe(200);
    expect((await editor.c.post(`/api/tasks/${id}/complete`, { expectedUpdatedAt: await versionNow(editor, id) })).status).toBe(200);
    expect((await editor.c.patch(`/api/tasks/${id}/plan`, { actualHours: 3.5 })).status).toBe(200);
    const p = await plan();
    expect(p.unplanned.map((x: { id: string }) => x.id)).not.toContain(id);
    expect(p.workstreams[0].microAchievements[0].tasks.find((x: { id: string }) => x.id === id)).toMatchObject({ done: true, plannedHours: 2, actualHours: 3.5 });
  });

  it("refuses to put a subtask in the plan on its own", async () => {
    const parent = await task(leader, projectId, { title: "Parent", dueDate: istDate(3) });
    const sub = await task(leader, projectId, { title: "Child", parentId: parent });
    const r = await editor.c.patch(`/api/tasks/${sub}/plan`, { microAchievementId: microId });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/Subtasks follow their parent/);
  });

  it("postpones a micro achievement by one week, keeping the week it was first planned for", async () => {
    expect((await editor.c.patch(`/api/plan/micro-achievements/${microId}`, { postpone: true })).status).toBe(200);
    expect((await plan()).workstreams[0].microAchievements[0]).toMatchObject({ weekStart: nextMonday, plannedWeekStart: thisMonday });
  });

  it("marks it done, refuses to postpone it then, and can mark it not done again", async () => {
    expect((await editor.c.patch(`/api/plan/micro-achievements/${microId}`, { done: true })).status).toBe(200);
    expect((await plan()).workstreams[0].microAchievements[0].done).toBe(true);
    expect((await editor.c.patch(`/api/plan/micro-achievements/${microId}`, { postpone: true })).status).toBe(409);
    expect((await editor.c.patch(`/api/plan/micro-achievements/${microId}`, { done: false })).status).toBe(200);
  });

  it("marks a deliverable delivered with a link as proof, and refuses a link that is not a web address", async () => {
    const d = (await plan()).workstreams[0].deliverables[0];
    expect((await editor.c.patch(`/api/plan/deliverables/${d.id}`, { proofUrl: "not a link" })).status).toBe(400);
    expect((await editor.c.patch(`/api/plan/deliverables/${d.id}`, { delivered: true, proofUrl: "https://example.com/report" })).status).toBe(200);
    expect((await plan()).workstreams[0].deliverables[0]).toMatchObject({ proofUrl: "https://example.com/report" });
    expect((await plan()).workstreams[0].deliverables[0].deliveredAt).not.toBeNull();
  });

  it("writes plain sentences to the project's Activity", async () => {
    const r = await leader.c.get(`/api/projects/${projectId}/activity`);
    const what = r.json.items.map((x: { what: string }) => x.what).join("\n");
    expect(what).toMatch(/added the phase "Diagnose"/);
    expect(what).toMatch(/added the workstream "Field diagnostic"/);
    expect(what).toMatch(/planned the micro achievement "Contract signed" for the week of/);
    expect(what).toMatch(/postponed the micro achievement "Contract signed"/);
    expect(what).toMatch(/marked the deliverable "Diagnostic report" delivered/);
    expect(what).not.toMatch(/made a change/);
  });

  it("removing a micro achievement keeps its tasks: they become tasks not in the plan", async () => {
    const before = (await plan()).workstreams[0].microAchievements[0].tasks.map((x: { id: string }) => x.id);
    expect(before.length).toBe(2);
    expect((await leader.c.del(`/api/plan/micro-achievements/${microId}`)).status).toBe(200);
    const p = await plan();
    expect(p.workstreams[0].microAchievements).toEqual([]);
    for (const id of before) expect(p.unplanned.map((x: { id: string }) => x.id)).toContain(id);
  });

  it("removing a phase keeps its workstreams; removing a workstream takes its deliverables", async () => {
    expect((await leader.c.del(`/api/plan/phases/${phaseId}`)).status).toBe(200);
    expect((await plan()).workstreams[0].phaseId).toBeNull();
    expect((await leader.c.del(`/api/plan/workstreams/${workstreamId}`)).status).toBe(200);
    expect((await plan()).workstreams).toEqual([]);
  });
});

describe("who may see and change the plan", () => {
  it("a Viewer sees the plan but cannot change it", async () => {
    const p = await plan(viewer);
    expect(p.canEdit).toBe(false);
    const r = await viewer.c.post(`/api/projects/${projectId}/plan/phases`, { name: "X", startDate: istDate(0), endDate: istDate(1) });
    expect(r.status).toBe(403);
  });

  it("an outsider gets not found, before the body is read", async () => {
    expect((await outsider.c.get(`/api/projects/${projectId}/plan`)).status).toBe(404);
    // An invalid body still answers 404: access is checked first.
    expect((await outsider.c.post(`/api/projects/${projectId}/plan/phases`, { nonsense: true })).status).toBe(404);
    const w = await leader.c.post(`/api/projects/${projectId}/plan/workstreams`, { name: "Kept for the outsider check" });
    expect(w.status).toBe(201);
    expect((await outsider.c.patch(`/api/plan/workstreams/${w.json.workstream.id}`, { nonsense: true })).status).toBe(404);
    expect((await outsider.c.del(`/api/plan/workstreams/${w.json.workstream.id}`)).status).toBe(404);
  });

  it("signed out is refused", async () => {
    const r = await fetch(`${process.env.TASKBOARD_URL ?? "http://localhost:3000"}/api/projects/${projectId}/plan`);
    expect(r.status).toBe(401);
  });
});
