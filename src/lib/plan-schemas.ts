// Timeline tab (project plan): request bodies. Dates are India calendar days, "YYYY-MM-DD".
import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-07.");
const name = (what: string) => z.string().trim().min(1, `Give the ${what} a name.`).max(200);
// Hours: optional, at most 2 decimals' worth of precision is kept by rounding to the quarter hour on screen.
export const hoursField = z.number().min(0, "Hours cannot be negative.").max(999, "Use fewer than 1000 hours.").nullable();

export const phaseCreate = z.object({ name: name("phase"), startDate: day, endDate: day });
export const phaseUpdate = z.object({ name: name("phase").optional(), startDate: day.optional(), endDate: day.optional() });

export const workstreamCreate = z.object({
  name: name("workstream"), phaseId: z.string().min(1).nullish(), startDate: day.nullish(), endDate: day.nullish(),
});
export const workstreamUpdate = z.object({
  name: name("workstream").optional(), phaseId: z.string().min(1).nullish(), startDate: day.nullish(), endDate: day.nullish(),
  position: z.number().int().min(0).max(10_000).optional(),
});

const proof = z.string().trim().max(2000).refine((u) => /^https?:\/\/\S+$/i.test(u), "Paste a link that starts with http:// or https://.");
export const deliverableCreate = z.object({ name: name("deliverable"), dueDate: day });
export const deliverableUpdate = z.object({
  name: name("deliverable").optional(), dueDate: day.optional(), delivered: z.boolean().optional(), proofUrl: proof.nullish().or(z.literal("")),
});

export const microCreate = z.object({
  title: z.string().trim().min(1, "Say what will be achieved.").max(300),
  weekStart: day, ownerId: z.string().min(1).nullish(),
});
export const microUpdate = z.object({
  title: z.string().trim().min(1, "Say what will be achieved.").max(300).optional(),
  ownerId: z.string().min(1).nullable().optional(),
  done: z.boolean().optional(),
  postpone: z.literal(true).optional(),
  // Edit plan: move to another week. replan=true moves the planned week too (the plan itself changes).
  weekStart: day.optional(), replan: z.boolean().optional(),
});

export const microTaskCreate = z.object({
  title: z.string().trim().min(1, "Give the task a title.").max(500),
  assigneeId: z.string().min(1).optional(),
  plannedHours: hoursField.optional(),
  dueDate: day.optional(),
});

export const taskPlanUpdate = z.object({
  microAchievementId: z.string().min(1).nullable().optional(),
  plannedHours: hoursField.optional(),
  actualHours: hoursField.optional(),
});
