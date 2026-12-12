'use client';
import { api } from '@/components/api';

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from './dismiss';
import type { FieldDef, LevelRole } from '@/lib/timeline/types';
import { category, fill } from '@/lib/timeline/analysis';
import { fieldsAt, fmtHours, hoursSum, parseLine, showValue, valueOf, type Effective, type HoursSum } from '@/lib/timeline/fields';

import type { Project, Task } from '@/lib/timeline/model';
import { short, workingDays } from '@/lib/timeline/dates';
import { M, portalRoot } from './store';
import { useStore } from './store';
import { InfoMark, Num } from './drill';
import { EditText } from './edit';
import { ItemLink, slipColor } from './panels';
import { bandColor } from './ui';
import { layerOf } from '@/lib/timeline/facts';
import { useInTimeline } from './links';
import { microLocked, openWhenLocked, taskLocked } from '@/lib/timeline/lock';

// Everything here is drawn from the field records in the configuration: which fields an add line asks for,
// what the done question asks, and how values print. A new field asked "when done" appears with no code change.

type S = ReturnType<typeof useStore>;
type F = FieldDef & Effective;

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 3).toUpperCase();

const requiredNote = (s: S, f: FieldDef) => s.t('required_note').replace('{field}', f.label);

/**
 * A field's values on a task row: what was answered when done first, then what was planned. Click a value to change it.
 * Where a value is missing, a quiet prompt such as "+ hours" shows on hover and on keyboard focus.
 */
export function TaskValues({ task, project, editable = true, lockedTask = false }: { task: Task; project?: Project; editable?: boolean; lockedTask?: boolean }) {
  const s = useStore();
  const { cfg } = s;
  const done = category(cfg, 'task', task.status) === 'done';
  const list = [...fieldsAt(cfg, project, 'task', 'done'), ...fieldsAt(cfg, project, 'task', 'add')].filter((f) => !f.builtin);
  const shown = list.map((f) => ({ f, v: valueOf(f, task) })).filter((x) => x.v !== undefined);
  // Prompts for what is missing: "when added" values any time, "when done" values once the task is done.
  // On the timeline a task's figure is plain text: no "+ hours", nothing to click (it is typed with the task and asked when ticked done).
  const inTimeline = useInTimeline();
  const prompts = editable && project && !inTimeline ? list.filter((f) => f.addText && valueOf(f, task) === undefined && (f.ask !== 'done' || done)) : [];
  if (!shown.length && !prompts.length) return null;
  const save = (f: FieldDef, x: string) => project && s.edit(project.id, `${task.title}: ${f.label}`, (d) => M.setTaskValue(d, task.id, f.key, toValue(f, x)));
  // A narrow row shows the short form ("6 h / 6 h") with the full wording on hover.
  const full = shown.map(({ f, v }) => showValue(f, v, s.person)).join(', ');
  // Short form: an open task shows what is planned ("5 h"); a done one shows taken of planned ("2.5 of 2 h").
  const hrs = shown.filter(({ f }) => f.type === 'hours');
  const takenV = hrs.find(({ f }) => f.ask === 'done')?.v, plannedV = hrs.find(({ f }) => f.ask !== 'done')?.v;
  const shortText = done && takenV !== undefined && plannedV !== undefined && hrs.length === shown.length
    ? fill(s.t('hours_pair_short'), { a: fmtHours(Number(takenV)), b: fmtHours(Number(plannedV)) })
    : shown.filter(({ f }) => done || f.ask !== 'done' || f.type !== 'hours').map(({ f, v }) => (f.showShort && f.type === 'hours' ? f.showShort.replace('{n}', fmtHours(Number(v))) : showValue(f, v, s.person))).join(' / ');
  return (
    <span className="small faint fieldvals">
      {shown.length > 0 && shortText && <span className="fv-short" title={full}>{shortText}</span>}
      <span className="fv-full">
      {shown.map(({ f, v }, i) => (
        <span key={f.key}>{i > 0 && ', '}
          {/* A done task keeps only its "when done" values open (hours taken), as the lock rule's settings say. */}
          {editable && !inTimeline && (!lockedTask || (f.ask === 'done' && openWhenLocked(cfg, 'task', 'hours_taken'))) ? <EditText value={showValue(f, v, s.person)} onSave={(x) => save(f, x)} /> : showValue(f, v, s.person)}
        </span>
      ))}
      </span>
      {prompts.map((f) => <AddValue key={f.key} f={f} onSave={(x) => save(f, x)} />)}
    </span>
  );
}

/** "+ hours": a quiet button that turns into a small box. */
function AddValue({ f, onSave }: { f: FieldDef; onSave: (v: string) => void }) {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState('');
  if (!open) return <button className="addval" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>{f.addText}</button>;
  return (
    <input autoFocus className="fieldbox" style={{ width: f.type === 'hours' ? 56 : 120 }} type={f.type === 'hours' ? 'number' : 'text'} step={f.type === 'hours' ? 0.5 : undefined} min={0}
      placeholder={f.type === 'hours' ? s.t('hours_unit') : f.label} aria-label={f.label} value={v} onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') { if (v.trim()) onSave(v); setOpen(false); } if (e.key === 'Escape') setOpen(false); }}
      onBlur={() => { if (v.trim()) onSave(v); setOpen(false); }} />
  );
}

function toValue(f: FieldDef, text: string): number | string | undefined {
  if (!text.trim()) return undefined;
  if (f.type === 'hours') { const m = text.match(/(\d+(?:\.\d+)?)/); return m ? Number(m[1]) : undefined; }
  return text.trim();
}

/**
 * A small row menu: it opens and closes on the ⋯ button, closes on a click outside and on Escape, and works by touch.
 * The menu is drawn on top of the whole page (above rows, bars, the sticky week header and panels) and stays inside the
 * visible area: under the button when there is room, above it on the last rows; it closes when the page scrolls.
 */
export function RowMenu({ items, label }: { items: { key?: string; label: string; onClick: () => void; disabled?: boolean; title?: string; head?: boolean }[]; label?: string }) {
  const { t } = useStore();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => { setOpen(false); setPos(null); }, []);
  useDismiss(open, close, ref, menuRef);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const b = ref.current?.getBoundingClientRect(), m = menuRef.current;
      if (!b || !m) return;
      const h = m.offsetHeight, w = m.offsetWidth, gap = 4, pad = 8;
      const below = b.bottom + gap + h <= window.innerHeight - pad;
      const top = below ? b.bottom + gap : Math.max(pad, b.top - gap - h);
      const left = Math.min(Math.max(pad, b.right - w), window.innerWidth - w - pad);
      setPos({ top, left });
    };
    place();
    const onScroll = (e: Event) => { if (!menuRef.current?.contains(e.target as Node)) close(); };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', close); };
  }, [open, close]);
  if (!items.length) return null;
  return (
    <span className="pg-menuwrap rowmenu" ref={ref}>
      <button className="btn sm ghost menubtn" aria-label={label ?? t('row_menu')} title={label ?? t('row_menu')} aria-expanded={open} onClick={(e) => { e.stopPropagation(); if (open) close(); else setOpen(true); }}>⋯</button>
      {open && typeof document !== 'undefined' && createPortal(
        <span ref={menuRef} className="pg-menu floating" role="menu" style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999, visibility: 'hidden' }}
          onPointerDown={(e) => e.stopPropagation()}>
          {items.map((it) => (it.head
            // Tasks by aplyd: a small heading over the choices that follow it.
            ? <span key={it.key ?? it.label} className="pg-menuhead" role="presentation">{it.label}</span>
            : <button key={it.key ?? it.label} role="menuitem" disabled={it.disabled} title={it.title} onClick={(e) => { e.stopPropagation(); close(); it.onClick(); }}>{it.label}</button>))}
        </span>, portalRoot())}
    </span>
  );
}

/**
 * One task on one line: a tick, its name (shortened if needed), owner, and its values at the right; a menu to remove it.
 * Ticking it done asks the "when done" fields once, on the row. A required field holds the tick until answered.
 */
export function TaskTickRow({ taskId, right, showOwner = true, className, hideName = false }: { taskId: string; right?: ReactNode; showOwner?: boolean; className?: string; hideName?: boolean }) {
  const s = useStore();
  const { cfg, ds } = s;
  const [asking, setAsking] = useState(false);
  const [subs, setSubs] = useState(0);
  const hit = ds.task.get(taskId);
  if (!hit) return null;
  const { task: k, micro: m } = hit;
  const p = ds.project.get(m.projectId);
  const isDone = category(cfg, 'task', k.status) === 'done';
  const ownerAt = layerOf(cfg, 'task', 'owner'), hoursAt = layerOf(cfg, 'task', 'hours'), lateAt = layerOf(cfg, 'task', 'late');
  // Its own delay, as a fact: not done after its due day, "N days late" (coloured by the lateness limits); done after it,
  // "done N days late" (plain), from the day it was ticked (tasks ticked before this was recorded have no such day).
  const lateDays = !isDone ? Math.max(0, workingDays(ds.today, k.dueDate)) : k.doneOn ? Math.max(0, workingDays(k.doneOn, k.dueDate)) : 0;
  const lateText = !lateDays ? '' : isDone ? s.t(lateDays === 1 ? 'task_done_late_one' : 'task_done_late').replace('{n}', String(lateDays)) : `${lateDays} ${lateDays === 1 ? s.t('day_late_word') : s.t('days_late_word')}`;
  const lateCol = slipColor(cfg, lateDays) ?? bandColor('amber', cfg);
  const lateTip = lateDays ? fill(s.t('deliv_due'), { date: short(k.dueDate) }) : '';
  const doneFields = fieldsAt(cfg, p, 'task', 'done');
  const pending = doneFields.filter((f) => f.rule === 'required' && valueOf(f, k) === undefined);
  // A team member ticks their own tasks; others change what they may edit; a read-only viewer changes nothing.
  const editable = !s.role.readOnly && (s.canEdit(m.projectId) || (s.role.scope === 'my_tasks' && k.ownerId === s.viewer.id));
  // Under a done micro achievement the tasks stay as they are until it is reopened.
  // One lock rule: under a done or dropped micro achievement nothing changes; a done task keeps its tick and hours taken.
  const locked = microLocked(cfg, m);
  const tLocked = taskLocked(cfg, k, m);
  // Ticked here exactly as on List and Board (the task's own routes): the approver rule, open subtasks, Undo.
  const meta = s.taskMeta(k.id);
  const tick = async (completeAll = false) => {
    if (!p) return;
    if (isDone) { setAsking(false); await s.taskCall('POST', `/api/tasks/${k.id}/reopen`); return; }
    if (pending.length) { setAsking(true); return; }
    if (meta && !meta.canClose) { s.notice(s.t('task_needs_approver')); return; }
    const r = await s.taskCall('POST', `/api/tasks/${k.id}/complete`, { expectedUpdatedAt: meta?.updatedAt, ...(completeAll ? { completeAll: true } : {}) });
    if (!r.ok && r.data?.needsConfirm === 'open_subtasks') { setSubs(Number(r.data.openSubtasks) || 1); return; }
    setSubs(0);
    if (r.ok && doneFields.some((f) => valueOf(f, k) === undefined)) setAsking(true);
  };
  return (
    <div data-id={k.id} className={`taskrow ${className ?? ''}`}>
      <div className="taskline">
        <input type="checkbox" checked={isDone} onChange={() => tick()} aria-label={k.title} disabled={locked || !editable} title={locked ? s.t('done_locked_task') : undefined} />
        {!hideName && <ItemLink id={k.id} className={`pg-tname ${isDone ? 'struck' : ''}`}><span title={ownerAt === 'hover' ? `${k.title} · ${s.person(k.ownerId)}` : k.title}>{k.title}</span></ItemLink>}
        {lateAt !== 'off' && lateText && <span className={`small nowrap tasklate ${lateAt === 'hover' ? 'hov' : ''}`} title={lateTip} style={!isDone && lateCol ? { color: lateCol, fontWeight: 600 } : { color: 'var(--text-3)' }}>{lateText}</span>}
        {showOwner && ownerAt === 'glance' && <span className="small faint nowrap taskowner" title={s.person(k.ownerId)}><span className="own-full">{s.person(k.ownerId)}</span><span className="own-ini">{initials(s.person(k.ownerId))}</span></span>}
        {hoursAt !== 'off' && <span className={hoursAt === 'glance' ? 'tvals' : 'tvals hov'}><TaskValues task={k} project={p} editable={editable && !locked} lockedTask={tLocked} /></span>}
        {right}
        {/* Open tasks only: move up or down (the list order is saved), and remove. A done task has no menu. */}
        {editable && p && !tLocked && <RowMenu items={[
          ...(m.tasks.findIndex((x) => x.id === k.id) > 0 ? [{ label: `↑ ${s.t('move_up')}`, onClick: () => { const ids = m.tasks.map((x) => x.id); const i = ids.indexOf(k.id); [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; s.edit(p.id, `${k.title}: ${s.t('move_up')}`, (d) => M.reorderTasks(d, m.id, ids)); } }] : []),
          ...(m.tasks.findIndex((x) => x.id === k.id) < m.tasks.length - 1 ? [{ label: `↓ ${s.t('move_down')}`, onClick: () => { const ids = m.tasks.map((x) => x.id); const i = ids.indexOf(k.id); [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; s.edit(p.id, `${k.title}: ${s.t('move_down')}`, (d) => M.reorderTasks(d, m.id, ids)); } }] : []),
          ...(s.canEdit(m.projectId) ? [{ label: `× ${s.t('remove')}`, onClick: () => { void s.taskCall('DELETE', `/api/tasks/${k.id}`); } }] : []),
        ]} />}
      </div>
      {subs > 0 && (
        <div className="small row wrap" style={{ gap: 6, marginTop: 3 }}>
          <span style={{ color: bandColor('amber', cfg) }}>{fill(s.t('open_subtasks_q', subs), { n: subs })}</span>
          <button className="btn sm primary" onClick={() => tick(true)}>{s.t('tick_all_subtasks')}</button>
          <button className="linkbtn small" onClick={() => setSubs(0)}>{s.t('go_back')}</button>
        </div>
      )}
      {asking && p && <DoneQuestion taskId={k.id} fields={doneFields} onClose={() => setAsking(false)} />}
    </div>
  );
}

/** The "when done" question, on the task's own row: one tap where it can be, a small box otherwise, and Skip when optional. */
function DoneQuestion({ taskId, fields, onClose }: { taskId: string; fields: F[]; onClose: () => void }) {
  const s = useStore();
  const { cfg, ds } = s;
  const [skipped, setSkipped] = useState<string[]>([]);
  const hit = ds.task.get(taskId);
  if (!hit) return null;
  const { task: k, micro: m } = hit;
  const p = ds.project.get(m.projectId)!;
  const open = fields.filter((f) => valueOf(f, k) === undefined && !skipped.includes(f.key));
  if (!open.length) return null;
  const answer = (f: F, v: number | string | undefined) => {
    if (v === undefined) return;
    // Hours (and any other answer) are kept on the task through the plan; the tick itself is the task's own.
    s.edit(p.id, `${k.title}: ${f.label}`, (d) => { M.setTaskValue(d, k.id, f.key, v); });
    if (open.length === 1) onClose();
  };
  const skip = (f: F) => { const next = [...skipped, f.key]; setSkipped(next); if (fields.every((x) => next.includes(x.key) || valueOf(x, k) !== undefined)) onClose(); };
  return (
    <div className="donequestion">
      {open.map((f) => (
        <div key={f.key} className="row wrap small" style={{ gap: 6 }}>
          <span className="muted">{f.question ?? f.label}</span>
          <FieldInput f={f} task={k} project={p} onAnswer={(v) => answer(f, v)} />
          {f.rule === 'required'
            ? <span style={{ color: bandColor('amber', cfg) }}>{requiredNote(s, f)}</span>
            : <button className="linkbtn small" onClick={() => skip(f)}>{s.t('skip')}</button>}
          {f.rule === 'required' && <button className="linkbtn small" onClick={onClose}>✕</button>}
        </div>
      ))}
    </div>
  );
}

/** A box for one field, drawn by its type. */
function FieldInput({ f, task, project, onAnswer }: { f: FieldDef; task?: Task; project: Project; onAnswer: (v: number | string | undefined) => void }) {
  const s = useStore();
  const { cfg } = s;
  const [v, setV] = useState('');
  const same = f.sameAs && task ? cfg.fields.find((x) => x.key === f.sameAs) : undefined;
  const sameV = same && task ? valueOf(same, task) : undefined;
  if (f.type === 'choice')
    return <span className="taps">{f.options.map((o) => <button key={o} className="tap chiptap" onClick={() => onAnswer(o)}>{o}</button>)}</span>;
  if (f.type === 'person')
    return (
      <select className="select sm" value="" onChange={(e) => onAnswer(e.target.value)} aria-label={f.label}>
        <option value="">—</option>
        {project.members.map((x) => <option key={x.personId} value={x.personId}>{s.person(x.personId)}</option>)}
      </select>
    );
  return (
    <>
      {sameV !== undefined && f.sameAsText && (
        <button className="tap" style={{ minHeight: 26, padding: '2px 10px' }} onClick={() => onAnswer(sameV)}>{f.sameAsText.replace('{n}', f.type === 'hours' ? fmtHours(Number(sameV)) : String(sameV))}</button>
      )}
      <input className="fieldbox" type={f.type === 'hours' ? 'number' : 'text'} step={f.type === 'hours' ? 0.5 : undefined} min={0} value={v} placeholder={f.type === 'hours' ? s.t('hours_unit') : f.label}
        aria-label={f.question ?? f.label} style={{ width: f.type === 'hours' ? 70 : 180 }}
        onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { onAnswer(toValue(f, v)); setV(''); } }} />
      {v.trim() && <button className="btn sm" onClick={() => { onAnswer(toValue(f, v)); setV(''); }}>{s.t('ok')}</button>}
    </>
  );
}

/**
 * The line for adding tasks. Values with a typed form are read from the end of the line ("Write test cases 4h");
 * other fields asked when added get a small box only when they are required. Enter with a required value missing
 * keeps the line and marks it.
 */
export function TaskAddLine({ microId, ownerId, className, autoFocus, onLeave }: { microId: string; ownerId?: string; className?: string; autoFocus?: boolean; onLeave?: () => void }) {
  const s = useStore();
  const { cfg, ds, t } = s;
  const m = ds.micro.get(microId);
  const p = m ? ds.project.get(m.projectId) : undefined;
  const [text, setText] = useState('');
  const [boxes, setBoxes] = useState<Record<string, string>>({});
  const [wrong, setWrong] = useState<string[]>([]);
  const [justReopened, setJustReopened] = useState(false);
  if (!m || !p) return null;
  // Done means nothing is left open: work is added only after reopening, and only by someone who may change the plan.
  if (category(cfg, 'commitment', m.status) === 'done') {
    if (!s.canEdit(p.id)) return null;
    return (
      <button className="btn sm reopenbtn hov" title={t('reopen_to_add_tip')} onClick={(e) => { e.stopPropagation(); setJustReopened(true); s.edit(p.id, `${t('reopen')}: ${m.title}`, (d) => M.reopenMicro(cfg, d, m.id)); }}>↺ {t('reopen_to_add')}</button>
    );
  }
  const add = fieldsAt(cfg, p, 'task', 'add');
  const typed = add.filter((f) => f.suffix);
  const boxed = add.filter((f) => !f.suffix && f.rule === 'required');
  const ex = typed.find((f) => f.example);
  const placeholder = ex ? t('add_with_example').replace('{example}', ex.example!) : t('add_task_line');
  const submit = (lines: string[]) => {
    const rows = lines.map((l) => parseLine(typed, l)).filter((r) => r.title);
    if (!rows.length) return;
    const missing = [
      ...typed.filter((f) => f.rule === 'required' && rows.some((r) => r.values[f.key] === undefined)).map((f) => f.key),
      ...boxed.filter((f) => !(boxes[f.key] ?? '').trim()).map((f) => f.key),
    ];
    if (missing.length) { setWrong(missing); return; }
    const owner = boxed.find((f) => f.builtin === 'owner');
    // Each line becomes one of the project's own tasks, under this micro achievement (due on its week's last working day).
    void (async () => {
      for (const r of rows) {
        const hours = typed.find((f) => f.type === 'hours');
        const res = await api('POST', `/api/plan/micro-achievements/${m.id}/tasks`, {
          title: r.title, ...(owner && boxes[owner.key] ? { assigneeId: boxes[owner.key] } : ownerId ? { assigneeId: ownerId } : {}),
          ...(hours && typeof r.values[hours.key] === 'number' ? { plannedHours: r.values[hours.key] } : {}),
        });
        if (!res.ok) { s.notice(res.error ?? s.t('not_saved')); break; }
      }
      s.reload();
    })();
    setText(''); setWrong([]); setBoxes({});
  };
  return (
    <div className={`fieldline ${className ?? ''}`}>
      <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
        <input autoFocus={justReopened || autoFocus} onBlur={() => { if (!text.trim() && !wrong.length) onLeave?.(); }} className={`addline ${wrong.some((k) => typed.some((f) => f.key === k)) ? 'wrong' : ''}`} placeholder={placeholder} aria-label={placeholder} value={text}
          onClick={(e) => e.stopPropagation()} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) submit([text]); if (e.key === 'Escape') { setText(''); setWrong([]); } }}
          onPaste={(e) => { const v = e.clipboardData.getData('text'); if (!/\n/.test(v)) return; e.preventDefault(); submit(v.split(/\r?\n/)); }} />
        {boxed.map((f) => f.type === 'person'
          ? <select key={f.key} className={`select sm ${wrong.includes(f.key) ? 'wrong' : ''}`} value={boxes[f.key] ?? ''} aria-label={f.label} onChange={(e) => setBoxes({ ...boxes, [f.key]: e.target.value })}>
              <option value="">{f.label}</option>
              {p.members.map((x) => <option key={x.personId} value={x.personId}>{s.person(x.personId)}</option>)}
            </select>
          : <input key={f.key} className={`fieldbox ${wrong.includes(f.key) ? 'wrong' : ''}`} placeholder={f.label} aria-label={f.label} value={boxes[f.key] ?? ''} style={{ width: 90 }}
              onChange={(e) => setBoxes({ ...boxes, [f.key]: e.target.value })} />)}
      </div>
      {wrong.length > 0 && <div className="small" style={{ color: bandColor('amber', cfg), marginTop: 2 }}>
        {wrong.map((k) => { const f = add.find((x) => x.key === k)!; return `${requiredNote(s, f)}${f.example ? ` (${f.example})` : ''}`; }).join(' · ')}
      </div>}
    </div>
  );
}

/** Boxes for a level's required "when added" fields that have no typed form (for example an owner), beside an add line. */
export function RequiredAddBoxes({ level, project, values, onChange, wrong }: {
  level: LevelRole; project?: Project; values: Record<string, string>; onChange: (v: Record<string, string>) => void; wrong: string[];
}) {
  const s = useStore();
  const list = fieldsAt(s.cfg, project, level, 'add').filter((f) => !f.suffix && f.rule === 'required');
  if (!list.length) return null;
  return (
    <>
      {list.map((f) => f.type === 'person'
        ? <select key={f.key} className={`select sm ${wrong.includes(f.key) ? 'wrong' : ''}`} value={values[f.key] ?? ''} aria-label={f.label} onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}>
            <option value="">{f.label}</option>
            {(project?.members ?? []).map((x) => <option key={x.personId} value={x.personId}>{s.person(x.personId)}</option>)}
          </select>
        : f.type === 'choice'
          ? <select key={f.key} className={`select sm ${wrong.includes(f.key) ? 'wrong' : ''}`} value={values[f.key] ?? ''} aria-label={f.label} onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}>
              <option value="">{f.label}</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          : <input key={f.key} className={`fieldbox ${wrong.includes(f.key) ? 'wrong' : ''}`} placeholder={f.label} value={values[f.key] ?? ''} aria-label={f.label} style={{ width: 110 }}
              onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} />)}
    </>
  );
}

/** Which required "when added" fields are still empty. */
export function missingRequired(s: S, level: LevelRole, project: Project | undefined, values: Record<string, string>) {
  return fieldsAt(s.cfg, project, level, 'add').filter((f) => !f.suffix && f.rule === 'required' && !(values[f.key] ?? '').trim()).map((f) => f.key);
}

export function RequiredNote({ level, project, wrong }: { level: LevelRole; project?: Project; wrong: string[] }) {
  const s = useStore();
  if (!wrong.length) return null;
  const list = fieldsAt(s.cfg, project, level, 'add').filter((f) => wrong.includes(f.key));
  return <div className="small" style={{ color: bandColor('amber', s.cfg) }}>{list.map((f) => requiredNote(s, f)).join(' · ')}</div>;
}

/** "14 h taken, 12 h planned, from 5 of 7 tasks", with its explanation; it opens the tasks behind it. Not a warning sign: no colour. */
export function HoursNum({ tasks, project, title, short = false }: { tasks: Task[]; project?: Project; title: string; short?: boolean }) {
  const s = useStore();
  const inTimeline = useInTimeline();
  const sum = hoursSum(s.cfg, project, tasks);
  // No hours figure or link anywhere on the timeline (a task keeps its own figure as plain text).
  if (!sum || !tasks.length || inTimeline) return null;
  const vars = { all: fmtHours(sum.all), np: sum.np, taken: fmtHours(sum.taken), planned: fmtHours(sum.planned), n: sum.n, m: sum.m };
  // Always the hours planned across all tasks; then the comparison, once some finished task has both numbers.
  // In a heading, one short line; the task counts stay in the explanation the figure opens.
  const first = short ? fill(s.t(sum.np ? (sum.n ? 'hours_short' : 'hours_short_plan') : 'hours_none_short'), vars)
    : sum.np ? fill(s.t('hours_planned_all'), vars) : fill(s.t('hours_none'), vars);
  const second = !short && sum.n ? fill(s.t('hours_so_far'), vars) : '';
  const def = s.cfg.measures.find((x) => x.planField && x.actualField)!;
  const explain = { meaning: def.meaning, method: fill(def.method, vars) };
  return (
    <span className="hoursnum small">
      <Num open={() => ({ title: `${def.name} · ${title}`, explain, body: <HoursList sum={sum} project={project} /> })}>
        <span className="hn-a">{first}</span>{second && <span className="hn-b">{second}</span>}
      </Num>
      <InfoMark explain={explain} />
    </span>
  );
}

/** The hours breakdown as a panel: compared tasks and the ones left out. Null when there are no tasks or no hours fields. */
export function hoursSpec(s: S, tasks: Task[], project: Project | undefined, title: string) {
  const sum = hoursSum(s.cfg, project, tasks);
  if (!sum || !tasks.length) return null;
  const vars = { all: fmtHours(sum.all), np: sum.np, taken: fmtHours(sum.taken), planned: fmtHours(sum.planned), n: sum.n, m: sum.m };
  const def = s.cfg.measures.find((x) => x.planField && x.actualField)!;
  const first = sum.np ? fill(s.t('hours_planned_all'), vars) : fill(s.t('hours_none'), vars);
  const second = sum.n ? fill(s.t('hours_so_far'), vars) : '';
  return { title: `${def.name} · ${title}`, explain: { meaning: def.meaning, method: fill(def.method, vars) }, sentence: [first, second].filter(Boolean).join(' · '),
    body: <div><p className="small" style={{ margin: '0 0 8px' }}>{[first, second].filter(Boolean).join('; ')}.</p><HoursList sum={sum} project={project} /></div> };
}

/**
 * "Hours": the hours figures are not printed on the plan; this one quiet button opens them.
 * A second click and Escape close the panel again. Its hover gives the actual figures.
 */
export function HoursButton({ tasks, project, title, className }: { tasks: Task[]; project?: Project; title: string; className?: string }) {
  const s = useStore();
  const inTimeline = useInTimeline();
  const spec = hoursSpec(s, tasks, project, title);
  // No "Hours" button anywhere on the timeline or in a panel opened from it.
  if (!spec || inTimeline) return null;
  const open = s.drill?.title === spec.title;
  return (
    <button className={`btn sm ghost hoursbtn ${className ?? ''}`} aria-expanded={open} title={spec.sentence}
      onClick={(e) => { e.stopPropagation(); s.openDrill(open ? null : { title: spec.title, explain: spec.explain, body: spec.body }); }}>{s.t('hours_btn')}</button>
  );
}

function HoursList({ sum, project }: { sum: HoursSum; project?: Project }) {
  const s = useStore();
  const row = (k: Task) => (
    <div key={k.id} className="wrow">
      <div className="wmain"><ItemLink id={k.id}>{k.title}</ItemLink> <span className="small faint">· {s.person(k.ownerId)} · {s.status('task', k.status)?.name}</span></div>
      <TaskValues task={k} project={project} editable={false} />
    </div>
  );
  return (
    <div className="panelbody">
      <div className="h4">{s.t('hours_used')} ({sum.used.length})</div>
      <div className="weeklist">{sum.used.map(row)}</div>
      <div className="h4" style={{ marginTop: 12 }}>{s.t('hours_left')} ({sum.left.length})</div>
      <div className="weeklist">{sum.left.map(row)}</div>
    </div>
  );
}

// ───────────── the Fields table ─────────────
