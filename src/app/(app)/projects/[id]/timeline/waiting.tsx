"use client";
// "Not in the plan yet": the project's own open tasks that sit under no micro achievement. Nothing is invented for them:
// each waits here, the same task as on List and Board, until someone pulls it onto the plan above.
// A whole row can be dragged. Dropped on a micro achievement, the task goes under it. Dropped on a workstream's row in a
// week, it goes under that week's micro achievement there, or (none there yet) under a new one named after the task in
// that week, owned by the task's owner. A label beside the pointer says where it will land; the page scrolls near its edges.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { category, fill, weekOf } from "@/lib/timeline/analysis";
import { short, workingDays } from "@/lib/timeline/dates";
import { reindex } from "@/lib/timeline/calendar";
import type { Micro, Task } from "@/lib/timeline/model";
import { M, portalRoot, usePersist, useStore } from "./store";
import { RowMenu } from "./fields";
import { addBefore, addedLabel, slipColor } from "./panels";
import { bandColor } from "./ui";

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 3).toUpperCase();

/** Where a task would land if dropped at a point on the page. */
type Landing =
  | { kind: "micro"; m: Micro; row: HTMLElement }
  | { kind: "new"; ws: string; week: number; row: HTMLElement }
  | { kind: "refused"; why: string; row: HTMLElement | null }
  | null;

type Held = { id: string; x0: number; y0: number; dragging: boolean; x: number; y: number; landing: Landing };

export function NotInPlan({ projectId }: { projectId: string }) {
  const s = useStore();
  const { ds, cfg, t } = s;
  const p = ds.project.get(projectId);
  const [open, setOpen] = usePersist<boolean>(`notinplan.${projectId}`, true);
  const [picking, setPicking] = useState<string | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const heldRef = useRef<Held | null>(null);
  const lit = useRef<HTMLElement | null>(null);
  const swallowClick = useRef(false);
  // Worked out again while the page scrolls under a still pointer (set after each render).
  const recompute = useRef<(() => void) | null>(null);

  // While a task is held near the top or bottom of the window, the page scrolls toward the plan (or the list).
  useEffect(() => {
    if (!held?.dragging) return;
    let raf = 0;
    const step = () => {
      const h = heldRef.current;
      if (h?.dragging) {
        const edge = 70;
        const dy = h.y < edge ? -Math.ceil((edge - h.y) / 5) : h.y > innerHeight - edge ? Math.ceil((h.y - (innerHeight - edge)) / 5) : 0;
        if (dy) { window.scrollBy(0, dy); recompute.current?.(); }
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [held?.dragging]);

  if (!p || !p.unplanned.length) return null;
  const editable = s.canEdit(p.id);
  const micros = p.deliverables.flatMap((d) => d.micros);
  const isOpen = (m: Micro) => !["done", "dropped"].includes(category(cfg, "commitment", m.status) ?? "");
  // Where a task can go by ⋯: open micro achievements (done or dropped ones take no new work).
  const targets = micros.filter(isOpen);
  const workstreams = p.plan.items.filter((i) => cfg.levels.find((l) => l.key === i.level)?.shape === "bar");
  const wsName = (id?: string) => p.plan.items.find((i) => i.id === id)?.name ?? "";
  const canDrag = editable && workstreams.length > 0;

  /** What is under the pointer: a micro achievement's row or box, or a workstream's row in a week. */
  const landingAt = (k: Task, x: number, y: number): Landing => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el || !el.closest(".plangrid")) return null;
    const mrow = (el.closest(".pg-mblock")?.querySelector(":scope > .pg-mrow") ?? el.closest(".pg-mrow")) as HTMLElement | null;
    if (mrow?.dataset.id) {
      const m = ds.micro.get(mrow.dataset.id);
      if (m) return isOpen(m) ? { kind: "micro", m, row: mrow } : { kind: "refused", why: t("refuse_locked"), row: mrow };
    }
    const wblock = el.closest(".pg-wblock");
    const wsRow = (wblock?.querySelector(":scope > [data-ws]") ?? el.closest("[data-ws]")) as HTMLElement | null;
    const ws = wsRow?.dataset.ws;
    if (!wsRow || !ws) return null;
    // The week under the pointer; over the names, this week (or the bar's first week when it has not started).
    const grid = el.closest(".plangrid") as HTMLElement;
    const first = Number(grid.dataset.first), colW = Number(grid.dataset.colw);
    const row = (el.closest(".pg-row") ?? wsRow) as HTMLElement;
    const track = row.querySelector(":scope > .pg-track")?.getBoundingClientRect();
    const it = p.plan.items.find((i) => i.id === ws);
    const fallback = it && it.start !== null && it.start > ds.current ? it.start : ds.current;
    const week = track && x >= track.left ? Math.min(ds.weeks.length - 1, first + Math.floor((x - track.left) / colW)) : fallback;
    if (week < ds.current) return { kind: "refused", why: fill(t("stop_past_week"), { name: k.title }), row: wsRow };
    const there = micros.filter((m) => m.activityId === ws && weekOf(m) === week && isOpen(m));
    return there.length ? { kind: "micro", m: there[0], row: wsRow } : { kind: "new", ws, week, row: wsRow };
  };
  const landingText = (l: Landing) => (!l ? t("drop_nowhere")
    : l.kind === "micro" ? fill(t("drop_under"), { to: l.m.title })
    : l.kind === "new" ? fill(t("drop_new_micro"), { week: short(ds.weeks[l.week].start), ws: wsName(l.ws) })
    : l.why);

  const light = (el: HTMLElement | null) => {
    if (lit.current === el) return;
    lit.current?.classList.remove("drop-into");
    el?.classList.add("drop-into");
    lit.current = el;
  };
  const place = (k: Task, m: Micro) => s.edit(p.id, fill(t("put_under_msg"), { name: k.title, to: m.title }), (dd) => M.placeTask(cfg, dd, k.id, m.id));
  const placeNew = (k: Task, ws: string, week: number) => {
    const before = new Set(micros.map((m) => m.id));
    const was = addBefore(s, p.id, ws);
    s.edit(p.id, () => addedLabel(s, was, [k.title], fill(t("drop_new_msg"), { name: k.title, week: short(ds.weeks[week].start) })), (dd) => {
      M.addMicroInCell(cfg, dd, p.id, ws, week, k.title, s.person(k.ownerId), {});
      reindex(dd);
      const made = dd.projects[0].deliverables.flatMap((d) => d.micros).find((m) => !before.has(m.id) && m.activityId === ws);
      if (made) M.placeTask(cfg, dd, k.id, made.id);
    });
  };
  const drop = (k: Task, l: Landing) => {
    if (!l) return;
    if (l.kind === "micro") place(k, l.m);
    else if (l.kind === "new") placeNew(k, l.ws, l.week);
    else s.notice(l.why);
  };

  // Holding a row: it becomes a drag once the pointer has moved a little (a click on its name still opens the task).
  const begin = (k: Task) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDrag || e.button !== 0) return;
    // On a touch screen a swipe on a row scrolls the page; the grip is what drags.
    if (e.pointerType === "touch" && !(e.target as HTMLElement).closest(".pg-grip")) return;
    const tag = (e.target as HTMLElement).closest("input, select, textarea, .rowmenu, .pg-menu");
    if (tag) return;
    const h: Held = { id: k.id, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, dragging: false, landing: null };
    heldRef.current = h;
    setHeld(h);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveTo = (k: Task) => (e: React.PointerEvent<HTMLDivElement>) => {
    const h = heldRef.current;
    if (!h || h.id !== k.id) return;
    const dragging = h.dragging || Math.hypot(e.clientX - h.x0, e.clientY - h.y0) > 5;
    if (!dragging) return;
    if (!h.dragging) document.body.classList.add("tl-dragging");
    const landing = landingAt(k, e.clientX, e.clientY);
    light(landing?.row ?? null);
    const next = { ...h, dragging: true, x: e.clientX, y: e.clientY, landing };
    heldRef.current = next;
    setHeld(next);
  };
  const end = (k: Task, cancel = false) => () => {
    const h = heldRef.current;
    heldRef.current = null;
    setHeld(null);
    light(null);
    document.body.classList.remove("tl-dragging");
    if (!h || h.id !== k.id || !h.dragging) return;
    swallowClick.current = true;
    setTimeout(() => { swallowClick.current = false; }, 0);
    if (!cancel) drop(k, h.landing);
  };

  // eslint-disable-next-line react-hooks/refs -- refreshed every render so the scroll loop sees this render's plan
  recompute.current = () => {
    const h = heldRef.current;
    const k = h && p.unplanned.find((x) => x.id === h.id);
    if (!h || !k || !h.dragging) return;
    const landing = landingAt(k, h.x, h.y);
    light(landing?.row ?? null);
    heldRef.current = { ...h, landing };
    setHeld(heldRef.current);
  };
  const heldTask = held?.dragging ? p.unplanned.find((x) => x.id === held.id) : undefined;
  return (
    <section className="notinplan" aria-label={t("not_in_plan_title")}>
      <div className="row" style={{ gap: 6 }}>
        <button className={`pg-arrow ${open ? "open" : ""}`} aria-expanded={open} aria-label={t("not_in_plan_title")} onClick={() => setOpen(!open)}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <button className="linkbtn title" onClick={() => setOpen(!open)} title={t("not_in_plan_tip")}>{fill(t("not_in_plan_head", p.unplanned.length), { n: p.unplanned.length })}</button>
      </div>
      {open && (
        <div className="weeklist" style={{ marginTop: 6 }}>
          {p.unplanned.map((k) => {
            const late = k.dueDate ? Math.max(0, workingDays(ds.today, k.dueDate)) : 0;
            const meta = s.taskMeta(k.id);
            return (
              <div key={k.id} className={`wrow nip-row ${canDrag ? "draggable" : ""} ${held?.id === k.id && held.dragging ? "held" : ""}`} data-task={k.id}
                title={canDrag ? t("drag_onto_plan") : undefined}
                onPointerDown={begin(k)} onPointerMove={moveTo(k)} onPointerUp={end(k)} onPointerCancel={end(k, true)}
                onClickCapture={(e) => { if (swallowClick.current) { e.preventDefault(); e.stopPropagation(); } }}>
                <div className="taskline">
                  {canDrag && <span className="pg-grip" aria-hidden>⋮⋮</span>}
                  <input type="checkbox" checked={false} aria-label={k.title} disabled={!editable}
                    onChange={() => { if (meta && !meta.canClose) { s.notice(t("task_needs_approver")); return; } void s.taskCall("POST", `/api/tasks/${k.id}/complete`, { expectedUpdatedAt: meta?.updatedAt }); }} />
                  <button className="linkbtn pg-tname" onClick={() => s.openTask(k.id)}>{k.title}</button>
                  {late > 0 && <span className="small nowrap tasklate" style={{ color: slipColor(cfg, late) ?? bandColor("amber", cfg), fontWeight: 600 }} title={fill(t("deliv_due"), { date: short(k.dueDate) })}>{late} {late === 1 ? t("day_late_word") : t("days_late_word")}</span>}
                  {!late && k.dueDate && <span className="small faint nowrap">{short(k.dueDate)}</span>}
                  <span className="small faint nowrap taskowner" title={s.person(k.ownerId)}>{initials(s.person(k.ownerId))}</span>
                  {editable && <RowMenu items={[
                    ...(targets.length ? [{ label: `↳ ${t("put_under")}…`, onClick: () => setPicking(picking === k.id ? null : k.id) }] : []),
                    { label: t("open_task_full"), onClick: () => s.openTask(k.id) },
                  ]} />}
                </div>
                {picking === k.id && (
                  <div className="small row wrap" style={{ gap: 6, margin: "4px 0 2px 22px" }}>
                    <span className="muted">{t("put_under")}</span>
                    <select className="select sm" autoFocus defaultValue="" aria-label={t("put_under")}
                      onChange={(e) => { const m = ds.micro.get(e.target.value); setPicking(null); if (m) place(k, m); }}
                      onKeyDown={(e) => { if (e.key === "Escape") setPicking(null); }}>
                      <option value="" disabled>—</option>
                      {[...new Set(targets.map((m) => m.activityId))].map((ws) => (
                        <optgroup key={ws} label={wsName(ws)}>
                          {targets.filter((m) => m.activityId === ws).map((m) => <option key={m.id} value={m.id}>{m.title} · {short(ds.weeks[weekOf(m)].start)}</option>)}
                        </optgroup>
                      ))}
                    </select>
                    <button className="linkbtn small" onClick={() => setPicking(null)}>{t("go_back")}</button>
                  </div>
                )}
              </div>
            );
          })}
          {editable && !workstreams.length && <div className="small faint" style={{ marginTop: 4 }}>{t("not_in_plan_no_targets")}</div>}
        </div>
      )}
      {/* The task being pulled, beside the pointer, saying where it will land. */}
      {heldTask && held && createPortal(
        <div className="pg-landtip nip-ghost" style={{ left: held.x + 14, top: held.y + 12 }}>
          <b>{heldTask.title}</b> → {landingText(held.landing)}
        </div>, portalRoot())}
    </section>
  );
}
