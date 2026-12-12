// Timeline layout, checked in a real browser on the TEST COPY (never :3000): what a person sees must hold for every
// plan, not only the one last looked at. A throwaway ZZ-TEST project is built through the plan API, opened in Chromium,
// and measured:
// - every micro achievement row of a workstream is the same height (answers float; a long name stays on one line);
// - every deliverable diamond and label sits inside its own row, however many workstreams there are;
// - an answered week's box shows only on pointing, and showing it never changes the row's height;
// - a coming week's figure ("0/1") sits on a white chip;
// - deliverables due on different days get their own diamonds; the same day shares one.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { BASE, PW, account, cleanupZz, istDate, zzProject, type Account } from "./helpers";
import { weekIndexOf, weekStartOf } from "@/lib/timeline/calendar";
import { addDays } from "@/lib/timeline/dates";

if (/:3000\b/.test(BASE)) throw new Error("tests/timeline-layout.test.ts never runs against :3000 (the owner's own app). Use the test copy on :3200.");

let browser: Browser;
let page: Page;
let leader: Account;
let projectId = "";
let wsId = "";
const thisWeek = weekIndexOf(istDate(0));
const nextMon = weekStartOf(thisWeek + 1);
let seedN = 0;
const edit = async (label: string, ops: { fn: string; args: unknown[] }[]) => {
  const version = (await leader.c.get(`/api/projects/${projectId}/plan`)).json?.version ?? 0;
  const r = await leader.c.post(`/api/projects/${projectId}/plan/edit`, { label, seed: `l${(seedN++).toString(36).padStart(5, "0")}`, ops, version, mode: "track" });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json as { project: { plan: { items: { id: string; name: string }[] }; deliverables: { id: string; title: string; activityId: string; micros: { id: string; title: string }[] }[] } };
};

beforeAll(async () => {
  leader = await account("layout");
  projectId = await zzProject(leader, "layout");
  // One workstream with: a week done, a week still to answer, a draft next week with a long name, and deliverables on
  // two different days of next week plus one delivered.
  let p = await edit("ws", [{ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", "Layout ws", thisWeek - 2, thisWeek + 6] }]);
  wsId = p.project.plan.items.find((i) => i.name === "Layout ws")!.id;
  p = await edit("micros", [
    { fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, wsId, thisWeek, "Done this week", null, {}] },
    { fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, wsId, thisWeek, "Still to answer", null, {}] },
    { fn: "addMicroInCell", args: ["$cfg", "$ds", projectId, wsId, thisWeek + 1, "A micro achievement with a name long enough to wrap onto a second line in a narrow column", null, {}] },
  ]);
  const done = p.project.deliverables.flatMap((d) => d.micros).find((m) => m.title === "Done this week")!;
  await edit("done", [{ fn: "setOutcome", args: ["$cfg", "$ds", done.id, thisWeek, "achieved"] }]);
  p = await edit("dels", [
    { fn: "placeDeliverable", args: ["$cfg", "$ds", projectId, wsId, nextMon, "Monday one"] },
    { fn: "placeDeliverable", args: ["$cfg", "$ds", projectId, wsId, addDays(nextMon, 2), "Wednesday one"] },
    { fn: "placeDeliverable", args: ["$cfg", "$ds", projectId, wsId, addDays(nextMon, 2), "Wednesday two"] },
    { fn: "placeDeliverable", args: ["$cfg", "$ds", projectId, wsId, weekStartOf(thisWeek - 1), "Delivered one"] },
  ]);
  const delivered = p.project.deliverables.find((d) => d.title === "Delivered one")!;
  await edit("delivered", [{ fn: "markDelivered", args: ["$cfg", "$ds", delivered.id, true] }]);
  // Nine more workstreams, each with a deliverable: a full chart.
  const more = await edit("more", Array.from({ length: 9 }, (_, i) => ({ fn: "addPlanItem", args: ["$cfg", "$ds", projectId, "activity", `Extra ${i + 1}`, thisWeek - 1, thisWeek + 3] })));
  const extras = more.project.plan.items.filter((i) => i.name.startsWith("Extra "));
  await edit("extra dels", extras.map((it) => ({ fn: "placeDeliverable", args: ["$cfg", "$ds", projectId, it.id, addDays(nextMon, 4), `${it.name} handed over`] })));

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 1024, height: 900 } });
  const sign = await ctx.request.post("/api/auth/signin", { data: { email: leader.email, password: PW } });
  expect(sign.ok(), await sign.text()).toBe(true);
  page = await ctx.newPage();
  await page.goto(`/projects/${projectId}?view=timeline`, { waitUntil: "load", timeout: 60_000 });
  await page.waitForSelector(`[data-ws="${wsId}"] .pg-cell`, { timeout: 60_000 });
  // Open the workstream so its micro achievement rows show.
  await page.click(`[data-ws="${wsId}"] .pg-label .pg-arrow`);
  await page.waitForSelector(`.pg-mrow[data-group="${wsId}"]`);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await cleanupZz([projectId], [leader]);
});

const rowHeights = () => page.$$eval(`.pg-mrow[data-group="${wsId}"]`, (rows) => rows.map((r) => Math.round(r.getBoundingClientRect().height)));

describe("Timeline layout", () => {
  it("every micro achievement row of a workstream is the same height", async () => {
    const h = await rowHeights();
    expect(h.length).toBe(3);
    expect(new Set(h).size, `row heights ${h.join(", ")}`).toBe(1);
  });

  it("an answered week shows its box only on pointing, and showing it never changes the row's height", async () => {
    const box = (title: string) => page.$eval(`.pg-mrow[data-group="${wsId}"]:has(.pg-mname[title="${title}"]) .pg-outcome`, (b) => getComputedStyle(b).visibility);
    expect(await box("Done this week")).toBe("hidden");
    expect(await box("Still to answer")).toBe("visible");
    const before = await rowHeights();
    await page.hover(`.pg-mrow[data-group="${wsId}"]:has(.pg-mname[title="Done this week"]) .pg-label`);
    expect(await box("Done this week")).toBe("visible");
    expect(await rowHeights()).toEqual(before);
    await page.mouse.move(0, 0);
  });

  it("every deliverable diamond and label sits inside its own row", async () => {
    const out = await page.$$eval(".pg-row[data-ws]", (rows) => rows.flatMap((r) => {
      const rb = r.getBoundingClientRect();
      return [...r.querySelectorAll<HTMLElement>(".pg-dlabel, .pg-marker")].map((el) => {
        const b = el.getBoundingClientRect();
        return { row: r.querySelector(".pg-label")?.textContent?.slice(0, 20), what: el.className, over: Math.max(b.bottom - rb.bottom, rb.top - b.top) };
      });
    }));
    expect(out.length).toBeGreaterThan(10);
    expect(out.filter((o) => o.over > 0.5)).toEqual([]);
  });

  it("a coming week's figure sits on a white chip", async () => {
    const chips = await page.$$eval(`[data-ws="${wsId}"] .pg-cell.coming .pg-cellv`, (els) => els.map((e) => ({ text: e.textContent, bg: getComputedStyle(e).backgroundColor })));
    expect(chips.length).toBeGreaterThan(0);
    for (const c of chips) expect(c.bg, `${c.text}`).toBe("rgb(255, 255, 255)");
  });

  it("deliverables on different days get their own diamonds; the same day shares one", async () => {
    const tips = await page.$$eval(`[data-ws="${wsId}"] .pg-marker`, (els) => els.map((e) => e.getAttribute("title") ?? ""));
    const monday = tips.filter((t) => t.includes("Monday one"));
    const wednesday = tips.filter((t) => t.includes("Wednesday one"));
    expect(monday.length).toBe(1);
    expect(wednesday.length).toBe(1);
    expect(monday[0]).not.toContain("Wednesday");
    expect(wednesday[0]).toContain("Wednesday two");
  });
});
