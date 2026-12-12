'use client';

import { useInTimeline } from './links';
import { microLocked, openWhenLocked, taskLocked } from '@/lib/timeline/lock';
import { useState, type ReactNode } from 'react';
import { DateEdit, MarkDelivered, Undeliver } from './deliverables';
import { HoursNum, TaskAddLine, TaskTickRow } from './fields';
import { MoreFold } from './fold';
import { fieldUsed, fieldsAt, valueOf } from '@/lib/timeline/fields';
import { band, carryCount, category, deliverableProgress, fill } from '@/lib/timeline/analysis';
import { diffDays, lastWorkingDay, long, range, short, workingDays } from '@/lib/timeline/dates';
import { M } from './store';
import { useStore, type DrillSpec } from './store';
import { InfoMark, measureExplain } from './drill';
import { AddLine, EditChoice, EditText } from './edit';
import { StatusChip, bandColor, cssVar } from './ui';

type S = ReturnType<typeof useStore>;

/** A workstream's weeks before a change, to say afterwards how a move stretched it. */
export function barBefore(s: S, m: { projectId: string; activityId?: string }) {
  const ws = s.ds.project.get(m.projectId)?.plan.items.find((i) => i.id === m.activityId);
  return ws && ws.start !== null && ws.end !== null ? { start: ws.start, end: ws.end } : null;
}
/**
 * The words after moving a micro achievement to a week, read once the move is made: with its workstream's new start or
 * end when the bar stretched to cover it (the new dates as they are, so a bar held further by other work says so).
 */
export function microMoveLabel(s: S, m: { title: string; projectId: string; activityId?: string }, week: number, before: { start: number; end: number } | null, clause = '') {
  const { ds, t } = s;
  const wk = short(ds.weeks[week].start);
  // "{name} moved to the week of {date}", then at most one short clause for a hold, then the stretch.
  const head = fill(t('moved_to_week'), { name: m.title, week: wk }) + (clause ? `, ${clause}` : '');
  const ws = ds.project.get(m.projectId)?.plan.items.find((i) => i.id === m.activityId);
  if (!before || !ws || ws.start === null || ws.end === null) return head;
  if (ws.start < before.start) return `${head} · ${fill(t('ws_now_starts'), { ws: ws.name, date: short(ds.weeks[ws.start].start) })}`;
  if (ws.end > before.end) return `${head} · ${fill(t('ws_now_ends'), { ws: ws.name, date: short(lastWorkingDay(ds.weeks[ws.end].start)) })}`;
  return head;
}

/** "A", "A and B", "A, B and C" — or "A, B, C and 4 more" past three names. */
export function listWords(t: (k: string) => string, names: string[], max = 3) {
  if (names.length > max) return fill(t('and_more'), { list: names.slice(0, max).join(', '), n: names.length - max });
  return names.length < 2 ? names.join('') : fill(t('and_last'), { list: names.slice(0, -1).join(', '), last: names[names.length - 1] });
}
/** What a workstream looked like before micro achievements are added to it (read by addedLabel after). */
export function addBefore(s: S, projectId: string, wsId: string) {
  const p = s.ds.project.get(projectId);
  return { projectId, wsId, bar: barBefore(s, { projectId, activityId: wsId }), deliverables: new Set((p?.deliverables ?? []).map((d) => d.id)) };
}
/**
 * THE words after adding micro achievements to a workstream (chart, side panel, Not in the plan yet), read once the
 * change is made: what was added; when the workstream had no deliverable, the one made to hold the work (named after
 * the workstream, renamed any time); when its bar stretched to cover the week, its new start or end.
 */
export function addedLabel(s: S, was: ReturnType<typeof addBefore>, names: string[], head?: string) {
  const { ds, t } = s;
  const p = ds.project.get(was.projectId);
  const ws = p?.plan.items.find((i) => i.id === was.wsId);
  const made = p?.deliverables.find((d) => d.activityId === was.wsId && !was.deliverables.has(d.id));
  const what = listWords(t, names);
  let out = made ? fill(t('ws_auto_deliverable'), { name: what, deliverable: made.title, date: short(made.baseline) }) : head ?? fill(t('added_msg'), { names: what });
  if (made && head) out = `${head} · ${fill(t('ws_auto_deliverable_short'), { deliverable: made.title, date: short(made.baseline) })}`;
  if (was.bar && ws && ws.start !== null && ws.end !== null) {
    if (ws.start < was.bar.start) out += ` · ${fill(t('ws_now_starts'), { ws: ws.name, date: short(ds.weeks[ws.start].start) })}`;
    else if (ws.end > was.bar.end) out += ` · ${fill(t('ws_now_ends'), { ws: ws.name, date: short(lastWorkingDay(ds.weeks[ws.end].start)) })}`;
  }
  return out;
}

// ───────────── opening things in place ─────────────

export function itemSpec(s: S, id: string): DrillSpec | null {
  const { ds } = s;
  // The name shows once, in the bar, and is renamed there; the panel's own trail says where it sits.
  if (ds.deliverable.has(id)) return { title: ds.deliverable.get(id)!.title, head: <ItemTitle id={id} />, ownTrail: true, body: <DeliverablePanel id={id} /> };
  if (ds.micro.has(id)) return { title: ds.micro.get(id)!.title, head: <ItemTitle id={id} />, ownTrail: true, body: <MicroPanel id={id} /> };
  if (ds.task.has(id)) return { title: ds.task.get(id)!.task.title, head: <ItemTitle id={id} />, ownTrail: true, body: <TaskPanel id={id} /> };
  return null;
}

/**
 * An item's name, said once: in the panel's bar (or a full page's title). Whoever may change it renames it there; a
 * locked one (done or dropped, by the one lock rule) reads as plain text.
 */
export function ItemTitle({ id }: { id: string }) {
  const s = useStore();
  const { ds, cfg } = s;
  const d = ds.deliverable.get(id); const m = ds.micro.get(id); const hit = ds.task.get(id);
  const pid = d?.projectId ?? m?.projectId ?? hit?.micro.projectId;
  if (!pid) return null;
  const name = d?.title ?? m?.title ?? hit!.task.title;
  const can = hit ? !s.role.readOnly && (s.canEdit(pid) || (s.role.scope === 'my_tasks' && hit.task.ownerId === s.viewer.id)) && !taskLocked(cfg, hit.task, hit.micro)
    : m ? s.canEdit(pid) && !microLocked(cfg, m) : s.canEdit(pid);
  const level = s.level(hit ? 'task' : m ? 'commitment' : 'deliverable').name;
  // A task is renamed on the task itself (its own route, as on List); the rest through the plan.
  if (hit) return can ? <EditText value={name} onSave={(x) => { if (x.trim() && x !== name) void s.taskCall('PATCH', `/api/tasks/${id}`, { title: x.trim(), expectedUpdatedAt: s.taskMeta(id)?.updatedAt }); }} /> : <>{name}</>;
  return can ? <EditText value={name} onSave={(x) => s.edit(pid, level, (dd) => M.renameItem(dd, id, x))} /> : <>{name}</>;
}

/** Opens an item in the side panel (or the next layer of it), keeping the list underneath. */
export function ItemLink({ id, children, className, title }: { id: string; children: ReactNode; className?: string; title?: string }) {
  const s = useStore();
  return (
    <button className={`linkbtn ${className ?? ''}`} title={title} onClick={(e) => {
      e.stopPropagation();
      const spec = itemSpec(s, id);
      if (!spec) return;
      s.touch(id);
      if (s.drillDepth) s.pushDrill(spec); else s.openDrill(spec);
    }}>{children}</button>
  );
}

function Section({ title, right, children }: { title: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="psec">
      <div className="psechead"><h3>{title}</h3>{right && <div className="right row">{right}</div>}</div>
      {children}
    </section>
  );
}

/** Add proof by pasting a link or dropping a file (kept by name in this mock-up). */
export function ProofAdder({ onSave, label }: { onSave: (v: string) => void; label: string }) {
  const s = useStore();
  const [over, setOver] = useState(false);
  return (
    <span className={`proofdrop ${over ? 'over' : ''}`} onClick={(e) => e.stopPropagation()}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onSave(`file:${f.name}`); }}>
      <EditText value="" placeholder={label} onSave={onSave} />
      <label className="btn sm ghost" title={s.t('attach_file')}>📎<input type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onSave(`file:${f.name}`); }} /></label>
    </span>
  );
}

/**
 * Two answers per micro achievement: Done (then proof) or Postpone. No reasons are asked. Proof follows its field
 * record: required holds the step until answered, optional can be skipped, not used hides it. Dropped work says
 * "Dropped" with Reopen only.
 */
export function OutcomeButtons({ microId, week }: { microId: string; week: number }) {
  const s = useStore();
  const { cfg, t } = s;
  const [ask, setAsk] = useState<null | 'proof' | 'opentasks'>(null);
  const [skipProof, setSkipProof] = useState(false);
  const [changing, setChanging] = useState(false);
  const m = s.ds.micro.get(microId);
  if (!m) return null;
  const p = s.ds.project.get(m.projectId);
  const mayEdit = s.canEdit(m.projectId);
  const proofF = fieldsAt(cfg, p, 'commitment', 'done').find((f) => f.builtin === 'proof');
  const c = m.commitments.find((x) => x.week === week);
  // Dropped work reads "Dropped ↺ Reopen" and nothing else, whatever this week's answer was (postponed before, say).
  const dropped = c?.outcome === 'dropped' || category(cfg, 'commitment', m.status) === 'dropped';
  const postponed = !dropped && M.isPostponed(m, c);
  // A week marked "not done" without a later promise is not an answer: it stays open (and late), with Done and Postpone.
  const answered = dropped || (!!c && (c.outcome === 'achieved' || postponed));
  const openTasks = m.tasks.filter((k) => category(cfg, 'task', k.status) !== 'done');
  // A task whose required "when done" field is empty cannot be ticked by the bulk tick; it is ticked on its own row.
  const needAnswers = openTasks.some((k) => fieldsAt(cfg, p, 'task', 'done').some((f) => f.rule === 'required' && valueOf(f, k) === undefined));
  const note = (label: string) => <span style={{ color: bandColor('amber', cfg) }}>{t('required_note').replace('{field}', label)}</span>;
  // The bottom message says what happened, in the pattern of the move messages: "X done", "X postponed to the week of …",
  // or, when the same answer is tapped again to clear it, "X back to promised". Read once the change is made.
  const record = (choice: 'achieved' | 'postpone', _label: string, proof?: string) => {
    setChanging(false);
    const clearing = (choice === 'achieved' && c?.outcome === 'achieved') || (choice === 'postpone' && postponed);
    s.edit(m.projectId, () => {
      if (clearing) return fill(t('answer_cleared_msg'), { name: m.title });
      if (choice === 'achieved') return fill(t('done_msg'), { name: m.title });
      const now = s.ds.micro.get(microId); const open = now?.commitments.find((x) => x.outcome === 'pending');
      return fill(t('postponed_msg'), { name: m.title, week: short(s.ds.weeks[open?.week ?? week + 1]?.start ?? '') });
    }, (d) => M.setOutcome(cfg, d, microId, week, choice, proof));
  };
  // Done: first the open tasks, then proof if it is required.
  const doDone = (tasksChecked = false) => {
    if (!tasksChecked && openTasks.length) { setAsk('opentasks'); return; }
    if (proofF?.rule === 'required' && !m.evidence?.url) { setAsk('proof'); return; }
    setAsk(null);
    record('achieved', t('mark_achieved'));
  };
  const tap = (choice: 'achieved' | 'postpone', label: string, on: boolean, color: string) => (
    <button className={`tap ${on ? 'on' : ''}`} style={cssVar(color)} aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        setAsk(null);
        // Tapping the same choice again clears it.
        if (on) { record(choice, label); return; }
        if (choice === 'achieved') { doDone(); return; }
        record(choice, label);
      }}>
      {label}
    </button>
  );
  // Postponed to the week of its next promise (never a week that is over).
  const nextWeek = postponed ? m.commitments.filter((x) => x.week > week).map((x) => x.week).sort((a, b) => a - b)[0] : undefined;
  const answer = postponed ? fill(t('answer_postponed'), { date: short(s.ds.weeks[nextWeek ?? week + 1]?.start ?? '') }) : dropped ? t('answer_dropped') : t('answer_done');
  const answerColor = c?.outcome === 'achieved' ? bandColor('green', cfg) : postponed ? bandColor('amber', cfg) : bandColor('nodata', cfg);
  // All its tasks ticked: offer Done, whatever its answer short of done (postponed work too). Not automatic.
  const offerDone = mayEdit && !ask && (!answered || postponed) && c?.outcome !== 'achieved' && m.tasks.length > 0 && !openTasks.length
    && !(m.reopened && m.tasks.length <= (m.reopened.tasks ?? m.tasks.length));
  return (
    <div className="outcome">
      {!mayEdit
        ? (answered ? <span className={`chip answer ${c?.outcome === 'achieved' ? 'good' : ''}`} style={cssVar(answerColor)}>{answer}</span> : <StatusChip role="commitment" k={m.status} />)
        : answered && !changing
        ? <span className="row" style={{ gap: 6 }}>
            {/* A done item says nothing on the plan until pointed at: its green block already says it. "change" waits for pointing. */}
            <span className={`chip answer ${c?.outcome === 'achieved' ? 'good' : ''}`} style={cssVar(answerColor)}>{answer}</span>
            {/* Done and Dropped are locked: the one way back is Reopen (never a status flip). Postpone can still be changed. */}
            {c?.outcome === 'achieved'
              ? <button className="linkbtn small faint chg reopenbtn hov" onClick={(e) => { e.stopPropagation(); s.edit(m.projectId, `${t('reopen')}: ${m.title}`, (d) => M.reopenMicro(cfg, d, microId)); }}>↺ {t('reopen')}</button>
              : dropped
              ? <button className="linkbtn small faint chg reopenbtn" onClick={(e) => { e.stopPropagation(); s.edit(m.projectId, `${t('reopen')}: ${m.title}`, (d) => M.undropMicro(cfg, d, microId)); }}>↺ {t('reopen')}</button>
              : <button className="linkbtn small faint chg hov" onClick={(e) => { e.stopPropagation(); setChanging(true); }}>{t('change')}</button>}
          </span>
        : <span className="taps" onKeyDown={(e) => { if (e.key === 'Escape' && changing) { e.stopPropagation(); setChanging(false); setAsk(null); } }}>
            {tap('achieved', t('mark_achieved'), c?.outcome === 'achieved', bandColor('green', cfg))}
            {tap('postpone', t('postpone'), postponed, bandColor('amber', cfg))}
            {changing && <button className="linkbtn small faint" onClick={(e) => { e.stopPropagation(); setChanging(false); setAsk(null); }}>{t('cancel')}</button>}
          </span>}
      {offerDone && (
        <div className="small row wrap" style={{ marginTop: 4, gap: 6 }}>
          <span className="muted">{fill(t('all_tasks_done', m.tasks.length), { n: m.tasks.length })}</span>
          <button className="btn sm" onClick={(e) => { e.stopPropagation(); doDone(true); }}>{t('mark_it_done')}</button>
        </div>
      )}
      {ask === 'opentasks' && (
        <div className="small row wrap" style={{ marginTop: 4, gap: 6 }} onClick={(e) => e.stopPropagation()}>
          <span style={{ color: bandColor('amber', cfg) }}>{fill(t('open_tasks_q', openTasks.length), { n: openTasks.length })}</span>
          {needAnswers
            ? <span className="muted">{t('open_tasks_need_answers')}</span>
            : <button className="btn sm primary" onClick={() => doDone(true)}>{t('tick_and_done')}</button>}
          <button className="linkbtn small" onClick={() => setAsk(null)}>{t('go_back')}</button>
        </div>
      )}
      {ask === 'proof' && proofF && (
        <div className="small row wrap" style={{ marginTop: 4 }}>
          <ProofAdder label={proofF.question ?? proofF.label} onSave={(v) => { setAsk(null); record('achieved', t('mark_achieved'), v); }} />
          {note(proofF.label)}
        </div>
      )}
      {mayEdit && c?.outcome === 'achieved' && !m.evidence?.url && proofF && !skipProof && (
        // Empty proof says nothing: "+ proof" waits for pointing, unless proof is required.
        <div className={`small row wrap noproof ${proofF.rule === 'required' ? '' : 'hov'}`} style={{ marginTop: 4 }} title={t('add_proof')}>
          {proofF.rule === 'required' && <span style={{ color: bandColor('amber', cfg) }}>{t('done_no_proof')}</span>}
          <ProofAdder label={t('add_proof_short')} onSave={(v) => s.edit(m.projectId, `${t('evidence')}: ${m.title}`, (d) => M.setProof(d, m.id, v))} />
          {proofF.rule !== 'required' && <button className="linkbtn small" onClick={() => setSkipProof(true)}>{t('skip')}</button>}
        </div>
      )}
    </div>
  );
}

// ───────────── items waiting on someone ─────────────

// ───────────── project ─────────────

// ───────────── deliverable ─────────────

/** Days late coloured by the one rule the rows and labels use: plain under the warning limit, then the band's colour. */
export function slipColor(cfg: ReturnType<typeof useStore>['cfg'], late: number): string | undefined {
  const def = cfg.signals.find((x) => x.kind === 'deliverable_slip');
  const b = def ? band(def, late) : 'none';
  return b === 'red' || b === 'amber' ? bandColor(b, cfg) : undefined;
}

/** The words after a deliverable's date changes (as the chart says them): once its date is fixed, against the plan. */
function delivDateWords(s: ReturnType<typeof useStore>, id: string, to: string) {
  const d = s.ds.deliverable.get(id);
  if (!d) return '';
  const p = s.ds.project.get(d.projectId);
  const fixed = !!p && M.deliverableFixed(s.cfg, s.ds, d) && s.moveMode(p.id) !== 'plan';
  const n = Math.round(diffDays(to, d.agreedDate ?? d.baseline) / 7);
  const shift = fill(s.t(n > 0 ? 'shift_later' : 'shift_earlier', Math.abs(n)), { n: Math.abs(n) });
  return fixed && n ? fill(s.t('deliv_moved_planned_msg'), { name: d.title, date: short(to), shift }) : fill(s.t('deliv_moved_msg'), { name: d.title, date: short(to) });
}

export function DeliverablePanel({ id, full }: { id: string; full?: boolean }) {
  const s = useStore();
  const { ds, an, cfg, t } = s;
  const inTimeline = useInTimeline();
  const d = ds.deliverable.get(id);
  if (!d) return <div className="empty">—</div>;
  const p = ds.project.get(d.projectId)!;
  const e = an.expected.get(d.id);
  const prog = deliverableProgress(cfg, d);
  const editable = s.canEdit(p.id);
  return (
    <div className="panelbody">
      <div className="row wrap">
        <StatusChip role="deliverable" k={d.status} />
        <Undeliver d={d} />
        <span className="small muted">{s.level('deliverable').name} · <ItemLink id={p.id}>{p.name}</ItemLink></span>
      </div>
      <dl className="kv">
        {/* Tasks by aplyd: the planned date can be changed here too, with the calendar, as on the chart (same rule, same words). */}
        <dt>{t('baseline')}</dt>
        <dd>
          <DateEdit date={d.baseline} fmt={long} editable={editable && !d.deliveredOn} onSave={(v) => s.edit(p.id, delivDateWords(s, d.id, v), (dd) => M.setDeliverableDate(cfg, dd, d.id, v, s.moveMode(p.id) === 'plan'))} />
          {!d.deliveredOn && d.agreedDate && <span className="small faint"> · {fill(t('deliv_moved'), { date: short(d.agreedDate) })}</span>}
        </dd>
        {/* Delivered: the date it was delivered on, said so; not delivered: the expected date, with how it is worked out. */}
        {/* On the timeline, facts only: the planned date and the delivered-on date, never an expected date. */}
        {d.deliveredOn
          ? <><dt>{t('delivered_on')}</dt><dd>✓ {long(d.deliveredOn)}</dd></>
          : inTimeline ? null : <><dt>{t('forecast')} <InfoMark explain={measureExplain(s, 'expected_date', { remaining: e?.remaining ?? 0, pace: e ? e.pace.toFixed(1) : '0' })} /></dt>
              <dd>{e?.date ? long(e.date) : t('no_pace')}</dd></>}
        {/* Days late only when there are some: on time says nothing. */}
        {!d.deliveredOn && (e?.late ?? 0) > 0 && <><dt>{t('slip')}</dt><dd><b className="slipfig" style={{ color: slipColor(cfg, e?.late ?? 0) }}>{e?.late ?? 0}</b> {t('working_days', e?.late ?? 0)}</dd></>}
        <dt>{t('progress')} <InfoMark explain={measureExplain(s, 'progress', { num: prog.done, den: prog.total })} /></dt>
        <dd>{prog.totalN ? fill(t('deliv_progress'), { done: prog.doneN, n: prog.totalN }) : t('deliv_no_micros')}</dd>
        <dt>{t('owner')}</dt>
        <dd>{editable ? <EditChoice label={t('owner')} value={d.ownerId} options={p.members.map((x) => ({ value: x.personId, label: s.person(x.personId) }))} onSave={(x) => s.edit(p.id, t('owner'), (dd) => M.setDeliverableOwner(dd, d.id, x))} /> : s.person(d.ownerId)}</dd>
        {cfg.fields.filter((f) => f.level === 'deliverable' && f.builtin === 'links' && fieldUsed(cfg, p, f.key)).map((f) => (
          <span key={f.key} style={{ display: 'contents' }}>
            <dt>{f.label}</dt>
            <dd>
              {(d.links ?? []).map((l, i) => (
                <div key={i} className="row small" style={{ gap: 6 }}>
                  <a href={l.url.startsWith('file:') ? undefined : l.url} target="_blank" rel="noreferrer">🔗 {l.label}</a>
                  {editable && <button className="linkbtn small faint" onClick={() => s.edit(p.id, `${f.label}: ${d.title}`, (dd) => M.removeDeliverableLink(dd, d.id, i))}>×</button>}
                </div>
              ))}
              {editable && <ProofAdder label={t('add_link')} onSave={(v) => s.edit(p.id, `${f.label}: ${d.title}`, (dd) => M.addDeliverableLink(dd, d.id, v))} />}
            </dd>
          </span>
        ))}
        {cfg.fields.filter((f) => f.level === 'deliverable' && !f.builtin && fieldUsed(cfg, p, f.key)).map((f) => (
          <span key={f.key} style={{ display: 'contents' }}>
            <dt>{f.label}</dt>
            <dd>{editable ? <EditText value={String(d.values?.[f.key] ?? '')} placeholder="—" onSave={(x) => s.edit(p.id, `${f.label}: ${d.title}`, (dd) => M.setDeliverableValue(dd, d.id, f.key, x))} /> : String(d.values?.[f.key] ?? '—')}</dd>
          </span>
        ))}
      </dl>
      {editable && <div style={{ margin: '4px 0 10px' }}><MarkDelivered d={d} /></div>}
      {(editable || (e && !d.deliveredOn) || Math.round((prog.doneN / Math.max(1, prog.totalN)) * 100) !== Math.round(prog.share * 100)) && (
        <MoreFold name="deliverable">
          <dl className="kv">
            {/* Plain words: what is left, and about how many get finished a week (the (i) says how that is worked out). */}
            {e && !d.deliveredOn && <><dt>{t('still_to_do_head')}</dt><dd>{Math.round(e.remaining * 10) / 10} {s.level('commitment').plural.toLowerCase()} · {fill(t('pace_plain'), { n: e.pace >= 1 ? Math.round(e.pace) : Math.round(e.pace * 10) / 10 })}{' '}
              <InfoMark explain={{ meaning: t('pace_meaning'), method: fill(t('pace_method'), { weeks: 4, pace: e.pace.toFixed(1) }) }} /></dd></>}
            {Math.round((prog.doneN / Math.max(1, prog.totalN)) * 100) !== Math.round(prog.share * 100) && <><dt>{t('weight')}</dt><dd>{fill(t('deliv_share'), { pct: Math.round(prog.share * 100) })}</dd></>}
          </dl>
          {editable && (
            <div style={{ marginTop: 10 }}>
              <button className="btn sm" disabled={!M.canRemoveDeliverable(ds, d.id)} title={M.canRemoveDeliverable(ds, d.id) ? undefined : t('remove_deliverable_blocked')} onClick={() => { s.edit(p.id, `${t('remove')}: ${d.title}`, (dd) => M.removeDeliverable(cfg, dd, d.id)); s.backDrill(); }}>× {t('remove')}</button>
            </div>
          )}
        </MoreFold>
      )}
      <Section title={s.level('commitment').plural}>
        <div className="weeklist">
          {/* Name and status; the week and its share wait for pointing. */}
          {d.micros.map((m) => (
            <div key={m.id} className="wrow" title={`${s.person(m.ownerId)} · ${t('target_week')} ${short(ds.weeks[m.targetWeek]?.start)} · ${t('weight')}: ${m.weight}`}>
              <div className="wmain">
                <ItemLink id={m.id} className="title">{m.title}</ItemLink>
              </div>
              <StatusChip role="commitment" k={m.status} />
            </div>
          ))}
        </div>
        {/* Tasks by aplyd: added on this deliverable's workstream (its bar stretches to cover it, as on the chart), counting toward this deliverable. */}
        {editable && d.activityId && <AddLine placeholder={t('add_micro')} onAdd={(rows) => { const bar = p.plan.items.find((x) => x.id === d.activityId); const addWeek = bar && bar.start !== null && bar.start > ds.current ? bar.start : ds.current; const was = addBefore(s, p.id, d.activityId!); s.edit(p.id, () => addedLabel(s, was, rows.map((r) => r[0])), (dd) => {
          for (const r of rows) {
            const pp = dd.project.get(p.id); if (!pp) return;
            const had = new Set(pp.deliverables.flatMap((x) => x.micros).map((m) => m.id));
            M.addMicroInCell(cfg, dd, p.id, d.activityId!, addWeek, r[0], r[1]);
            const made = pp.deliverables.flatMap((x) => x.micros).find((m) => !had.has(m.id));
            if (made && made.deliverableId !== d.id) M.setMicroDeliverable(dd, made.id, d.id);
          }
        }); }} />}
      </Section>
    </div>
  );
}

// ───────────── micro achievement ─────────────

export function MicroPanel({ id, full }: { id: string; full?: boolean }) {
  const s = useStore();
  const { ds, cfg, t, person } = s;
  const inTimeline = useInTimeline();
  const m = ds.micro.get(id);
  if (!m) return <div className="empty">—</div>;
  const p = ds.project.get(m.projectId)!;
  const d = ds.deliverable.get(m.deliverableId)!;
  const editable = s.canEdit(p.id);
  // One lock rule: done or dropped work is locked; only Reopen, proof and comments stay open (settings: lockRules).
  const locked = microLocked(cfg, m);
  const can = editable && !locked;
  const cat = category(cfg, 'commitment', m.status);
  const draft = cat === 'draft' && !m.commitments.length;
  const open = [...m.commitments].reverse().find((c) => c.outcome === 'pending');
  const carries = carryCount(m, ds.current + 2);
  // The latest week it was promised for, up to this week: its answer can always be given or changed.
  const answerWeek = [...m.commitments].filter((c) => c.week <= ds.current).map((c) => c.week).pop() ?? null;
  const owners = p.members.map((x) => ({ value: x.personId, label: person(x.personId) }));
  const outcomeColor = (o: string) => bandColor(o === 'achieved' ? 'green' : o === 'postponed' ? 'amber' : 'nodata', cfg);
  const waiting = p.blockers.filter((b) => b.itemId === m.id && !b.resolvedOn);
  const ws = p.plan.items.find((i) => i.id === m.activityId);
  const wsDels = p.deliverables.filter((x) => x.activityId === m.activityId && x.activityId);
  // Planned week: this week onward; inside the workstream's bar when settings say a move stops at its edge, else a week
  // outside it stretches the bar (lockRules.outsideBar).
  const inside = (cfg.lockRules?.outsideBar ?? 'stretch') === 'refuse';
  const lo = Math.max(ds.current, inside && ws?.start != null ? ws.start : ds.current);
  const hi = inside && ws?.end != null ? ws.end : Math.min(ds.weeks.length - 1, Math.max(ds.current + cfg.cadence.horizonWeeks, ws?.end ?? 0));
  const weekOpts = Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i).map((w) => ({ value: String(w), label: range(ds.weeks[w].start, ds.weeks[w].end) }));
  const curWeek = open?.week ?? m.targetWeek;
  if (!weekOpts.some((o) => o.value === String(curWeek)) && ds.weeks[curWeek]) weekOpts.unshift({ value: String(curWeek), label: range(ds.weeks[curWeek].start, ds.weeks[curWeek].end) });
  const reopen = () => s.edit(p.id, `${t('reopen')}: ${m.title}`, (dd) => (cat === 'dropped' ? M.undropMicro(cfg, dd, m.id) : M.reopenMicro(cfg, dd, m.id)));
  return (
    <div className="panelbody">
      <div className="row wrap">
        <StatusChip role="commitment" k={m.status} />
        <span className="small muted"><ItemLink id={p.id}>{p.name}</ItemLink> › <ItemLink id={d.id}>{d.title}</ItemLink></span>
      </div>
      {/* Locked: one line at the top says so, with the one way back. */}
      {locked && <div className="lockline small">{t(cat === 'dropped' ? 'dropped_line' : 'locked_line')}{editable && openWhenLocked(cfg, 'micro', 'reopen') && <> · <button className="linkbtn small reopenbtn" onClick={reopen}>↺ {t('reopen')}</button></>}</div>}
      {!locked && answerWeek !== null && <div style={{ margin: '6px 0 10px' }}><span className="small muted">{answerWeek === ds.current ? t('this_week') : range(ds.weeks[answerWeek].start, ds.weeks[answerWeek].end)}: </span><OutcomeButtons microId={m.id} week={answerWeek} /></div>}
      <dl className="kv">
        <dt>{t('done_means')}</dt><dd style={{ fontWeight: 550 }}>{can ? <EditText value={m.doneMeans} placeholder="—" onSave={(x) => s.edit(p.id, t('done_means'), (dd) => M.setDoneMeans(dd, m.id, x))} /> : (m.doneMeans || '—')}</dd>
        <dt>{t('owner')}</dt><dd>{can ? <EditChoice label={t('owner')} value={m.ownerId} options={owners.some((o) => o.value === m.ownerId) ? owners : [...owners, { value: m.ownerId, label: person(m.ownerId) }]} onSave={(x) => s.edit(p.id, t('owner'), (dd) => M.setOwner(dd, m.id, x))} /> : person(m.ownerId)}</dd>
        <dt>{t('planned_week')}</dt><dd>{can
          ? <EditChoice label={t('planned_week')} value={String(curWeek)} options={weekOpts}
              onSave={(x) => { const b0 = barBefore(s, m); s.edit(p.id, () => microMoveLabel(s, m, Number(x), b0), (dd) => M.moveMicroWeekStretch(cfg, dd, m.id, Number(x), s.moveMode(p.id))); }} />
          : ds.weeks[curWeek] ? range(ds.weeks[curWeek].start, ds.weeks[curWeek].end) : '—'}</dd>
        {wsDels.length > 1 && <><dt>{t('counts_toward_label')}</dt><dd>{can
          ? <EditChoice label={t('counts_toward_label')} value={m.deliverableId} options={wsDels.map((x) => ({ value: x.id, label: x.title }))} onSave={(x) => s.edit(p.id, `${m.title}: ${t('counts_toward')}`, (dd) => M.setMicroDeliverable(dd, m.id, x))} />
          : d.title}</dd></>}
        {m.reopened && cat !== 'done' && <><dt>{t('reopened_word')}</dt><dd style={{ color: bandColor('amber', cfg) }}>{fill(t('reopened_mark'), { week: short(ds.weeks[m.reopened.week].start), on: short(m.reopened.on) })}</dd></>}
        {waiting.map((b) => <span key={b.id} style={{ display: 'contents' }}><dt>{t('blocker_needs')}</dt><dd style={{ color: bandColor('amber', cfg) }}>{fill(t('waiting_on_word'), { name: b.needs })}</dd></span>)}
        {carries > 0 && <><dt>{t('carry_overs')}</dt><dd style={{ color: carries >= cfg.sizing.carryFlagAt ? bandColor('red', cfg) : bandColor('amber', cfg) }}>{carries}{t('carried_times')}</dd></>}
        {/* Proof is open at any time (done or not): add it, or replace it. */}
        <dt>{t('evidence')}</dt><dd className="small">
          {m.evidence?.url && <a href={m.evidence.url} target="_blank" rel="noreferrer">{m.evidence.label || m.evidence.url} ↗</a>}
          {editable && openWhenLocked(cfg, 'micro', 'proof') && <>{m.evidence?.url && ' · '}<ProofAdder label={m.evidence?.url ? t('change') : t('add_proof_short')} onSave={(x) => s.edit(p.id, t('evidence'), (dd) => M.setProof(dd, m.id, x))} /></>}
          {!m.evidence?.url && !editable && '—'}
        </dd>
      </dl>
      <Section title={s.level('task').plural}>
        <div className="weeklist">
          {m.tasks.map((k) => {
            const blocked = k.blockedSince ? `${t('blocked_task')} ${diffDays(ds.today, k.blockedSince)} ${t('days', diffDays(ds.today, k.blockedSince))}` : '';
            return (
              <div key={k.id} className="wrow" title={`${t('due')} ${short(k.dueDate)}${blocked ? ` · ${blocked}` : ''}`}>
                <div className="wmain">
                  <TaskTickRow taskId={k.id} />
                  {blocked && <div className="small" style={{ marginLeft: 22, color: bandColor('amber', cfg) }}>{blocked}</div>}
                </div>
              </div>
            );
          })}
        </div>
        {!locked && (editable || (s.role.scope === 'my_tasks' && !s.role.readOnly)) && <TaskAddLine microId={m.id} ownerId={s.role.scope === 'my_tasks' ? s.viewer.id : undefined} />}
      </Section>
      {/* Remove (draft) or Drop (promised), as in the row's ⋯. Postpone is the answer at the top only (never twice). */}
      {can && (
        <div className="row wrap" style={{ gap: 8, margin: '6px 0 10px' }}>
          {draft
            ? <button className="btn sm" onClick={() => { s.edit(p.id, `${t('remove')}: ${m.title}`, (dd) => M.removeMicro(cfg, dd, m.id)); s.backDrill(); }}>× {t('remove')}</button>
            : <button className="btn sm" title={t('drop_tip')} onClick={() => s.edit(p.id, fill(t('dropped_msg'), { name: m.title }), (dd) => M.dropMicro(cfg, dd, m.id))}>× {t('drop')}</button>}
        </div>
      )}
      <MoreFold name="micro">
        <dl className="kv">
          {/* Its share of the deliverable is a plain fact: nothing on the timeline changes it. */}
          <dt>{t('weight')}</dt><dd>{m.weight} {t('of')} {d.micros.reduce((a, x) => a + x.weight, 0)}</dd>
          {!inTimeline && <><dt>{t('hours_btn')}</dt><dd>{m.tasks.length ? <HoursNum tasks={m.tasks} project={p} title={m.title} /> : <span className="faint">—</span>}</dd></>}
        </dl>
        <Section title={t('commitment_history')}>
          <div className="pills">
            {/* Two answers only: a week left behind by any later promise reads Postponed (a later drop or done does not
                change it); an open one reads Promised. */}
            {m.commitments.map((c) => {
              const o = c.outcome === 'missed' ? (m.commitments.some((x) => x.week > c.week) ? 'postponed' : 'promised') : c.outcome === 'pending' ? 'promised' : c.outcome;
              return (
                <span key={c.week} className="chip" style={cssVar(outcomeColor(o))}>
                  {range(ds.weeks[c.week].start, ds.weeks[c.week].end)} · {t(`outcome_${o}`)}
                </span>
              );
            })}
            {!m.commitments.length && <span className="faint small">—</span>}
          </div>
        </Section>
      </MoreFold>
    </div>
  );
}

// ───────────── task ─────────────

export function TaskPanel({ id }: { id: string }) {
  const s = useStore();
  const { ds, cfg, t, person } = s;
  const hit = ds.task.get(id);
  if (!hit) return <div className="empty">—</div>;
  const { task: k, micro: m } = hit;
  const p = ds.project.get(m.projectId)!;
  // One lock rule: a done task, or any task under a done or dropped micro achievement, is locked; the tick (to undo) and
  // hours taken stay open on a done task under an open micro achievement (settings: lockRules).
  const mLocked = microLocked(cfg, m);
  const locked = taskLocked(cfg, k, m);
  const mayEdit = !s.role.readOnly && (s.canEdit(p.id) || (s.role.scope === 'my_tasks' && k.ownerId === s.viewer.id));
  const can = mayEdit && !locked;
  const done = category(cfg, 'task', k.status) === 'done';
  const owners = p.members.map((x) => ({ value: x.personId, label: person(x.personId) }));
  // Due day: a working day (from settings) it may sit on (M.taskDays): its micro achievement's week, or once postponed
  // anywhere from the week it was first promised for to the week it is in now; never a day already past.
  const days = M.taskDays(ds, m).map((d2) => ({ value: d2, label: long(d2) }));
  if (!days.some((d2) => d2.value === k.dueDate)) days.unshift({ value: k.dueDate, label: long(k.dueDate) });
  // Lateness in the row's words.
  const lateDays = !done ? Math.max(0, workingDays(ds.today, k.dueDate)) : k.doneOn ? Math.max(0, workingDays(k.doneOn, k.dueDate)) : 0;
  const lateText = !lateDays ? '' : done ? t(lateDays === 1 ? 'task_done_late_one' : 'task_done_late').replace('{n}', String(lateDays)) : `${lateDays} ${lateDays === 1 ? t('day_late_word') : t('days_late_word')}`;
  return (
    <div className="panelbody">
      <div className="small muted"><ItemLink id={p.id}>{p.name}</ItemLink> › <ItemLink id={m.deliverableId}>{ds.deliverable.get(m.deliverableId)?.title}</ItemLink> › <ItemLink id={m.id}>{m.title}</ItemLink></div>
      {locked && <div className="lockline small">{t(mLocked ? 'locked_line' : 'task_locked_line')}</div>}
      {/* Its tick (the name is not repeated): the same questions wherever it is pressed. */}
      <div style={{ marginBottom: 10 }}><TaskTickRow taskId={k.id} showOwner={false} hideName /></div>
      <dl className="kv">
        <dt>{t('task_owner')}</dt><dd>{can ? <EditChoice label={t('task_owner')} value={k.ownerId} options={owners.some((o) => o.value === k.ownerId) ? owners : [...owners, { value: k.ownerId, label: person(k.ownerId) }]} onSave={(x) => { void s.taskCall('POST', `/api/tasks/${k.id}/assign`, { assigneeId: x, expectedUpdatedAt: s.taskMeta(k.id)?.updatedAt }); }} /> : person(k.ownerId)}</dd>
        <dt>{t('task_due_day')}</dt><dd>{can
          ? <EditChoice label={t('task_due_day')} value={k.dueDate} options={days} onSave={(x) => s.edit(p.id, fill(t('now_due'), { name: k.title, date: short(x) }), (dd) => M.setTaskDue(dd, k.id, x))} />
          : long(k.dueDate)}{lateText && <span style={!done ? { color: slipColor(cfg, lateDays) ?? bandColor('amber', cfg), fontWeight: 600 } : { color: 'var(--text-3)' }}> · {lateText}</span>}</dd>
        {k.doneOn && <><dt>{t('done_on_word')}</dt><dd>{long(k.doneOn)}</dd></>}
        {cfg.fields.filter((f) => f.level === 'task' && !f.builtin && fieldUsed(cfg, p, f.key)).map((f) => {
          const open = mayEdit && !mLocked && (!locked || (f.ask === 'done' && openWhenLocked(cfg, 'task', 'hours_taken')));
          return (
            <span key={f.key} style={{ display: 'contents' }}>
              <dt>{f.label}</dt>
              <dd>{open
                ? <EditText value={valueOf(f, k) !== undefined ? String(valueOf(f, k)) : ''} placeholder="—"
                    onSave={(x) => s.edit(p.id, `${k.title}: ${f.label}`, (dd) => M.setTaskValue(dd, k.id, f.key, f.type === 'hours' ? (x.trim() ? Number(x.replace(/[^\d.]/g, '')) : undefined) : x))} />
                : (valueOf(f, k) ?? '—')}</dd>
            </span>
          );
        })}
      </dl>
      <div className="row wrap" style={{ gap: 8 }}>
        {can && s.canEdit(p.id) && <button className="btn sm" onClick={() => { void s.taskCall('DELETE', `/api/tasks/${k.id}`); s.backDrill(); }}>× {t('remove')}</button>}
        {/* Everything else about the task (description, approver, subtasks, comments) is on the task itself. */}
        <button className="btn sm" onClick={() => { s.openDrill(null); s.openTask(k.id); }}>{t('open_task_full')}</button>
      </div>
    </div>
  );
}
