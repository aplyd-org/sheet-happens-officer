"use client";
// "Not in the plan yet": the project's own open tasks that sit under no micro achievement. Nothing is invented for them:
// each waits here, the same task as on List and Board, until someone drags it onto a micro achievement (or picks one).
import { useRef, useState } from "react";
import { category, fill } from "@/lib/timeline/analysis";
import { short, workingDays } from "@/lib/timeline/dates";
import { M, usePersist, useStore } from "./store";
import { RowMenu } from "./fields";
import { slipColor } from "./panels";
import { bandColor } from "./ui";
import type { Micro, Task } from "@/lib/timeline/model";

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 3).toUpperCase();

export function NotInPlan({ projectId }: { projectId: string }) {
  const s = useStore();
  const { ds, cfg, t } = s;
  const p = ds.project.get(projectId);
  const [open, setOpen] = usePersist<boolean>(`notinplan.${projectId}`, true);
  const [picking, setPicking] = useState<string | null>(null);
  const held = useRef<{ id: string; over: HTMLElement | null } | null>(null);
  if (!p || !p.unplanned.length) return null;
  const editable = s.canEdit(p.id);
  // Where a task can go: open micro achievements (done or dropped ones take no new work).
  const targets = p.deliverables.flatMap((d) => d.micros).filter((m) => !["done", "dropped"].includes(category(cfg, "commitment", m.status) ?? ""));
  const wsName = (m: Micro) => p.plan.items.find((i) => i.id === m.activityId)?.name ?? "";
  const place = (k: Task, m: Micro) => s.edit(p.id, fill(t("put_under_msg"), { name: k.title, to: m.title }), (dd) => M.placeTask(cfg, dd, k.id, m.id));

  // Dragging by the grip: the micro achievement row under the pointer is outlined; letting go there puts the task under it.
  const rowAt = (y: number) => [...document.querySelectorAll<HTMLElement>(".pg-mrow[data-open-target]")].find((r) => { const b = r.getBoundingClientRect(); return y >= b.top && y <= b.bottom; }) ?? null;
  const mark = (el: HTMLElement | null) => {
    if (held.current?.over === el) return;
    held.current?.over?.classList.remove("drop-into");
    el?.classList.add("drop-into");
    if (held.current) held.current.over = el;
  };
  return (
    <div className="card notinplan">
      <div className="cardbody">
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
                <div key={k.id} className="wrow nip-row" data-task={k.id}>
                  <div className="taskline">
                    {editable && targets.length > 0 && (
                      <span className="pg-grip" title={t("drag_onto_micro")} aria-label={t("drag_onto_micro")}
                        onPointerDown={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); held.current = { id: k.id, over: null }; document.body.classList.add("tl-dragging"); }}
                        onPointerMove={(e) => { if (held.current) mark(rowAt(e.clientY)); }}
                        onPointerUp={() => {
                          const h = held.current; held.current = null; document.body.classList.remove("tl-dragging");
                          if (!h) return;
                          const id = h.over?.dataset.id; h.over?.classList.remove("drop-into");
                          const m = id ? ds.micro.get(id) : undefined;
                          if (m) place(k, m);
                        }}
                        onPointerCancel={() => { mark(null); held.current = null; document.body.classList.remove("tl-dragging"); }}>⋮⋮</span>
                    )}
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
                          <optgroup key={ws} label={wsName(targets.find((m) => m.activityId === ws)!)}>
                            {targets.filter((m) => m.activityId === ws).map((m) => <option key={m.id} value={m.id}>{m.title} · {short(ds.weeks[m.commitments.length ? m.commitments[m.commitments.length - 1].week : m.targetWeek].start)}</option>)}
                          </optgroup>
                        ))}
                      </select>
                      <button className="linkbtn small" onClick={() => setPicking(null)}>{t("go_back")}</button>
                    </div>
                  )}
                </div>
              );
            })}
            {editable && !targets.length && <div className="small faint" style={{ marginTop: 4 }}>{t("not_in_plan_no_targets")}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
