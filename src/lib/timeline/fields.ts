import type { Config, FieldDef, FieldMoment, FieldRule, LevelRole } from './types';
import { category } from './analysis';
import type { Dataset, Micro, Project, Task } from './model';

// Which fields an item asks for, and when. Everything comes from the field records in the configuration;
// a project may choose differently for itself unless a row is locked.

export type Effective = { rule: FieldRule; ask: FieldMoment; overridden: boolean };

export function fieldRule(cfg: Config, p: Project | undefined, f: FieldDef): Effective {
  const base: Effective = { rule: f.rule ?? 'optional', ask: f.ask ?? 'add', overridden: false };
  if (f.fixed) return { rule: 'required', ask: base.ask, overridden: false };
  const o = p?.fieldRules?.[f.key];
  if (!o) return base;
  return { rule: o.rule ?? base.rule, ask: o.ask ?? base.ask, overridden: (o.rule !== undefined && o.rule !== base.rule) || (o.ask !== undefined && o.ask !== base.ask) };
}

/** Fields of a level asked at a moment on a project, leaving out the ones not used. Names and weeks are left out: they are always asked. */
export function fieldsAt(cfg: Config, p: Project | undefined, level: LevelRole | string, moment: FieldMoment): (FieldDef & Effective)[] {
  return cfg.fields
    .filter((f) => f.level === level && !f.fixed)
    .map((f) => ({ ...f, ...fieldRule(cfg, p, f) }))
    .filter((f) => f.rule !== 'unused' && f.ask === moment);
}

export function fieldUsed(cfg: Config, p: Project | undefined, key: string) {
  const f = cfg.fields.find((x) => x.key === key);
  return !!f && fieldRule(cfg, p, f).rule !== 'unused';
}

/** Read a field's value from an item, wherever it is kept. */
export function valueOf(f: FieldDef, item: Task | Micro): number | string | undefined {
  if (f.builtin === 'owner') return item.ownerId || undefined;
  if (f.builtin === 'name') return item.title || undefined;
  if (f.builtin === 'proof') return 'evidence' in item ? item.evidence?.url || undefined : (item as Task).proof || undefined;
  const v = item.values?.[f.key];
  return v === '' ? undefined : v;
}

/** "Write test cases 4h" → title and the values typed at the end of the line. */
export function parseLine(fields: FieldDef[], text: string): { title: string; values: Record<string, number | string> } {
  let title = text.trim();
  const values: Record<string, number | string> = {};
  for (const f of fields) {
    if (!f.suffix) continue;
    const m = title.match(new RegExp(f.suffix, 'i'));
    if (m) { values[f.key] = Number(m[1]); title = title.slice(0, m.index).trim(); }
  }
  return { title, values };
}

/** Print a value the way its field says, e.g. "4 h planned". */
export function showValue(f: FieldDef, v: number | string | undefined, person: (id: string) => string): string {
  if (v === undefined || v === '') return '';
  const text = f.type === 'person' ? person(String(v)) : f.type === 'hours' ? fmtHours(Number(v)) : String(v);
  return f.show ? f.show.replace('{n}', text) : `${f.label}: ${text}`;
}

export const fmtHours = (n: number) => String(Math.round(n * 10) / 10);

/** How many existing items lack a field (shown in Settings; existing items are never blocked). */
export function missingCount(cfg: Config, ds: Dataset, f: FieldDef, only?: Project): number {
  if (f.fixed) return 0;
  const projects = only ? [only] : ds.projects;
  let n = 0;
  for (const p of projects) {
    if (f.level === 'project') { if (!p.custom[f.key]) n++; continue; }
    for (const d of p.deliverables)
      for (const m of d.micros) {
        if (f.level === 'commitment') {
          if (f.builtin === 'reason') n += m.commitments.filter((c) => c.outcome === 'missed' && !c.reason).length;
          else if (f.ask === 'done' || f.builtin === 'proof') { if (m.achievedWeek !== null && valueOf(f, m) === undefined) n++; }
          else if (valueOf(f, m) === undefined) n++;
        }
        if (f.level === 'task')
          for (const k of m.tasks) {
            const done = category(cfg, 'task', k.status) === 'done';
            if ((f.ask ?? 'add') === 'done' ? done && valueOf(f, k) === undefined : valueOf(f, k) === undefined) n++;
          }
      }
  }
  return n;
}

/** Hours taken against hours planned, from the finished tasks that have both numbers. */
export type HoursSum = { all: number; np: number; taken: number; planned: number; n: number; m: number; used: Task[]; left: Task[] };

export function hoursSum(cfg: Config, p: Project | undefined, tasks: Task[]): HoursSum | null {
  const def = cfg.measures.find((x) => x.planField && x.actualField);
  if (!def || !fieldUsed(cfg, p, def.planField!) || !fieldUsed(cfg, p, def.actualField!)) return null;
  const used: Task[] = [], left: Task[] = [];
  for (const k of tasks) {
    const pl = k.values?.[def.planField!], ac = k.values?.[def.actualField!];
    if (category(cfg, 'task', k.status) === 'done' && typeof pl === 'number' && typeof ac === 'number') used.push(k); else left.push(k);
  }
  const sum = (key: string) => used.reduce((s, k) => s + Number(k.values?.[key] ?? 0), 0);
  // Hours planned across every task that has them, finished or not.
  const withPlan = tasks.filter((k) => typeof k.values?.[def.planField!] === 'number');
  const all = withPlan.reduce((s, k) => s + Number(k.values?.[def.planField!]), 0);
  return { all, np: withPlan.length, taken: sum(def.actualField!), planned: sum(def.planField!), n: used.length, m: tasks.length, used, left };
}
