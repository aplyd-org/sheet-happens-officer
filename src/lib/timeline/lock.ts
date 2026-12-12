import type { Config } from './types';
import { category } from './analysis';
import type { Micro, Task } from './model';

/**
 * One lock rule, used by every control on the row, the chart and the panel: open work is editable and movable; done
 * work is locked. A micro achievement is locked when done or dropped; a task when it is ticked done or its micro
 * achievement is locked. What stays open on locked work is a settings record (lockRules), never a literal here.
 */
export function microLocked(cfg: Config, m: Micro) {
  const c = category(cfg, 'commitment', m.status);
  return c === 'done' || c === 'dropped';
}
export function taskLocked(cfg: Config, t: Task, m: Micro) {
  return category(cfg, 'task', t.status) === 'done' || microLocked(cfg, m);
}
/** Is this part still open on locked work (e.g. proof and comments on a done micro achievement; tick and hours taken on a done task)? */
export function openWhenLocked(cfg: Config, kind: 'micro' | 'task', part: string) {
  const r = cfg.lockRules;
  const list = kind === 'micro' ? r?.microOpenWhenDone ?? ['proof', 'reopen'] : r?.taskOpenWhenDone ?? ['tick', 'hours_taken'];
  return list.includes(part);
}
/** May this person comment? A settings record of roles; by default everyone except read-only viewers. */
export function mayComment(cfg: Config, role: { key: string; readOnly?: boolean }) {
  return cfg.commentRoles ? cfg.commentRoles.includes(role.key) : !role.readOnly;
}
