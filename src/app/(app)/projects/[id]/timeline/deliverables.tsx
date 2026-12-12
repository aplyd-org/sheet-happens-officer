'use client';

import { Fragment, useState, type ReactNode } from 'react';
import { pickFacts } from '@/lib/timeline/facts';
import { category, deliverableProgress, fill, noDeliverableLink } from '@/lib/timeline/analysis';
import { short } from '@/lib/timeline/dates';
import { fieldsAt } from '@/lib/timeline/fields';
import type { Deliverable } from '@/lib/timeline/model';
import { M } from './store';
import { useStore } from './store';
import { EditText } from './edit';
import { RowMenu } from './fields';
import { ProofAdder, itemSpec, slipColor } from './panels';
import { bandColor, cssVar } from './ui';

type S = ReturnType<typeof useStore>;

/** Where a deliverable stands, in words: delivered (with its date), late by n days, or due on its date. */
export function delivState(s: S, d: Deliverable): { text: string; short?: string; color?: string; delivered: boolean; reopened: number; late?: number } {
  const { t, ds, cfg } = s;
  // Delivered, but work on it was reopened: say so until that work is done again.
  const reopened = d.micros.filter((m) => m.reopened && category(cfg, 'commitment', m.status) !== 'done').length;
  // Delivered with work still open (marked so on purpose, or work added since): say how much.
  const stillOpen = d.micros.filter((m) => !['done', 'dropped'].includes(category(cfg, 'commitment', m.status) ?? '')).length;
  if (d.deliveredOn && !reopened && stillOpen) return { text: fill(t('deliv_open', stillOpen), { n: stillOpen }), color: bandColor('amber', cfg), delivered: true, reopened: stillOpen };
  if (d.deliveredOn && reopened) return { text: fill(t('deliv_reopened', reopened), { n: reopened }), short: fill(t('deliv_reopened_short'), { n: reopened, date: short(d.deliveredOn) }), color: bandColor('amber', cfg), delivered: true, reopened };
  if (d.deliveredOn) return { text: fill(t('deliv_delivered'), { date: short(d.deliveredOn) }), color: bandColor('green', cfg), delivered: true, reopened: 0 };
  // One figure everywhere: working days between its date and its expected date, as of the last weekly update
  // (the same figure the status sentence and the workstream row use).
  const late = d.deliveredOn ? 0 : s.an.expected.get(d.id)?.late ?? 0;
  // Coloured by the same rule as the workstream rows: plain under the warning limit, the row's colour above it.
  const lateColor = slipColor(cfg, late);
  if (late > 0) return { text: `${fill(t('deliv_due'), { date: short(d.baseline) })} · ${fill(t('deliv_late', late), { n: late })}`, color: lateColor, delivered: false, reopened: 0, late };
  return { text: fill(t('deliv_due'), { date: short(d.baseline) }), delivered: false, reopened: 0 };
}

/**
 * What a deliverable's label needs to know: due now (its planned date is this week or past; a forecast of lateness alone
 * does not count), all its work done, and delivered with no link yet (when the project asks for one).
 */
export function delivFlags(s: S, d: Deliverable) {
  const prog = deliverableProgress(s.cfg, d);
  const st = delivState(s, d);
  const dueNow = !d.deliveredOn && d.baseline <= s.ds.weeks[s.ds.current].end;
  const allDone = !d.deliveredOn && prog.totalN > 0 && prog.doneN === prog.totalN;
  const noLink = st.delivered && !st.reopened && !!linkField(s, d.projectId) && !(d.links ?? []).length;
  return { dueNow, allDone, noLink };
}

/** The deliverable's link field on this project (asked when marked delivered), unless it is not used. */
function linkField(s: S, projectId: string) {
  return fieldsAt(s.cfg, s.ds.project.get(projectId), 'deliverable', 'done').find((f) => f.builtin === 'links');
}

/** Small link marks that open what was delivered in a new tab, and "+ link" to paste a link or drop a file. */
export function DeliverableLinks({ d, editable, add = true, showMarks = true }: { d: Deliverable; editable: boolean; add?: boolean; showMarks?: boolean }) {
  const s = useStore();
  const f = linkField(s, d.projectId);
  if (!f) return null;
  return (
    <span className="dlinks">
      {showMarks && (d.links ?? []).map((l, i) => (
        <a key={i} className="dlink" href={l.url.startsWith('file:') ? undefined : l.url} target="_blank" rel="noreferrer" title={`${s.t('open_link')}: ${l.label}`} onClick={(e) => e.stopPropagation()}>🔗</a>
      ))}
      {editable && add && <ProofAdder label={s.t('add_link')} onSave={(v) => s.edit(d.projectId, `${f.label}: ${d.title}`, (dd) => M.addDeliverableLink(dd, d.id, v))} />}
    </span>
  );
}

/**
 * Marking delivered: one tap by the project manager. When every micro achievement counting toward it is done, the
 * row offers it. On marking, the link is asked once (Skip unless required); other "when delivered" fields follow.
 */
export function MarkDelivered({ d, compact = false }: { d: Deliverable; compact?: boolean }) {
  const s = useStore();
  const { cfg, t } = s;
  const [asking, setAsking] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const f = linkField(s, d.projectId);
  const required = f?.rule === 'required';
  const prog = deliverableProgress(cfg, d);
  const ready = !d.deliveredOn && prog.totalN > 0 && prog.doneN === prog.totalN;
  const mark = (url?: string) => s.edit(d.projectId, `${t('deliv_mark')}: ${d.title}`, (dd) => { M.markDelivered(cfg, dd, d.id, true); if (url) M.addDeliverableLink(dd, d.id, url); });
  // Delivered: nothing here. Taking it back is "Not delivered after all", placed beside the status it changes (Undeliver).
  if (d.deliveredOn) return null;
  const openN = d.micros.filter((m) => !['done', 'dropped'].includes(category(cfg, 'commitment', m.status) ?? '')).length;
  if (confirmOpen)
    return (
      <span className="row wrap small" style={{ gap: 6 }} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') setConfirmOpen(false); }}>
        <span style={{ color: bandColor('amber', cfg) }}>{fill(t('deliv_open_q', openN), { n: openN })}</span>
        <button className="btn sm" onClick={() => { setConfirmOpen(false); if (f && !(d.links ?? []).length) setAsking(true); else mark(); }}>{t('deliv_mark_anyway')}</button>
        <button className="linkbtn small" onClick={() => setConfirmOpen(false)}>{t('go_back')}</button>
      </span>
    );
  if (asking && f)
    return (
      <span className="row wrap small" style={{ gap: 6 }} onClick={(e) => e.stopPropagation()}>
        <span className="muted">{f.question ?? f.label}</span>
        <ProofAdder label={t('add_link')} onSave={(v) => { setAsking(false); mark(v); }} />
        {required
          ? <span style={{ color: bandColor('amber', cfg) }}>{t('required_note').replace('{field}', f.label)}</span>
          : <button className="linkbtn small" onClick={() => { setAsking(false); mark(); }}>{t('skip')}</button>}
        <button className="linkbtn small" onClick={() => setAsking(false)}>{t('go_back')}</button>
      </span>
    );
  return (
    <span className="row small" style={{ gap: 6 }}>
      {ready && !compact && <span className="muted">{fill(t('deliv_mark_q', prog.totalN), { n: prog.totalN })}</span>}
      <button className={`tap ${ready ? '' : 'quiet'}`} style={{ ...cssVar(bandColor('green', cfg)), minHeight: 24, padding: '1px 9px' }}
        title={ready ? fill(t('deliv_mark_q', prog.totalN), { n: prog.totalN }) : undefined}
        onClick={(e) => { e.stopPropagation(); if (openN) setConfirmOpen(true); else if (f && !(d.links ?? []).length) setAsking(true); else mark(); }}>{ready && compact ? `${t('deliv_mark')}?` : t('deliv_mark')}</button>
    </span>
  );
}

/** Taking a delivery back, named for what it does and placed beside the "Delivered" status; Undo puts it back. */
export function Undeliver({ d }: { d: Deliverable }) {
  const s = useStore();
  const { cfg, t } = s;
  if (!d.deliveredOn || !s.canEdit(d.projectId)) return null;
  return (
    <button className="linkbtn small undeliver" title={t('deliv_unmark_tip')}
      onClick={(e) => { e.stopPropagation(); s.edit(d.projectId, `${t('deliv_unmark')}: ${d.title}`, (dd) => M.markDelivered(cfg, dd, d.id, false)); }}>{t('deliv_unmark_btn')}</button>
  );
}

/**
 * One deliverable on its own row in the outline: diamond, name (type to rename), any link it has, and one fact under it:
 * its date, or how late it is, or how much was reopened. Its progress waits for pointing; controls wait for pointing or focus,
 * except "Mark delivered" when it is due now (this week or late) or all its work is done.
 */
export function DeliverableRow({ id }: { id: string }) {
  const s = useStore();
  const { cfg, ds, t } = s;
  const d = ds.deliverable.get(id);
  if (!d) return null;
  const editable = s.canEdit(d.projectId);
  const st = delivState(s, d);
  const prog = deliverableProgress(cfg, d);
  const open = () => { const sp = itemSpec(s, d.id); if (sp) s.openDrill(sp); };
  const progText = prog.totalN ? fill(t('deliv_progress'), { done: prog.doneN, n: prog.totalN }) : t('deliv_no_micros');
  const { dueNow, allDone, noLink } = delivFlags(s, d);
  const stateNode = st.reopened
    ? <span style={{ color: st.color, fontWeight: 600 }}>{st.short ?? st.text}</span>
    : st.delivered
      ? <span style={{ color: noLink ? bandColor('amber', cfg) : st.color }}>{st.text}{noLink && ` · ${t('deliv_no_link_short')}`}</span>
      : <span><DatePhrase template={t('deliv_due')} date={d.baseline} editable={editable} onSave={(v) => s.edit(d.projectId, fill(t('deliv_moved_msg'), { name: d.title, date: short(v) }), (dd) => M.setDeliverableDate(s.cfg, dd, d.id, v, s.moveMode(d.projectId) === 'plan'))} />
          {st.late ? <span style={{ color: st.color }}> · {fill(t('deliv_late', st.late), { n: st.late })}</span> : null}
          {d.agreedDate && <span className="faint" title={fill(t('deliv_moved'), { date: short(d.agreedDate) })}> ↔</span>}</span>;
  const facts = pickFacts(cfg, 'deliverable', [
    { key: 'state', text: st.text + (noLink ? ` · ${t('deliv_no_link_short')}` : ''), node: stateNode },
    { key: 'progress', text: progText },
  ]);
  return (
    <div className="delivrow" data-planned={d.baseline} data-ready={allDone ? '1' : '0'}>
      <div className="row" style={{ gap: 6, flexWrap: 'nowrap', minWidth: 0 }}>
        <button className={`dia ${st.delivered ? 'done' : ''}`} title={s.t('open_row')} aria-label={`${s.level('deliverable').name}: ${d.title}`} onClick={open} />
        <span className="dnamewrap" title={d.title}>
          {editable ? <EditText className="dname" value={d.title} onSave={(x) => s.edit(d.projectId, `${s.level('deliverable').name}: ${x}`, (dd) => M.renameItem(dd, d.id, x))} /> : <b className="dname">{d.title}</b>}
        </span>
        <DeliverableLinks d={d} editable={editable} add={false} />
        {editable && <span className={dueNow || allDone ? '' : 'hov'}><MarkDelivered d={d} compact /></span>}
        {editable && <span className="hov"><RowMenu items={[
          { label: `× ${t('remove')}`, disabled: !M.canRemoveDeliverable(ds, d.id), title: M.canRemoveDeliverable(ds, d.id) ? undefined : t('remove_deliverable_blocked'),
            onClick: () => s.edit(d.projectId, `${t('remove')}: ${d.title}`, (dd) => M.removeDeliverable(cfg, dd, d.id)) },
        ]} /></span>}
      </div>
      <div className="small faint delivline2" title={[st.text, ...facts.hover].join(' · ')}>
        {facts.glance.map((f, i) => <Fragment key={f.key}>{i > 0 && ' · '}{(f.node as ReactNode) ?? f.text}</Fragment>)}
        {editable && st.delivered && <> · <Undeliver d={d} /></>}
        {editable && <span className="hov"><DeliverableLinks d={d} editable add showMarks={false} /></span>}
      </div>
    </div>
  );
}

/** "Deliverables: 2 of 4 delivered · next: Dashboards, 25 Dec" — opens the full list. */
export function DeliverablesLine({ projectId }: { projectId: string }) {
  const s = useStore();
  const { ds, t, cfg } = s;
  const p = ds.project.get(projectId);
  if (!p || !p.deliverables.length) return null;
  const delivered = p.deliverables.filter((d) => d.deliveredOn).length;
  const next = p.deliverables.filter((d) => !d.deliveredOn).sort((a, b) => a.baseline.localeCompare(b.baseline))[0];
  const noLink = noDeliverableLink(cfg, [p]).length;
  const reopened = p.deliverables.filter((d) => delivState(s, d).reopened > 0).length;
  const text = fill(t('deliverables_line'), { d: delivered, n: p.deliverables.length })
    + (next ? fill(t('deliverables_next'), { name: next.title, date: short(next.baseline) }) : '')
    + (noLink ? fill(t('deliverables_nolink'), { n: noLink }) : '');
  return (
    <button className="linkbtn small delivline" style={reopened ? { color: bandColor('amber', cfg) } : undefined} onClick={() => s.openDrill({ title: `${s.level('deliverable').plural} · ${p.name}`, body: <DeliverablesList projectId={p.id} /> })}>
      <span className="dia small" /> {text}{reopened > 0 && fill(t('deliverables_reopened', reopened), { n: reopened })}
    </button>
  );
}

/** The project's deliverables (or only the given ones, e.g. several sharing one diamond on the chart), one line each. */
export function DeliverablesList({ projectId, ids }: { projectId: string; ids?: string[] }) {
  const s = useStore();
  const p = s.ds.project.get(projectId);
  if (!p) return null;
  return (
    <div className="panelbody">
      {p.deliverables.filter((d) => !ids || ids.includes(d.id)).sort((a, b) => a.baseline.localeCompare(b.baseline)).map((d) => <DeliverableRow key={d.id} id={d.id} />)}
    </div>
  );
}

export { category };

/** A date that can be picked in place: click it, pick or type, then Enter or leave the box to save; Escape cancels.
 * A date outside the project's calendar is refused with a sentence saying why. */
export function DateEdit({ date, onSave, editable = true, fmt = short }: { date: string; onSave: (iso: string) => void; editable?: boolean; fmt?: (iso: string) => string }) {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  // Tasks by aplyd: opening the date opens the calendar at once (no second click on the small calendar mark).
  const pick = (el: HTMLInputElement | null) => { if (!el || el.dataset.picked) return; el.dataset.picked = '1'; try { el.showPicker?.(); } catch { /* the browser asks for a click first: the box is there to click */ } };
  if (!editable) return <>{fmt(date)}</>;
  if (!open) return <button className="linkbtn dateedit" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>{fmt(date)}</button>;
  const first = s.ds.weeks[0].start, last = s.ds.weeks[s.ds.weeks.length - 1].end;
  const save = (v: string) => {
    if (!v || v === date) { setOpen(false); setErr(''); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v < first || v > last) { setErr(fill(s.t('date_outside'), { first: short(first), last: short(last) })); return; }
    setOpen(false); setErr(''); onSave(v);
  };
  return (
    <span className="dateeditwrap" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <input ref={pick} type="date" autoFocus className="fieldbox dateinput" defaultValue={date} aria-label={date} min={first} max={last}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); setErr(''); } if (e.key === 'Enter') save(e.currentTarget.value); }}
        onBlur={(e) => save(e.currentTarget.value)} />
      {err && <span className="small" style={{ color: bandColor('amber', s.cfg) }}> {err}</span>}
    </span>
  );
}

/** A label such as "due {date}" with the date clickable. */
export function DatePhrase({ template, date, editable, onSave }: { template: string; date: string; editable: boolean; onSave: (iso: string) => void }) {
  const [before, after = ''] = template.split('{date}');
  return <>{before}<DateEdit date={date} editable={editable} onSave={onSave} />{after}</>;
}

/** Adding a deliverable: its name and its date on one line; the date is prefilled and can be changed before Enter. */
export function DeliverableAdder({ projectId, activityId, date, style, onClose }: { projectId: string; activityId: string; date: string; style: React.CSSProperties; onClose: () => void }) {
  const s = useStore();
  const [name, setName] = useState('');
  const [when, setWhen] = useState(date);
  const [err, setErr] = useState('');
  const first = s.ds.weeks[0].start, last = s.ds.weeks[s.ds.weeks.length - 1].end;
  const add = () => {
    if (!name.trim() || !when) return;
    if (when < first || when > last) { setErr(fill(s.t('date_outside'), { first: short(first), last: short(last) })); return; }
    s.edit(projectId, `${s.t('added')}: ${name}`, (dd) => M.placeDeliverable(s.cfg, dd, projectId, activityId, when, name));
    onClose();
  };
  return (
    <span className="pg-adder" style={style} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
        // Enter adds only from the boxes, never from the close button.
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') add();
      }}>
      <input autoFocus className="fieldbox" placeholder={s.t('new_deliverable')} value={name} onChange={(e) => setName(e.target.value)} style={{ width: 170 }} />
      <input type="date" className="fieldbox" value={when} min={first} max={last} onChange={(e) => setWhen(e.target.value)} aria-label={s.t('deliv_date')} />
      <button className="btn sm primary" disabled={!name.trim()} onClick={add}>{s.t('ok')}</button>
      <button className="btn sm ghost" onClick={onClose} aria-label={s.t('close_row')}>✕</button>
      {err && <span className="small" style={{ color: bandColor('amber', s.cfg) }}>{err}</span>}
    </span>
  );
}
