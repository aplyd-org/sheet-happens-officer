"use client";
// Timeline tab: the project plan, as in the micro achievement tracker.
//   Phases (bands across the top) > Workstreams (rows with a bar) > Deliverables (diamonds on a date)
//   > Micro achievements (one week each, under an open workstream) > Tasks (the project's own tasks, under an open micro achievement).
// Show less, open for more: a row shows its name, a mark and at most one short fact; pointing explains; opening shows the rest.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, initials, useGet, type Res } from "@/components/api";
import { LoadFailed, Modal, Skeleton } from "@/components/ui";
import { addDaysTo, dayLabel, monthShort, weekLabel, yearOf } from "@/lib/plan-weeks";
import {
  PHASE_COLOURS, PHASE_EDGES, chartWeeks, deliverableState, hoursText, microState, parseTaskLine, weekCounts, weeksLate,
  workstreamFact, workstreamSpan, xOfDay, type Deliverable, type Micro, type Phase, type Plan, type PlanTask, type Workstream,
} from "./timeline-model";
import "./timeline.css";

type Dialog =
  | { kind: "phase"; phase: Phase }
  | { kind: "workstream"; ws: Workstream }
  | { kind: "deliverable"; ws: Workstream; d: Deliverable | null }
  | { kind: "micro"; m: Micro }
  | { kind: "hours"; t: PlanTask }
  | { kind: "remove"; what: string; name: string; note: string; path: string };

/** The width of an element, kept current. A callback ref, so it starts measuring whenever the element appears. */
const useWidth = () => {
  const [w, setW] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    ro.current = new ResizeObserver(() => setW(el.clientWidth));
    ro.current.observe(el);
    setW(el.clientWidth);
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return [ref, w] as const;
};

function useRemembered(key: string) {
  const [v, setV] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[]); } catch { return new Set(); }
  });
  const set = useCallback((n: Set<string>) => {
    setV(n);
    try { sessionStorage.setItem(key, JSON.stringify([...n])); } catch { /* private mode: not remembered */ }
  }, [key]);
  return [v, set] as const;
}

type Run = (method: string, path: string, body?: unknown, opts?: { onRefused?: (r: Res) => Promise<boolean> }) => Promise<Res | null>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Timeline({ projectId, tick, onOpenTask }: { projectId: string; tick: number; onOpenTask: (id: string) => void }) {
  const g = useGet<Plan>(`/api/projects/${projectId}/plan`, { keepPrevious: true });
  const { reload } = g;
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } reload(); }, [tick, reload]);
  // Undo (from the message at the bottom of the screen) and quick-add elsewhere change tasks too.
  useEffect(() => {
    window.addEventListener("sho:undone", reload);
    window.addEventListener("sho:task-added", reload);
    return () => { window.removeEventListener("sho:undone", reload); window.removeEventListener("sho:task-added", reload); };
  }, [reload]);
  const [wrap, wrapW] = useWidth();
  // Which rows are open stays for this project while the browser tab is open (a per-person convenience).
  const [openWs, setOpenWs] = useRemembered(`sho.tl.ws.${projectId}`);
  const [openMa, setOpenMa] = useRemembered(`sho.tl.ma.${projectId}`);
  const [earlier, setEarlier] = useState<Set<string>>(new Set());
  const [unplannedOpen, setUnplannedOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id); else n.add(id);
    setter(n);
  };

  /** Send one change, then redraw from the server. Returns null (and shows why) when it was refused. */
  const run: Run = useCallback(async (method, path, body, opts) => {
    setBusy(true);
    setErr(null);
    const r = await api(method, path, body);
    setBusy(false);
    if (!r.ok) {
      if (!(opts?.onRefused && (await opts.onRefused(r)))) setErr(r.error ?? "Something went wrong. Try again.");
      reload(); // what is on screen may be out of date: show what the server has now
      return null;
    }
    reload();
    window.dispatchEvent(new Event("sho:plan-changed"));
    return r;
  }, [reload]);

  const plan = g.data;
  const weeks = useMemo(() => (plan ? chartWeeks(plan) : []), [plan]);
  if (!plan) {
    if (g.failed) return <LoadFailed onRetry={reload} />;
    if (g.error) return <div className="err" role="alert">{g.error}</div>;
    return <Skeleton />;
  }

  const edit = plan.canEdit;
  const n = weeks.length;
  const narrow = wrapW > 0 && wrapW < 700;
  const anyOpen = openWs.size > 0;
  const labelW = narrow ? Math.min(210, Math.round(wrapW * 0.58)) : anyOpen ? (wrapW >= 1300 ? 360 : 320) : 280;
  const colW = Math.max(narrow ? 40 : 46, Math.floor(((wrapW || 1000) - labelW - 2) / n));
  const first0 = weeks[0];
  const x = (day: string) => xOfDay(first0, day, colW);
  const thisYear = yearOf(plan.today);
  const nowIdx = weeks.indexOf(plan.thisWeek);
  const all = plan.workstreams.flatMap((w) => w.deliverables);
  const delivered = all.filter((d) => d.deliveredAt).length;
  const next = all.filter((d) => !d.deliveredAt).sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  const empty = !plan.phases.length && !plan.workstreams.length;
  // Finished tasks that were never planned are history, not work to place: only open ones are listed.
  const unplanned = plan.unplanned.filter((t) => !t.done);

  // ------------------------------------------------------------ months and weeks across the top
  const months: { label: string; span: number }[] = [];
  for (const w of weeks) {
    const label = `${monthShort(w)}${yearOf(w) !== thisYear ? ` ${yearOf(w)}` : ""}`;
    const last = months[months.length - 1];
    if (last && last.label === label) last.span++;
    else months.push({ label, span: 1 });
  }
  const header = (
    <div className="tl-row tl-head">
      <div className="tl-label" />
      <div className="tl-track">
        <div className="tl-months">{months.map((m, i) => <div key={i} style={{ width: m.span * colW }} title={m.label}>{m.span * colW > 34 ? m.label : ""}</div>)}</div>
        <div className="tl-weeks">{weeks.map((w) => (
          <div key={w} style={{ width: colW }} className={w === plan.thisWeek ? "now" : ""} title={`Week of ${weekLabel(w)}${w === plan.thisWeek ? " · this week" : ""}`}>{Number(w.slice(8))}</div>
        ))}</div>
      </div>
    </div>
  );

  // ------------------------------------------------------------ phases
  const phaseRow = (
    <div className="tl-row tl-phases">
      <div className="tl-label">
        <div className="tl-kicker">Phases</div>
        {edit && <AddLine placeholder="Add a phase: type, Enter" busy={busy} label="New phase name" onAdd={async (name) => {
          const lastEnd = plan.phases.map((p) => p.endDate).sort().at(-1);
          const start = lastEnd ? addDaysTo(lastEnd, 1) : plan.thisWeek;
          return !!(await run("POST", `/api/projects/${projectId}/plan/phases`, { name, startDate: start, endDate: addDaysTo(start, 27) }));
        }} />}
      </div>
      <div className="tl-track">
        {plan.phases.map((p, i) => {
          const left = x(p.startDate);
          const width = Math.max(8, x(addDaysTo(p.endDate, 1)) - left);
          const tip = `${p.name} · ${dayLabel(p.startDate, thisYear)} – ${dayLabel(p.endDate, thisYear)}`;
          const style = { left, width, background: PHASE_COLOURS[i % PHASE_COLOURS.length], borderColor: PHASE_EDGES[i % PHASE_EDGES.length] };
          return edit
            ? <button key={p.id} className="tl-phase" style={style} title={tip} aria-label={`Phase ${tip}. Change it`} onClick={() => setDialog({ kind: "phase", phase: p })}><span>{p.name}</span></button>
            : <div key={p.id} className="tl-phase" style={style} title={tip}><span>{p.name}</span></div>;
        })}
      </div>
    </div>
  );

  // ------------------------------------------------------------ rows
  const rows: React.ReactNode[] = [];
  for (const w of plan.workstreams) {
    const open = openWs.has(w.id);
    const span = workstreamSpan(w);
    const fact = workstreamFact(w, plan.thisWeek);
    const counts = weekCounts(w);
    const lateAny = w.microAchievements.some((m) => microState(m, plan.thisWeek) === "late");
    const allDone = w.microAchievements.length > 0 && w.microAchievements.every((m) => m.done);
    rows.push(
      <div className={`tl-row tl-ws${open ? " open" : ""}`} key={w.id}>
        <div className="tl-label">
          <button className="tl-chev" aria-expanded={open} aria-label={`${open ? "Close" : "Open"}: ${w.name}`} onClick={() => toggle(openWs, setOpenWs, w.id)}>{open ? "▾" : "▸"}</button>
          <div className="tl-name">
            <button className="tl-title" title={w.name} onClick={() => toggle(openWs, setOpenWs, w.id)}>{w.name}</button>
            {fact && <div className={`tl-fact${fact.tone === "warn" ? " warn" : ""}`} title={fact.tone === "warn"
              ? "Micro achievements whose week has passed and that are not marked done"
              : "Micro achievements marked done, out of all planned in this workstream"}>{fact.text}</div>}
          </div>
          {edit && (
            <RowActions label={`Workstream menu for ${w.name}`} title={w.name} kind="Workstream">
              {(close) => <>
                <button role="menuitem" onClick={() => { close(); setDialog({ kind: "workstream", ws: w }); }}>Rename or change dates</button>
                <button role="menuitem" onClick={() => { close(); setDialog({ kind: "deliverable", ws: w, d: null }); }}>Add a deliverable</button>
                <button role="menuitem" disabled={w.position === 0} onClick={() => { close(); run("PATCH", `/api/plan/workstreams/${w.id}`, { position: w.position - 1 }); }}>Move up</button>
                <button role="menuitem" disabled={w.position >= plan.workstreams.length - 1} onClick={() => { close(); run("PATCH", `/api/plan/workstreams/${w.id}`, { position: w.position + 1 }); }}>Move down</button>
                <button role="menuitem" className="danger" onClick={() => { close(); setDialog({ kind: "remove", what: "workstream", name: w.name, path: `/api/plan/workstreams/${w.id}`, note: "Its micro achievements and deliverables are removed too. Its tasks stay in the project." }); }}>Remove</button>
              </>}
            </RowActions>
          )}
        </div>
        <div className="tl-track">
          {span && (
            <div className={`tl-bar${lateAny ? " late" : allDone ? " done" : ""}`} style={{ left: x(span.start), width: Math.max(10, x(addDaysTo(span.end, 1)) - x(span.start)) }}
              title={`${w.name} · ${dayLabel(span.start, thisYear)} – ${dayLabel(span.end, thisYear)}`} />
          )}
          {[...counts.entries()].map(([wk, c]) => {
            const state = c.done === c.total ? "done" : wk < plan.thisWeek ? "late" : wk === plan.thisWeek ? "now" : "later";
            return (
              <button key={wk} className={`tl-count ${state}`} style={{ left: x(wk) + 3, width: colW - 6 }} onClick={() => { if (!open) toggle(openWs, setOpenWs, w.id); }}
                title={`Week of ${weekLabel(wk)}: ${c.done} of ${plural(c.total, "micro achievement")} done`} aria-label={`Week of ${weekLabel(wk)}: ${c.done} of ${plural(c.total, "micro achievement")} done`}>
                {colW >= 34 ? `${c.done}/${c.total}` : ""}
              </button>
            );
          })}
          <Diamonds list={w.deliverables} x={x} colW={colW} today={plan.today} thisYear={thisYear} edit={edit} onOpen={(d) => setDialog({ kind: "deliverable", ws: w, d })} />
        </div>
      </div>,
    );
    if (!open) continue;

    // Micro achievements, by week. Done ones from earlier weeks fold into one line.
    const old = w.microAchievements.filter((m) => m.done && m.weekStart < plan.thisWeek);
    const shown = earlier.has(w.id) ? w.microAchievements : w.microAchievements.filter((m) => !old.includes(m));
    if (old.length) {
      rows.push(
        <div className="tl-row tl-sub tl-earlier" key={`${w.id}-earlier`}>
          <div className="tl-label">
            <button className="tl-chev" aria-expanded={earlier.has(w.id)} aria-label={`${earlier.has(w.id) ? "Hide" : "Show"} earlier weeks`} onClick={() => toggle(earlier, setEarlier, w.id)}>{earlier.has(w.id) ? "▾" : "▸"}</button>
            <button className="tl-title quiet" onClick={() => toggle(earlier, setEarlier, w.id)}>Earlier weeks · {old.length} done</button>
          </div>
          <div className="tl-track">{!earlier.has(w.id) && old.map((m) => <div key={m.id} className="tl-dot done" style={{ left: x(m.weekStart) + colW / 2 - 3 }} title={`${m.title} · done, week of ${weekLabel(m.weekStart)}`} />)}</div>
        </div>,
      );
    }
    for (const m of shown) {
      const st = microState(m, plan.thisWeek);
      const late = weeksLate(m, plan.thisWeek);
      const mOpen = openMa.has(m.id);
      const doneTasks = m.tasks.filter((t) => t.done).length;
      const fact = late ? `${plural(late, "week")} late` : m.tasks.length ? `${doneTasks} of ${plural(m.tasks.length, "task")} done` : "";
      const canAct = edit && !m.done && m.weekStart <= plan.thisWeek;
      rows.push(
        <div className={`tl-row tl-sub tl-micro${mOpen ? " open" : ""}`} key={m.id}>
          <div className="tl-label">
            <button className="tl-chev" aria-expanded={mOpen} aria-label={`${mOpen ? "Close" : "Open"}: ${m.title}`} onClick={() => toggle(openMa, setOpenMa, m.id)}>{mOpen ? "▾" : "▸"}</button>
            <span className={`tl-state ${st}`} aria-hidden="true" />
            <div className="tl-name">
              <button className="tl-title" title={m.title} onClick={() => toggle(openMa, setOpenMa, m.id)}>{m.title}</button>
              {(fact || m.owner) && (
                <div className={`tl-fact${late ? " warn" : ""}`} title={late
                  ? `First planned for the week of ${weekLabel(m.plannedWeekStart)}; ${m.done ? `done in the week of ${weekLabel(m.weekStart)}` : m.weekStart > plan.thisWeek ? `moved to the week of ${weekLabel(m.weekStart)}` : "still not done"}`
                  : m.tasks.length ? "Tasks under it that are done, out of all its tasks" : undefined}>
                  {m.done ? (late ? `done ${fact}` : "done") : fact}
                  {m.owner && <span className="tl-initials" title={`Owner: ${m.owner.name}`}>{initials(m.owner.name)}</span>}
                </div>
              )}
            </div>
            {edit && (
              <RowActions label={`Micro achievement menu for ${m.title}`} title={m.title} kind="Micro achievement">
                {(close) => <>
                  <button role="menuitem" onClick={() => { close(); setDialog({ kind: "micro", m }); }}>Rename, owner or week</button>
                  {m.done
                    ? <button role="menuitem" onClick={() => { close(); run("PATCH", `/api/plan/micro-achievements/${m.id}`, { done: false }); }}>Mark not done</button>
                    : <button role="menuitem" onClick={() => { close(); run("PATCH", `/api/plan/micro-achievements/${m.id}`, { done: true }); }}>Mark done</button>}
                  {!m.done && <button role="menuitem" onClick={() => { close(); run("PATCH", `/api/plan/micro-achievements/${m.id}`, { postpone: true }); }}>Postpone a week</button>}
                  <button role="menuitem" className="danger" onClick={() => { close(); setDialog({ kind: "remove", what: "micro achievement", name: m.title, path: `/api/plan/micro-achievements/${m.id}`, note: m.tasks.length ? "Its tasks stay in the project, under “Tasks not in the plan”." : "" }); }}>Remove</button>
                </>}
              </RowActions>
            )}
          </div>
          <div className="tl-track">
            {m.plannedWeekStart !== m.weekStart && (
              <div className="tl-box ghost" style={{ left: x(m.plannedWeekStart) + 3, width: colW - 6 }} title={`First planned for the week of ${weekLabel(m.plannedWeekStart)}`} />
            )}
            <div className={`tl-box ${st}`} style={{ left: x(m.weekStart) + 3, width: colW - 6 }}
              title={`${m.title} · week of ${weekLabel(m.weekStart)} · ${st === "done" ? "done" : st === "late" ? "not done, its week has passed" : st === "now" ? "this week" : "planned"}`} />
            {canAct && (
              <span className="tl-acts" style={{ left: x(m.weekStart) + colW + 4 }}>
                <button className="btn ghost sm" disabled={busy} onClick={() => run("PATCH", `/api/plan/micro-achievements/${m.id}`, { done: true })}>Done</button>
                <button className="btn ghost sm" disabled={busy} onClick={() => run("PATCH", `/api/plan/micro-achievements/${m.id}`, { postpone: true })}>Postpone</button>
              </span>
            )}
          </div>
        </div>,
      );
      if (!mOpen) continue;
      for (const t of m.tasks) rows.push(<TaskRow key={t.id} t={t} x={x} colW={colW} edit={edit} busy={busy} run={run} onOpen={onOpenTask} onHours={() => setDialog({ kind: "hours", t })} />);
      if (edit) {
        rows.push(
          <div className="tl-row tl-sub tl-task tl-add" key={`${m.id}-add`}>
            <div className="tl-label">
              <AddLine placeholder="Add a task, e.g. Write test cases 4h" busy={busy} label={`New task under ${m.title}`} onAdd={async (line) => {
                const { title, hours } = parseTaskLine(line);
                return !!(await run("POST", `/api/plan/micro-achievements/${m.id}/tasks`, { title, ...(hours != null ? { plannedHours: hours } : {}) }));
              }} />
            </div>
            <div className="tl-track" />
          </div>,
        );
      }
    }
    if (edit) {
      rows.push(
        <div className="tl-row tl-sub tl-add" key={`${w.id}-addm`}>
          <div className="tl-label">
            <AddMicro weeks={weeks} thisWeek={plan.thisWeek} busy={busy} wsName={w.name}
              onAdd={async (title, weekStart) => !!(await run("POST", `/api/plan/workstreams/${w.id}/micro-achievements`, { title, weekStart }))} />
          </div>
          <div className="tl-track" />
        </div>,
      );
    }
  }

  const deliverableLine = all.length > 0 && (
    <div className="tl-summary" title="A deliverable is something handed over on a date. It is delivered once someone marks it so.">
      <span className="tl-diamond-key" aria-hidden="true" /> Deliverables: {delivered} of {all.length} delivered
      {next && <> · next: {next.name}, {dayLabel(next.dueDate, thisYear)}</>}
    </div>
  );

  return (
    <div className="tl" ref={wrap}>
      <div className="tl-topline">{deliverableLine}</div>
      {err && <div className="err" role="alert">{err} <button className="link" onClick={() => setErr(null)}>Dismiss</button></div>}
      {empty && (
        <div className="tl-start">
          <b>Plan this project on a timeline.</b> {edit
            ? "Add a phase (a stretch of the project), then workstreams (the broad kinds of work). Under each workstream, plan micro achievements one week at a time, and put the tasks that deliver them underneath."
            : "No plan yet. The project Leader or an Editor can add one."}
        </div>
      )}
      <div className="tl-scroll">
        <div className="tl-chart" style={{ width: labelW + n * colW, ["--colw" as string]: `${colW}px`, ["--labelw" as string]: `${labelW}px` } as React.CSSProperties}>
          {header}
          <div className="tl-body">
            {nowIdx >= 0 && <div className="tl-now" style={{ left: labelW + nowIdx * colW, width: colW }} aria-hidden="true" />}
            <div className="tl-today" style={{ left: labelW + x(plan.today) + colW / 14 }} aria-hidden="true" title="Today" />
            {phaseRow}
            <div className="tl-row tl-section"><div className="tl-label"><div className="tl-kicker">Workstreams</div></div><div className="tl-track" /></div>
            {rows}
            {edit && (
              <div className="tl-row tl-add">
                <div className="tl-label">
                  <AddLine placeholder="Add a workstream: type, Enter" busy={busy} label="New workstream name" onAdd={async (name) => !!(await run("POST", `/api/projects/${projectId}/plan/workstreams`, { name }))} />
                </div>
                <div className="tl-track" />
              </div>
            )}
          </div>
        </div>
      </div>

      {unplanned.length > 0 && (
        <section className="tl-unplanned" aria-label="Tasks not in the plan">
          <button className="tl-fold" aria-expanded={unplannedOpen} onClick={() => setUnplannedOpen(!unplannedOpen)}>
            <span aria-hidden="true">{unplannedOpen ? "▾" : "▸"}</span> Tasks not in the plan · {unplanned.length}
          </button>
          {unplannedOpen && (
            <ul>
              {unplanned.map((t) => (
                <li key={t.id}>
                  <Tick t={t} edit={edit} busy={busy} run={run} />
                  <button className="tl-title" onClick={() => onOpenTask(t.id)}>{t.title}</button>
                  <span className="tl-initials" title={`Assigned to ${t.assignee.name}`}>{initials(t.assignee.name)}</span>
                  {edit && plan.workstreams.some((w) => w.microAchievements.length) && (
                    <label className="tl-put">
                      <span className="sr-only">Put “{t.title}” under a micro achievement</span>
                      <select value="" onChange={(e) => { if (e.target.value) run("PATCH", `/api/tasks/${t.id}/plan`, { microAchievementId: e.target.value }); }}>
                        <option value="">Put under…</option>
                        {plan.workstreams.filter((w) => w.microAchievements.length).map((w) => (
                          <optgroup key={w.id} label={w.name}>
                            {w.microAchievements.map((m) => <option key={m.id} value={m.id}>{m.title} · {weekLabel(m.weekStart)}</option>)}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <details className="tl-key">
        <summary>Key</summary>
        <ul>
          <li><span className="k phase" /> <b>Phase</b>: a stretch of the project, such as Diagnose or Build.</li>
          <li><span className="k bar" /> <b>Workstream</b>: a broad kind of work running across weeks. <b>2/4</b> in a week means 2 of its 4 micro achievements for that week are done.</li>
          <li><span className="k diamond" /> <b>Deliverable</b>: something handed over on a date. Filled once delivered; red when its date has passed and it is not delivered.</li>
          <li><span className="k mbox now" /> <b>Micro achievement</b>: a small result committed for one week, Monday to Sunday. <span className="k mbox done" /> done, <span className="k mbox late" /> its week has passed and it is not done, <span className="k mbox ghost" /> the week it was first planned for, when it moved.</li>
          <li><span className="k dot" /> <b>Task</b>: one of the project&apos;s tasks, marked on its due date. Ticking it here completes it, the same as on the List or Board.</li>
          <li><span className="k nowcol" /> This week.</li>
        </ul>
      </details>

      {dialog && <Dialogs dialog={dialog} plan={plan} weeks={weeks} busy={busy} run={run} close={() => setDialog(null)} />}
    </div>
  );
}

// ------------------------------------------------------------ pieces

/**
 * A row's actions. ⋯ opens a small panel over the page: a dropdown inside the sideways-scrolling chart would be cut off
 * by its edges, and a panel is easier to use on a phone.
 */
function RowActions({ label, title, kind, children }: { label: string; title: string; kind: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="kebab tl-kebab" aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>⋯</button>
      {/* Drawn at the top of the page, so the chart's sticky header and name column cannot cover it. */}
      {open && createPortal(
        <Modal small label={label} onClose={() => setOpen(false)} className="tl-actions">
          <div className="tl-kicker">{kind}</div>
          <h2>{title}</h2>
          <div className="tl-actlist" role="menu">{children(() => setOpen(false))}</div>
          <div className="actions"><button className="btn ghost" onClick={() => setOpen(false)}>Close</button></div>
        </Modal>,
        document.body,
      )}
    </>
  );
}

function AddLine({ placeholder, label, busy, onAdd }: { placeholder: string; label: string; busy: boolean; onAdd: (text: string) => Promise<boolean> }) {
  const [v, setV] = useState("");
  return (
    <input className="in tl-addin" placeholder={placeholder} aria-label={label} value={v} disabled={busy && !v}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={async (e) => {
        if (e.key === "Escape") { setV(""); return; }
        if (e.key !== "Enter" || !v.trim() || busy) return;
        e.preventDefault();
        if (await onAdd(v.trim())) setV("");
      }} />
  );
}

/** Add a micro achievement: type its name; the week choice appears once typing starts (this week unless changed). */
function AddMicro({ weeks, thisWeek, busy, wsName, onAdd }: { weeks: string[]; thisWeek: string; busy: boolean; wsName: string; onAdd: (title: string, week: string) => Promise<boolean> }) {
  const [v, setV] = useState("");
  const [week, setWeek] = useState(thisWeek);
  const submit = async () => { if (v.trim() && !busy && (await onAdd(v.trim(), week))) setV(""); };
  return (
    <div className="tl-addmicro">
      <input className="in tl-addin" placeholder="Add a micro achievement: type, Enter" aria-label={`New micro achievement under ${wsName}`} value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") setV(""); if (e.key === "Enter") { e.preventDefault(); submit(); } }} />
      {v.trim() && (
        <select className="in" aria-label="Week" value={week} onChange={(e) => setWeek(e.target.value)}>
          {weeks.filter((w) => w >= addDaysTo(thisWeek, -28)).map((w) => <option key={w} value={w}>{w === thisWeek ? `This week, ${weekLabel(w)}` : weekLabel(w)}</option>)}
        </select>
      )}
    </div>
  );
}

/** Tick a task done (or untick to reopen): the same as moving it to the Done section on the Board. */
function Tick({ t, edit, busy, run }: { t: PlanTask; edit: boolean; busy: boolean; run: Run }) {
  const can = edit && (t.done || t.canClose);
  const why = !edit ? "" : !t.done && !t.canClose ? (t.awaitingApproval ? "Waiting for approval" : "Only the approver, the Leader or an Admin can close this task") : "";
  const flip = async () => {
    if (t.done) { await run("POST", `/api/tasks/${t.id}/reopen`, {}); return; }
    await run("POST", `/api/tasks/${t.id}/complete`, { expectedUpdatedAt: t.updatedAt }, {
      // A task with open subtasks asks first, as the Board does.
      onRefused: async (r) => {
        if ((r.data as { needsConfirm?: string })?.needsConfirm !== "open_subtasks") return false;
        if (window.confirm(`${r.error} Complete them too?`)) await run("POST", `/api/tasks/${t.id}/complete`, { expectedUpdatedAt: t.updatedAt, completeAll: true });
        return true;
      },
    });
  };
  return (
    <input type="checkbox" className="tl-tick" checked={t.done} disabled={!can || busy} title={why || (t.done ? "Done. Untick to reopen." : "Tick when done")}
      aria-label={`${t.done ? "Reopen" : "Complete"} ${t.title}`} onChange={flip} />
  );
}

function TaskRow({ t, x, colW, edit, busy, run, onOpen, onHours }: {
  t: PlanTask; x: (d: string) => number; colW: number; edit: boolean; busy: boolean;
  run: Run; onOpen: (id: string) => void; onHours: () => void;
}) {
  const hours = t.done && t.actualHours != null ? hoursText(t.actualHours) : hoursText(t.plannedHours);
  const hoursTip = t.done && t.actualHours != null
    ? `Took ${hoursText(t.actualHours)}${t.plannedHours != null ? ` (planned ${hoursText(t.plannedHours)})` : ""}`
    : t.plannedHours != null ? `Planned ${hoursText(t.plannedHours)}` : "Add hours";
  return (
    <div className={`tl-row tl-sub tl-task${t.done ? " done" : ""}`}>
      <div className="tl-label">
        <Tick t={t} edit={edit} busy={busy} run={run} />
        <button className="tl-title" onClick={() => onOpen(t.id)} title={`${t.title} · open the task`}>{t.title}</button>
        <span className="tl-initials" title={`Assigned to ${t.assignee.name}`}>{initials(t.assignee.name)}</span>
        {edit
          ? <button className={`tl-hours${hours ? "" : " tl-nohours"}`} onClick={onHours} title={hoursTip} aria-label={`Hours for ${t.title}: ${hoursTip}`}>{hours || "+ h"}</button>
          : hours && <span className="tl-hours" title={hoursTip}>{hours}</span>}
      </div>
      <div className="tl-track">
        {t.dueDate && <div className={`tl-dot${t.done ? " done" : ""}`} style={{ left: x(t.dueDate) + colW / 14 - 3 }} title={`${t.title} · due ${dayLabel(t.dueDate)}`} />}
      </div>
    </div>
  );
}

/** Deliverables on a workstream's row. A label sits right of its diamond while it fits before the next one. */
function Diamonds({ list, x, colW, today, thisYear, edit, onOpen }: {
  list: Deliverable[]; x: (d: string) => number; colW: number; today: string; thisYear: number; edit: boolean; onOpen: (d: Deliverable) => void;
}) {
  const placed = [...list].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map((d) => ({ d, left: x(d.dueDate) + colW / 14 }));
  return <>{placed.map(({ d, left }, i) => {
    const st = deliverableState(d, today);
    const room = (placed[i + 1]?.left ?? Infinity) - left - 22;
    const text = `${d.name} · ${dayLabel(d.dueDate, thisYear)}`;
    const tip = `${text} · ${st === "delivered" ? "delivered" : st === "late" ? "its date has passed, not delivered yet" : "due"}${d.proofUrl ? " · has a link" : ""}`;
    const inner = <><span className={`tl-diamond ${st}`} aria-hidden="true" />{room > 40 && <span className="tl-dlabel" style={{ maxWidth: Math.min(room, 260) }}>{d.name} <span className={st === "late" ? "warn" : "muted"}>{dayLabel(d.dueDate, thisYear)}</span></span>}</>;
    return edit
      ? <button key={d.id} className="tl-deliv" style={{ left: left - 7 }} title={tip} aria-label={`Deliverable ${tip}. Open it`} onClick={() => onOpen(d)}>{inner}</button>
      : d.proofUrl
        ? <a key={d.id} className="tl-deliv" style={{ left: left - 7 }} title={tip} href={d.proofUrl} target="_blank" rel="noreferrer">{inner}</a>
        : <span key={d.id} className="tl-deliv" style={{ left: left - 7 }} title={tip}>{inner}</span>;
  })}</>;
}

// ------------------------------------------------------------ dialogs

function Dialogs({ dialog, plan, weeks, busy, run, close }: {
  dialog: Dialog; plan: Plan; weeks: string[]; busy: boolean; run: Run; close: () => void;
}) {
  const save = async (m: string, p: string, b?: unknown) => { if (await run(m, p, b)) close(); };
  if (dialog.kind === "remove") {
    return (
      <Modal small label={`Remove the ${dialog.what}`} onClose={close}>
        <h2>Remove the {dialog.what} “{dialog.name}”?</h2>
        {dialog.note && <p className="hint">{dialog.note}</p>}
        <div className="actions">
          <button className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn danger" disabled={busy} onClick={() => save("DELETE", dialog.path)}>Remove</button>
        </div>
      </Modal>
    );
  }
  if (dialog.kind === "phase") return <PhaseDialog p={dialog.phase} busy={busy} save={save} close={close} remove={() => save("DELETE", `/api/plan/phases/${dialog.phase.id}`)} />;
  if (dialog.kind === "workstream") return <WorkstreamDialog w={dialog.ws} phases={plan.phases} busy={busy} save={save} close={close} />;
  if (dialog.kind === "deliverable") return <DeliverableDialog ws={dialog.ws} d={dialog.d} today={plan.today} busy={busy} save={save} close={close} />;
  if (dialog.kind === "micro") return <MicroDialog m={dialog.m} plan={plan} weeks={weeks} busy={busy} save={save} close={close} />;
  return <HoursDialog t={dialog.t} busy={busy} save={save} close={close} />;
}

type Save = (m: string, p: string, b?: unknown) => Promise<void>;

function PhaseDialog({ p, busy, save, close, remove }: { p: Phase; busy: boolean; save: Save; close: () => void; remove: () => void }) {
  const [name, setName] = useState(p.name);
  const [start, setStart] = useState(p.startDate);
  const [end, setEnd] = useState(p.endDate);
  const [removing, setRemoving] = useState(false);
  return (
    <Modal small label="Change the phase" onClose={close}>
      <h2>Phase</h2>
      <form onSubmit={(e) => { e.preventDefault(); save("PATCH", `/api/plan/phases/${p.id}`, { name, startDate: start, endDate: end }); }}>
        <label className="tl-field">Name <input className="in" data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required /></label>
        <div className="tl-pair">
          <label className="tl-field">Starts <input className="in" type="date" value={start} onChange={(e) => setStart(e.target.value)} required /></label>
          <label className="tl-field">Ends <input className="in" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} required /></label>
        </div>
        <div className="actions">
          {removing
            ? <><span className="hint">Remove it? Its workstreams stay.</span><button type="button" className="btn danger" disabled={busy} onClick={remove}>Remove</button></>
            : <button type="button" className="btn ghost danger-text" onClick={() => setRemoving(true)}>Remove phase</button>}
          <span className="sp" />
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn" disabled={busy || !name.trim()}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

function WorkstreamDialog({ w, phases, busy, save, close }: { w: Workstream; phases: Phase[]; busy: boolean; save: Save; close: () => void }) {
  const [name, setName] = useState(w.name);
  const [phaseId, setPhaseId] = useState(w.phaseId ?? "");
  const [start, setStart] = useState(w.startDate ?? "");
  const [end, setEnd] = useState(w.endDate ?? "");
  return (
    <Modal small label="Change the workstream" onClose={close}>
      <h2>Workstream</h2>
      <form onSubmit={(e) => { e.preventDefault(); save("PATCH", `/api/plan/workstreams/${w.id}`, { name, phaseId: phaseId || null, startDate: start || null, endDate: end || null }); }}>
        <label className="tl-field">Name <input className="in" data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required /></label>
        {phases.length > 0 && (
          <label className="tl-field">Phase <select className="in" value={phaseId} onChange={(e) => setPhaseId(e.target.value)}>
            <option value="">No phase</option>
            {phases.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        )}
        <div className="tl-pair">
          <label className="tl-field">Starts <input className="in" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="tl-field">Ends <input className="in" type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        <p className="hint">Leave the dates empty and the bar follows its micro achievements and deliverables.</p>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn" disabled={busy || !name.trim()}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

function DeliverableDialog({ ws, d, today, busy, save, close }: { ws: Workstream; d: Deliverable | null; today: string; busy: boolean; save: Save; close: () => void }) {
  const [name, setName] = useState(d?.name ?? "");
  const [due, setDue] = useState(d?.dueDate ?? addDaysTo(today, 14));
  const [link, setLink] = useState(d?.proofUrl ?? "");
  const [removing, setRemoving] = useState(false);
  if (!d) {
    return (
      <Modal small label="Add a deliverable" onClose={close}>
        <h2>Add a deliverable to {ws.name}</h2>
        <form onSubmit={(e) => { e.preventDefault(); save("POST", `/api/plan/workstreams/${ws.id}/deliverables`, { name, dueDate: due }); }}>
          <label className="tl-field">What is handed over <input className="in" data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required /></label>
          <label className="tl-field">Due <input className="in" type="date" value={due} onChange={(e) => setDue(e.target.value)} required /></label>
          <div className="actions">
            <button type="button" className="btn ghost" onClick={close}>Cancel</button>
            <button className="btn" disabled={busy || !name.trim()}>Add</button>
          </div>
        </form>
      </Modal>
    );
  }
  return (
    <Modal small label="Deliverable" onClose={close}>
      <h2>Deliverable</h2>
      <form onSubmit={(e) => { e.preventDefault(); save("PATCH", `/api/plan/deliverables/${d.id}`, { name, dueDate: due, proofUrl: link.trim() || null }); }}>
        <p className={d.deliveredAt ? "ok" : "hint"} role="status">
          {d.deliveredAt ? "Delivered." : deliverableState(d, today) === "late" ? "Its date has passed and it is not marked delivered." : "Not delivered yet."}
          {" "}<button type="button" className="link" disabled={busy} onClick={() => save("PATCH", `/api/plan/deliverables/${d.id}`, { delivered: !d.deliveredAt, ...(link.trim() ? { proofUrl: link.trim() } : {}) })}>
            {d.deliveredAt ? "Mark not delivered" : "Mark delivered"}
          </button>
        </p>
        <label className="tl-field">Name <input className="in" data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required /></label>
        <label className="tl-field">Due <input className="in" type="date" value={due} onChange={(e) => setDue(e.target.value)} required /></label>
        <label className="tl-field">Link to the work (optional) <input className="in" type="url" placeholder="https://…" value={link} onChange={(e) => setLink(e.target.value)} /></label>
        {d.proofUrl && <p className="hint"><a href={d.proofUrl} target="_blank" rel="noreferrer">Open the link</a></p>}
        <div className="actions">
          {removing
            ? <><span className="hint">Remove it?</span><button type="button" className="btn danger" disabled={busy} onClick={() => save("DELETE", `/api/plan/deliverables/${d.id}`)}>Remove</button></>
            : <button type="button" className="btn ghost danger-text" onClick={() => setRemoving(true)}>Remove</button>}
          <span className="sp" />
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn" disabled={busy || !name.trim()}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

function MicroDialog({ m, plan, weeks, busy, save, close }: { m: Micro; plan: Plan; weeks: string[]; busy: boolean; save: Save; close: () => void }) {
  const [title, setTitle] = useState(m.title);
  const [owner, setOwner] = useState(m.owner?.id ?? "");
  const [week, setWeek] = useState(m.weekStart);
  const options = [...new Set([...weeks, m.weekStart])].sort();
  return (
    <Modal small label="Change the micro achievement" onClose={close}>
      <h2>Micro achievement</h2>
      <form onSubmit={(e) => {
        e.preventDefault();
        save("PATCH", `/api/plan/micro-achievements/${m.id}`, { title, ownerId: owner || null, ...(week !== m.weekStart ? { weekStart: week } : {}) });
      }}>
        <label className="tl-field">What will be achieved <input className="in" data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} required /></label>
        <label className="tl-field">Owner <select className="in" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">No owner</option>
          {plan.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label className="tl-field">Week <select className="in" value={week} onChange={(e) => setWeek(e.target.value)}>
          {options.map((w) => <option key={w} value={w}>{w === plan.thisWeek ? `This week, ${weekLabel(w)}` : weekLabel(w)}</option>)}
        </select></label>
        <p className="hint">A micro achievement belongs to one week, Monday to Sunday. Moving it later counts as late against the week it was first planned for.</p>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn" disabled={busy || !title.trim()}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

function HoursDialog({ t, busy, save, close }: { t: PlanTask; busy: boolean; save: Save; close: () => void }) {
  const [planned, setPlanned] = useState(t.plannedHours?.toString() ?? "");
  const [taken, setTaken] = useState(t.actualHours?.toString() ?? "");
  const num = (s: string) => (s.trim() === "" ? null : Number(s));
  const bad = [planned, taken].some((s) => s.trim() !== "" && !(Number(s) >= 0 && Number(s) < 1000));
  return (
    <Modal small label="Hours" onClose={close}>
      <h2>Hours for “{t.title}”</h2>
      <form onSubmit={(e) => { e.preventDefault(); save("PATCH", `/api/tasks/${t.id}/plan`, { plannedHours: num(planned), actualHours: num(taken) }); }}>
        <div className="tl-pair">
          <label className="tl-field">Planned <input className="in" data-autofocus inputMode="decimal" value={planned} onChange={(e) => setPlanned(e.target.value)} placeholder="e.g. 4" /></label>
          <label className="tl-field">Taken <input className="in" inputMode="decimal" value={taken} onChange={(e) => setTaken(e.target.value)} placeholder={t.done ? "e.g. 3.5" : "once done"} /></label>
        </div>
        {bad && <div className="err" role="alert">Use a number of hours, such as 4 or 2.5.</div>}
        <div className="actions">
          <button type="button" className="btn ghost danger-text" disabled={busy} onClick={() => save("PATCH", `/api/tasks/${t.id}/plan`, { microAchievementId: null })}>Take out of the plan</button>
          <span className="sp" />
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button className="btn" disabled={busy || bad}>Save</button>
        </div>
      </form>
    </Modal>
  );
}
