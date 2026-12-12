// Timeline engine rules, checked on their own (no server): the one home for each rule the screen and the server share.
// A plan made here is in memory only.
import { describe, expect, it } from "vitest";
import { CFG, buildDs, isWeek, reindex, weekIndexOf, weekStartOf, CAL_WEEKS } from "@/lib/timeline/calendar";
import * as M from "@/lib/timeline/mutate";
import { planRollup } from "@/lib/timeline/analysis";
import { addDays } from "@/lib/timeline/dates";
import type { Dataset, Project } from "@/lib/timeline/model";

const today = "2026-12-09"; // a Wednesday
const now = weekIndexOf(today);
const PID = "p1";

function fresh(): Dataset {
  const project: Project = {
    id: PID, name: "Test", client: "", type: "", portfolio: "", custom: {}, leadId: "u1", status: "active",
    startWeek: now, endWeek: now, startDate: weekStartOf(now), endDate: weekStartOf(now),
    members: [{ personId: "u1", role: "LEADER", planned: {}, actual: {} }, { personId: "u2", role: "EDITOR", planned: {}, actual: {} }],
    deliverables: [], plan: { items: [], agreed: false }, unplanned: [], blockers: [], checkins: {},
  };
  return buildDs(CFG, { today, project, people: [
    { id: "u1", name: "Asha Rao", team: "", isLead: true, capacityHours: 40 },
    { id: "u2", name: "Ben Ito", team: "", isLead: false, capacityHours: 40 },
  ] });
}
const proj = (ds: Dataset) => ds.project.get(PID)!;
const item = (ds: Dataset, id: string) => proj(ds).plan.items.find((x) => x.id === id)!;
const micros = (ds: Dataset) => proj(ds).deliverables.flatMap((d) => d.micros);
/** One change as the screen and the server make it: the calls, then the settling step. */
const change = (ds: Dataset, fn: (ds: Dataset) => void, mode: "track" | "plan" = "track") => { fn(ds); reindex(ds); M.settle(CFG, ds, PID, mode); reindex(ds); };

describe("the calendar", () => {
  it("runs from 2020 to 2060, so no plan date falls off it", () => {
    expect(weekStartOf(0)).toBe("2020-01-06");
    expect(weekStartOf(CAL_WEEKS - 1) >= "2059-12-25").toBe(true);
    expect(isWeek(now)).toBe(true);
    expect(isWeek(-1)).toBe(false);
    expect(isWeek(CAL_WEEKS)).toBe(false);
    expect(isWeek(2.5)).toBe(false);
  });
});

describe("phases", () => {
  it("a phase typed without dates starts this week, takes the next free colour, and has no planned dates", () => {
    const ds = fresh();
    const a = M.addPlanItem(CFG, ds, PID, "phase", "Design")!;
    const b = M.addPlanItem(CFG, ds, PID, "phase", "Build")!;
    expect([item(ds, a).start, item(ds, a).end]).toEqual([now, now + CFG.views.timeline.newPhaseWeeks - 1]);
    expect(item(ds, a).color).toBeTruthy();
    expect(item(ds, b).color).not.toBe(item(ds, a).color);
    expect(item(ds, a).plannedStart).toBeUndefined();
    expect(M.itemFixed(CFG, ds, item(ds, a))).toBe(false);
  });

  it("dates given the wrong way round are swapped; one date alone is not a bar", () => {
    const ds = fresh();
    const w = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now + 4, now + 1)!;
    expect([item(ds, w).start, item(ds, w).end]).toEqual([now + 1, now + 4]);
    const x = M.addPlanItem(CFG, ds, PID, "activity", "Loose", now, null)!;
    expect([item(ds, x).start, item(ds, x).end]).toEqual([null, null]);
    expect(M.addPlanItem(CFG, ds, PID, "deliverable", "Not a row", now, now)).toBeNull();
    expect(M.addPlanItem(CFG, ds, PID, "activity", "   ", now, now)).toBeNull();
  });

  it("a colour that is not in the list, or on a workstream, is refused", () => {
    const ds = fresh();
    const ph = M.addPlanItem(CFG, ds, PID, "phase", "Design")!;
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now, now)!;
    const was = item(ds, ph).color;
    M.setPhaseColor(CFG, ds, PID, ph, "no-such-colour");
    expect(item(ds, ph).color).toBe(was);
    M.setPhaseColor(CFG, ds, PID, ws, CFG.phaseColors[0].key);
    expect(item(ds, ws).color).toBeUndefined();
  });
});

describe("which phase a workstream is in", () => {
  it("the phase its bar starts in; asked only where phases overlap there; a pick outside the choices is refused", () => {
    const ds = fresh();
    const design = M.addPlanItem(CFG, ds, PID, "phase", "Design", now, now + 3)!;
    const build = M.addPlanItem(CFG, ds, PID, "phase", "Build", now + 2, now + 8)!;
    const later = M.addPlanItem(CFG, ds, PID, "phase", "Launch", now + 9, now + 10)!;
    const early = M.addPlanItem(CFG, ds, PID, "activity", "Sketches", now, now + 1)!;
    const both = M.addPlanItem(CFG, ds, PID, "activity", "Prototype", now + 2, now + 5)!;
    const none = M.addPlanItem(CFG, ds, PID, "activity", "Undrawn")!;
    const p = proj(ds);
    expect(M.phaseOf(CFG, p, item(ds, early))).toEqual({ phase: item(ds, design), choices: [] });
    expect(M.phaseOf(CFG, p, item(ds, none))).toEqual({ phase: null, choices: [] });
    // Design and Build both cover its first week: not decided until someone picks.
    const ask = M.phaseOf(CFG, p, item(ds, both));
    expect(ask.phase).toBeNull();
    expect(ask.choices.map((x) => x.id)).toEqual([design, build]);
    M.setItemPhase(CFG, ds, PID, both, later);
    expect(item(ds, both).parentId).toBeUndefined();
    M.setItemPhase(CFG, ds, PID, both, build);
    expect(M.phaseOf(CFG, p, item(ds, both)).phase?.id).toBe(build);
    // Moved to where only Build covers its start: its dates decide again, whatever was picked.
    M.setItemWeeks(CFG, ds, PID, both, now + 6, now + 7, { mode: "move" });
    expect(M.phaseOf(CFG, p, item(ds, both))).toEqual({ phase: item(ds, build), choices: [] });
  });
});

describe("a workstream's bar covers its work (one rule, after every change)", () => {
  it("work added before the bar starts or after it ends stretches the bar", () => {
    const ds = fresh();
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now + 2, now + 3)!;
    change(ds, (d) => M.addMicroInCell(CFG, d, PID, ws, now, "Kick-off"));
    expect(item(ds, ws).start).toBe(now);
    change(ds, (d) => M.addMicroInCell(CFG, d, PID, ws, now + 6, "Sign-off"));
    expect(item(ds, ws).end).toBe(now + 6);
  });

  it("postponing the last week's work stretches the bar to the next week", () => {
    const ds = fresh();
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now, now)!;
    change(ds, (d) => M.addMicroInCell(CFG, d, PID, ws, now, "Draft"));
    const m = micros(ds)[0];
    change(ds, (d) => M.setOutcome(CFG, d, m.id, now, "postpone"));
    expect(item(ds, ws).end).toBe(now + 1);
  });

  it("a plan saved with work outside its bar (before this rule) is read with the bar covering it", () => {
    const ds = fresh();
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now + 4, now + 6)!;
    change(ds, (d) => M.addMicroInCell(CFG, d, PID, ws, now + 5, "Later"));
    micros(ds)[0].targetWeek = now + 1; // as an older screen could have left it
    M.coverWork(CFG, ds, PID);
    expect([item(ds, ws).start, item(ds, ws).end]).toEqual([now + 1, now + 6]);
  });

  it("the first micro achievement on a workstream makes a deliverable named after it, at the bar's end", () => {
    const ds = fresh();
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now, now + 2)!;
    change(ds, (d) => M.addMicroInCell(CFG, d, PID, ws, now, "Draft", "Ben Ito"));
    const d = proj(ds).deliverables[0];
    expect(d.title).toBe("Copy");
    expect(d.activityId).toBe(ws);
    expect(M.deliverableWeek(ds, d)).toBe(now + 2);
    // An owner typed by name is matched to the project's member.
    expect(micros(ds)[0].ownerId).toBe("u2");
  });
});

describe("removing a workstream", () => {
  it("says why not: promised, done, delivered, or dropped work (which stays on record)", () => {
    const ds = fresh();
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now, now + 2)!;
    expect(M.removeBlock(CFG, ds, PID, ws)).toBeNull();
    change(ds, (d) => M.addMicroInCell(CFG, d, PID, ws, now, "Draft"));
    expect(M.removeBlock(CFG, ds, PID, ws)).toBe("promised");
    const m = micros(ds)[0];
    const dropped = CFG.statuses.commitment.find((x) => x.category === "dropped")!.key;
    m.status = dropped;
    m.commitments = m.commitments.map((c) => ({ ...c, outcome: "dropped" }));
    expect(M.removeBlock(CFG, ds, PID, ws)).toBe("dropped");
    M.deletePlanItem(CFG, ds, PID, ws);
    expect(proj(ds).plan.items.some((x) => x.id === ws)).toBe(true);
  });

  it("a workstream with only drafts goes; its open tasks go back to Not in the plan yet, done ones do not", () => {
    const ds = fresh();
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now + 4, now + 6)!;
    change(ds, (d) => M.addMicroInCell(CFG, d, PID, ws, now + 5, "Later"));
    const m = micros(ds)[0];
    const open = CFG.statuses.task.find((x) => x.category !== "done")!.key;
    const done = CFG.statuses.task.find((x) => x.category === "done")!.key;
    m.tasks.push({ id: "t-open", title: "Open", ownerId: "u1", status: open, dueDate: today } as never, { id: "t-done", title: "Done", ownerId: "u1", status: done, dueDate: today } as never);
    reindex(ds);
    expect(M.removeBlock(CFG, ds, PID, ws)).toBeNull();
    M.deletePlanItem(CFG, ds, PID, ws);
    expect(proj(ds).plan.items.some((x) => x.id === ws)).toBe(false);
    expect(proj(ds).unplanned.map((t) => t.id)).toEqual(["t-open"]);
  });
});

describe("deliverables", () => {
  it("a delivered one keeps its date; a date that is not a real day is refused", () => {
    const ds = fresh();
    const ws = M.addPlanItem(CFG, ds, PID, "activity", "Copy", now, now + 2)!;
    M.placeDeliverable(CFG, ds, PID, ws, now + 2, "Copy live");
    reindex(ds);
    const d = proj(ds).deliverables[0];
    const was = d.baseline;
    M.setDeliverableDate(CFG, ds, d.id, "2027-02-30");
    expect(d.baseline).toBe(was);
    d.deliveredOn = today;
    M.setDeliverableDate(CFG, ds, d.id, addDays(was, 7));
    expect(d.baseline).toBe(was);
  });
});

describe("lateness is a fact", () => {
  it("an empty workstream past its end is not late; one with open work is", () => {
    const ds = fresh();
    const empty = M.addPlanItem(CFG, ds, PID, "activity", "Empty", now - 4, now - 2)!;
    const busy = M.addPlanItem(CFG, ds, PID, "activity", "Busy", now - 4, now - 2)!;
    for (const id of [empty, busy]) item(ds, id).drawnOn = undefined;
    M.placeDeliverable(CFG, ds, PID, busy, now - 2, "Busy done");
    reindex(ds);
    const d = proj(ds).deliverables[0];
    d.micros.push({ id: "m1", projectId: PID, deliverableId: d.id, activityId: busy, title: "Open work", doneMeans: "", ownerId: "u1", weight: 1,
      status: CFG.statuses.commitment.find((x) => x.category === "planned")!.key, targetWeek: now - 3, confidence: "high",
      commitments: [{ week: now - 3, outcome: "pending", confidence: "high", reason: "" }], achievedWeek: null, evidence: null, tasks: [], addedOn: today } as never);
    reindex(ds);
    const roll = planRollup(CFG, ds, proj(ds), now);
    expect(roll.activities.get(empty)).toMatchObject({ late: 0, band: "none", totalN: 0 });
    expect(roll.activities.get(busy)!.late).toBeGreaterThan(0);
  });
});

describe("dates typed on an add line", () => {
  it("reads 2027-01-15, 15/01/2027 and 15 Jan 2027 alike; one date is that week; nonsense is no dates", () => {
    const ds = fresh();
    const w = weekIndexOf("2027-01-15");
    expect(M.typedWeeks(ds, "2027-01-15", "")).toEqual({ a: w, b: w });
    expect(M.typedWeeks(ds, "15/01/2027", "15 Jan 2027")).toEqual({ a: w, b: w });
    expect(M.typedWeeks(ds, "29 Jan 2027", "2027-01-15")).toEqual({ a: w, b: w + 2 });
    expect(M.typedWeeks(ds, "31/02/2027", "soon")).toEqual({ a: null, b: null });
    expect(M.typedWeeks(ds, "3", "")).toEqual({ a: null, b: null });
  });
});
