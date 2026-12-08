// From the tracker's lib/generate.ts: the parts the plan uses (status keys by category, the plan levels, and a
// template drawn as a plan). The sample-data generator is not part of the app.
import type { Config, LevelRole, StatusCategory, TemplateDef } from './types';
import type { Deliverable, Plan } from './model';

export function statusKey(cfg: Config, role: LevelRole, category: StatusCategory): string {
  const list = cfg.statuses[role] ?? [];
  return (list.find((s) => s.category === category) ?? list[0])?.key ?? category;
}

/** The level keys drawn as phase bands and activity bars. */
export function planLevels(cfg: Config) {
  return {
    phase: cfg.levels.find((l) => l.role === 'phase')?.key ?? cfg.levels.find((l) => l.shape === 'band')?.key ?? 'phase',
    activity: cfg.levels.find((l) => l.role === 'activity')?.key ?? cfg.levels.find((l) => l.shape === 'bar')?.key ?? 'activity',
  };
}

/** A template's plan drawn on the timeline: its phases as bands, each standard deliverable on its own activity row. */
export function planFromTemplate(cfg: Config, tpl: TemplateDef, pid: string, startWeek: number, deliverables: Deliverable[], agreed: boolean): Plan {
  const L = planLevels(cfg);
  const items: Plan['items'] = [];
  tpl.phases.forEach((ph, i) => {
    const start = startWeek + ph.startWeek, end = startWeek + ph.endWeek - 1;
    items.push({ id: `${pid}-ph${i + 1}`, level: L.phase, name: ph.name, start, end, ...(agreed ? { plannedStart: start, plannedEnd: end } : {}) });
  });
  tpl.deliverables.forEach((td, di) => {
    const aid = `${pid}-a${di + 1}`;
    const start = startWeek + td.startWeek, end = startWeek + td.dueWeek - 1;
    const phase = items.find((x) => x.level === L.phase && x.start !== null && x.end !== null && x.start <= start && start <= x.end);
    items.push({
      id: aid, level: L.activity, name: td.activity, start, end, parentId: phase?.id, after: di > 0 ? `${pid}-a${di}` : undefined,
      ...(agreed ? { plannedStart: start, plannedEnd: end } : {}),
    });
    const d = deliverables[di];
    if (d) { d.activityId = aid; for (const m of d.micros) m.activityId = aid; }
  });
  return { items, agreed };
}
