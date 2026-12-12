// Shared by snapshot.mjs and layout-check.mjs: sign in to the TEST COPY, open a project's Timeline, put it in a state.
// Never point this at the owner's app (:3000): BASE defaults to the test copy on :3200 and :3000 is refused.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { chromium } from "playwright-core";
import { ROOT } from "./classes.mjs";

export const BASE = process.env.TL_BASE ?? "http://localhost:3200";
if (/:3000\b/.test(BASE)) throw new Error("tests/timeline-ui never runs against :3000 (the owner's own app). Use the test copy on :3200.");
export const EMAIL = process.env.TL_EMAIL ?? "root.test@aplyd.com";
/** The read-only visual-check project in the test copy. */
export const PROJECT = process.env.TL_PROJECT ?? "cmxe31u7y0h4bypnizts46w7j";
/** Our own project with more states (made by setup-states-project.mjs); its id is kept in states-project.json. */
export const STATES_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), "states-project.json");
export const statesProject = () => process.env.TL_STATES_PROJECT ?? (existsSync(STATES_FILE) ? JSON.parse(readFileSync(STATES_FILE, "utf8")).id : null);
/** Browser clock for every run (the plan's "today" comes from the server). */
export const CLOCK = process.env.TL_CLOCK ?? "2026-12-12T10:00:00+05:30";

/** The sign-in password, read into memory only: TL_PASSWORD, else LOCAL_TEST_ADMIN_PASSWORD from the env or a .env file. */
function password() {
  if (process.env.TL_PASSWORD) return process.env.TL_PASSWORD;
  if (process.env.LOCAL_TEST_ADMIN_PASSWORD) return process.env.LOCAL_TEST_ADMIN_PASSWORD;
  for (const f of [path.join(homedir(), "Products/sho-testbed/.env"), path.join(ROOT, ".env")]) {
    if (!existsSync(f)) continue;
    const v = parseEnv(readFileSync(f, "utf8")).LOCAL_TEST_ADMIN_PASSWORD;
    if (v) return v;
  }
  throw new Error("No password: set TL_PASSWORD (or LOCAL_TEST_ADMIN_PASSWORD) for the test copy's root.test account.");
}

/** A signed-in browser context (cookie from POST /api/auth/signin). Stops on the first refusal: 5 failures lock the account. */
export async function signedIn(browser) {
  const ctx = await browser.newContext();
  const r = await ctx.request.post(`${BASE}/api/auth/signin`, { data: { email: EMAIL, password: password() } });
  if (!r.ok()) throw new Error(`Sign-in refused (${r.status()}): check the password for ${EMAIL} on ${BASE}. Not retrying (5 failures lock the account).`);
  ctx.userId = (await r.json()).user?.id;
  return ctx;
}

export async function launch() {
  return chromium.launch();
}

/** A fresh page in its own context (so remembered open rows, scale and the key never leak between states). */
export async function openTimeline(browser, cookies, { project = PROJECT, width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "light", locale: "en-GB", timezoneId: "Asia/Kolkata" });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  // Date only (timers keep running for real, so React and Playwright's own waiting are unaffected).
  await page.clock.setFixedTime(new Date(CLOCK));
  await page.goto(`${BASE}/projects/${project}?view=timeline`, { waitUntil: "networkidle" });
  await page.waitForSelector(".tlx .plangrid .pg-row", { timeout: 30000 });
  // Steady drawing: no caret blink, fonts loaded, the chart measured (ResizeObserver) and drawn again.
  await page.addStyleTag({ content: "*, *::before, *::after { caret-color: transparent !important; }" });
  await page.evaluate(async () => { await document.fonts.ready; });
  await settle(page);
  return { ctx, page };
}

/** Let React, timers (the 80 ms Days scroll, click timers) and the layout settle. */
export async function settle(page, ms = 250) {
  await page.waitForTimeout(ms);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/** Days / Weeks / Months. */
export async function setScale(page, scale) {
  await page.selectOption(".tlx select.pg-scale", scale);
  await settle(page, 400);
}

/** Open every workstream row, then every micro achievement row (and "Earlier weeks"). */
export async function openAll(page) {
  for (const sel of [".pg-row[data-ws] .pg-arrow[aria-expanded=false]", ".pg-fold .pg-arrow[aria-expanded=false]", ".pg-mrow .pg-arrow[aria-expanded=false]"]) {
    for (let guard = 0; guard < 200; guard++) {
      const b = page.locator(`.tlx ${sel}`).first();
      if (!(await b.count())) break;
      await b.click();
      await settle(page, 50);
    }
  }
  await page.mouse.move(1, 1);
  await settle(page);
}

/** Real keyboard-style focus on an element (so :focus-visible and :focus-within apply). */
export async function keyFocus(page, selector) {
  await page.keyboard.press("Shift");
  await page.locator(selector).first().evaluate((el) => el.focus());
  await settle(page);
}

/**
 * The states compared before and after a style change. Each: name, viewport width, scale, open rows, then one action.
 * Actions only look: they open menus, panels and boxes and never save (a date box is left with Escape).
 */
export function states() {
  const out = [];
  for (const width of [1440, 1024, 390]) {
    for (const scale of ["weeks", "days", "months"]) {
      if (width === 1440 || scale === "weeks") out.push({ name: `${width}-${scale}-closed`, width, scale, open: false });
      out.push({ name: `${width}-${scale}-open`, width, scale, open: true });
    }
  }
  const at = (name, act, extra = {}) => out.push({ name, width: 1440, scale: "weeks", open: true, act, ...extra });
  at("hover-workstream", (p) => p.hover(".tlx .pg-row[data-ws] .pg-label"));
  at("hover-micro", (p) => p.hover(".tlx .pg-mrow .pg-label"));
  at("hover-task", (p) => p.hover(".tlx .pg-trow[data-id] .pg-label"));
  at("hover-deliverable-label", (p) => p.hover(".tlx .pg-dlabel"));
  at("hover-diamond", (p) => p.hover(".tlx .pg-marker"));
  at("hover-phase", (p) => p.hover(".tlx .pg-phase"));
  at("hover-bar", (p) => p.hover(".tlx .pg-bar"));
  at("focus-workstream-menu", (p) => keyFocus(p, ".tlx .pg-row[data-ws] .menubtn"));
  at("focus-task-menu", (p) => keyFocus(p, ".tlx .pg-trow .menubtn"));
  at("row-menu-open", (p) => p.click(".tlx .pg-row[data-ws] .menubtn"));
  at("micro-menu-open", (p) => p.click(".tlx .pg-mrow .menubtn"));
  at("panel-deliverable", (p) => p.click(".tlx .pg-dlabel .pg-dname"));
  at("panel-micro", (p) => p.click(".tlx .pg-mrow .pg-mname"));
  at("panel-deliverables-list", (p) => p.click(".tlx .pg-toolbar .delivline"));
  at("dateedit", (p) => p.click(".tlx .pg-dlabel .dateedit"));
  at("key-open", (p) => p.click(".tlx .keyfold .keybtn"));
  at("editplan", (p) => p.click(".tlx .pg-mode .seg:not(.on)"));
  at("editplan-closed", (p) => p.click(".tlx .pg-mode .seg:not(.on)"), { open: false });
  at("days-scrolled", (p) => p.evaluate(() => { const s = document.querySelector(".tlx .pg-scroll"); s.scrollLeft = Math.min(400, s.scrollWidth); }), { scale: "days" });
  out.push({ name: "390-row-menu-open", width: 390, scale: "weeks", open: true, act: (p) => p.click(".tlx .pg-row[data-ws] .menubtn") });
  out.push({ name: "390-panel-micro", width: 390, scale: "weeks", open: true, act: (p) => p.click(".tlx .pg-mrow .pg-mname") });
  return out;
}

/** Put a fresh page in one state. Returns false (with why) when the state's element is not on this project. */
export async function enter(page, st) {
  if (st.scale !== "weeks") await setScale(page, st.scale);
  if (st.open) await openAll(page);
  if (st.act) {
    try { await st.act(page); } catch (e) { return String(e.message ?? e).split("\n")[0]; }
    await settle(page, 400);
  }
  return true;
}
