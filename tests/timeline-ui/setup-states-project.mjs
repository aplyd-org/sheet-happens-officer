#!/usr/bin/env node
// Makes (once) the project "ZZ-TEST Timeline UI states" in the TEST COPY, with what the visual-check project lacks:
// more than 8 workstreams (so rows are the short 46px kind), a very long workstream name, deliverables in neighbouring
// weeks and in one week (a "many" diamond), one near the right edge (label to the left), late and coming work.
// Only through the app's own API (POST /api/projects, POST /api/projects/:id/plan/edit). Its id goes to
// states-project.json, which snapshot.mjs and layout-check.mjs then use too. Run it before taking a baseline, never between
// a baseline and the after-snapshot.
//
//   node tests/timeline-ui/setup-states-project.mjs
import { existsSync, writeFileSync } from "node:fs";
import { BASE, STATES_FILE, launch, signedIn, statesProject } from "./lib.mjs";

if (existsSync(STATES_FILE)) { console.log(`already made: ${statesProject()} (delete ${STATES_FILE} to make another)`); process.exit(0); }
const browser = await launch();
const ctx = await signedIn(browser);
const api = async (method, url, data) => {
  const r = await ctx.request.fetch(`${BASE}${url}`, { method, data });
  const json = await r.json().catch(() => ({}));
  if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
};
const made = await api("POST", "/api/projects", { name: "ZZ-TEST Timeline UI states", leaderId: ctx.userId });
const id = made.project.id;
writeFileSync(STATES_FILE, JSON.stringify({ id, name: "ZZ-TEST Timeline UI states", made: new Date().toISOString() }, null, 2) + "\n");

const plan = () => api("GET", `/api/projects/${id}/plan`);
let n = 0;
const edit = async (label, ops) => api("POST", `/api/projects/${id}/plan/edit`, { label, seed: `ui${(n++).toString(36).padStart(4, "0")}`, ops, version: (await plan()).version ?? 0, mode: "plan" });

// Week index as the calendar counts it (weeks from Monday 2020-01-06).
const today = (await plan()).today ?? new Date().toISOString().slice(0, 10);
const W = Math.floor((Date.parse(today) - Date.parse("2020-01-06")) / (7 * 86400000));

await edit("Phases", [
  { fn: "addPlanItem", args: ["$cfg", "$ds", id, "phase", "Discovery", W - 6, W - 1] },
  { fn: "addPlanItem", args: ["$cfg", "$ds", id, "phase", "Build and integrate everything that the first release needs", W, W + 8] },
  { fn: "addPlanItem", args: ["$cfg", "$ds", id, "phase", "Launch", W + 9, W + 12] },
]);
const names = ["A workstream with a very long name that never fits in the names column at any width", "Data model", "Ingestion",
  "Reports", "Access control", "Billing", "Search", "Notifications", "Mobile", "Ops"];
let r = await edit("Workstreams", names.map((nm, i) => ({ fn: "addPlanItem", args: ["$cfg", "$ds", id, "activity", nm, W - 4 + (i % 3), W + 4 + i] })));
const ws = r.project.plan.items.filter((i) => i.level === "activity").map((i) => i.id);
await edit("Deliverables", [
  // Neighbouring weeks on one row (labels may meet), three in one week (one "many" diamond), one at the right end.
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[0], W, "Schema signed off by the data owners"] },
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[0], W + 1, "Pipeline running nightly"] },
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[1], W + 2, "Model A"] },
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[1], W + 2, "Model B"] },
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[1], W + 2, "Model C"] },
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[2], W + 5, "Ingestion handover"] },
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[3], W - 2, "Late report pack"] },
  { fn: "placeDeliverable", args: ["$cfg", "$ds", id, ws[9], W + 13, "Runbook at the far right"] },
]);
await edit("Micro achievements", [
  ...[W - 2, W - 1, W, W + 1].map((w, i) => ({ fn: "addMicroInCell", args: ["$cfg", "$ds", id, ws[0], w, `Step ${i + 1} of the long workstream`, null, {}] })),
  ...[W - 1, W].map((w, i) => ({ fn: "addMicroInCell", args: ["$cfg", "$ds", id, ws[3], w, `Report part ${i + 1}`, null, {}] })),
]);
await browser.close();
console.log(`made ${id} ("ZZ-TEST Timeline UI states"), saved in ${STATES_FILE}`);
