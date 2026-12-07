// Timeline tab: the rules the chart draws from (pure; no server needed).
import { describe, expect, it } from "vitest";
import {
  chartWeeks, deliverableState, hoursText, microState, parseTaskLine, weekCounts, weeksLate, workstreamFact, workstreamSpan,
  type Micro, type Plan, type Workstream,
} from "@/app/(app)/projects/[id]/timeline-model";
import { dayLabel, weekLabel } from "@/lib/plan-weeks";

const THIS = "2026-12-07"; // a Monday
const micro = (o: Partial<Micro>): Micro => ({
  id: "m", title: "M", weekStart: THIS, plannedWeekStart: THIS, owner: null, done: false, completedAt: null, tasks: [], ...o,
});
const ws = (o: Partial<Workstream>): Workstream => ({
  id: "w", name: "W", phaseId: null, startDate: null, endDate: null, position: 0, deliverables: [], microAchievements: [], ...o,
});
const plan = (o: Partial<Plan>): Plan => ({ canEdit: true, today: "2026-12-09", thisWeek: THIS, phases: [], workstreams: [], unplanned: [], people: [], ...o });

describe("which weeks the chart shows", () => {
  it("an empty plan shows this week, the week before, and at least 14 weeks", () => {
    const w = chartWeeks(plan({}));
    expect(w[0]).toBe("2026-11-30");
    expect(w).toContain(THIS);
    expect(w.length).toBe(14);
    expect(w.every((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1)).toBe(true);
  });
  it("stretches to cover phases and deliverables, plus three weeks after", () => {
    const w = chartWeeks(plan({
      phases: [{ id: "p", name: "P", startDate: "2026-10-01", endDate: "2026-10-20", position: 0 }],
      workstreams: [ws({ deliverables: [{ id: "d", name: "D", dueDate: "2027-05-05", deliveredAt: null, proofUrl: null }] })],
    }));
    expect(w[0]).toBe("2026-09-21"); // the week before the Monday of 1 Oct
    expect(w.at(-1)).toBe("2027-05-24"); // three weeks after the Monday of 5 May
  });
});

describe("a workstream's bar and counts", () => {
  it("uses its own dates, else the weeks its micro achievements and deliverables use", () => {
    expect(workstreamSpan(ws({ startDate: "2026-12-01", endDate: "2026-12-31" }))).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(workstreamSpan(ws({ microAchievements: [micro({ weekStart: "2026-12-14" }), micro({ weekStart: THIS })] }))).toEqual({ start: THIS, end: "2026-12-20" });
    expect(workstreamSpan(ws({}))).toBeNull();
  });
  it("counts micro achievements done out of planned, per week", () => {
    const c = weekCounts(ws({ microAchievements: [micro({ done: true }), micro({}), micro({ weekStart: "2026-12-14" })] }));
    expect(c.get(THIS)).toEqual({ done: 1, total: 2 });
    expect(c.get("2026-12-14")).toEqual({ done: 0, total: 1 });
  });
  it("gives one short fact: how many are late, else how many are done", () => {
    expect(workstreamFact(ws({}), THIS)).toBeNull();
    expect(workstreamFact(ws({ microAchievements: [micro({ weekStart: "2026-11-30", plannedWeekStart: "2026-11-30" }), micro({})] }), THIS)).toEqual({ text: "1 late", tone: "warn" });
    expect(workstreamFact(ws({ microAchievements: [micro({ done: true }), micro({})] }), THIS)).toEqual({ text: "1 of 2 done", tone: "plain" });
  });
});

describe("a micro achievement's state", () => {
  it("is done, late (its week passed), this week, or later", () => {
    expect(microState(micro({ done: true, weekStart: "2026-11-23" }), THIS)).toBe("done");
    expect(microState(micro({ weekStart: "2026-11-30" }), THIS)).toBe("late");
    expect(microState(micro({}), THIS)).toBe("now");
    expect(microState(micro({ weekStart: "2026-12-14" }), THIS)).toBe("later");
  });
  it("counts weeks late against the week it was first planned for", () => {
    expect(weeksLate(micro({}), THIS)).toBe(0);
    // Planned for 23 Nov, still open: two weeks late now.
    expect(weeksLate(micro({ weekStart: "2026-11-30", plannedWeekStart: "2026-11-23" }), THIS)).toBe(2);
    // Postponed to next week: one week late.
    expect(weeksLate(micro({ weekStart: "2026-12-14", plannedWeekStart: THIS }), THIS)).toBe(1);
    // Done in the week after it was planned: one week late, and it stays so.
    expect(weeksLate(micro({ done: true, weekStart: "2026-11-30", plannedWeekStart: "2026-11-23" }), THIS)).toBe(1);
  });
});

describe("deliverables, hours and labels", () => {
  it("a deliverable is delivered, late (date passed), or due", () => {
    const d = { id: "d", name: "D", dueDate: "2026-12-08", deliveredAt: null, proofUrl: null };
    expect(deliverableState(d, "2026-12-09")).toBe("late");
    expect(deliverableState(d, "2026-12-08")).toBe("due");
    expect(deliverableState({ ...d, deliveredAt: "2026-12-01T00:00:00Z" }, "2026-12-09")).toBe("delivered");
  });
  it("reads planned hours from the end of a typed task", () => {
    expect(parseTaskLine("Write test cases 4h")).toEqual({ title: "Write test cases", hours: 4 });
    expect(parseTaskLine("Review 2.5 hours")).toEqual({ title: "Review", hours: 2.5 });
    expect(parseTaskLine("Call client 30m")).toEqual({ title: "Call client", hours: 0.5 });
    expect(parseTaskLine("Book room 4")).toEqual({ title: "Book room 4", hours: null });
    expect(parseTaskLine("4h")).toEqual({ title: "4h", hours: null });
  });
  it("writes hours and dates plainly", () => {
    expect(hoursText(4)).toBe("4 h");
    expect(hoursText(2.5)).toBe("2.5 h");
    expect(hoursText(null)).toBe("");
    expect(weekLabel("2026-12-07")).toBe("7–13 Dec");
    expect(weekLabel("2026-12-28")).toBe("28 Dec – 3 Jan");
    expect(dayLabel("2027-01-21", 2026)).toBe("21 Jan 2027");
  });
});
