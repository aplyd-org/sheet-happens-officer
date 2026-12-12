// Date helpers. Dates are ISO 'YYYY-MM-DD' strings on the local calendar.

export function fmt(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function parse(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Is this a real day written YYYY-MM-DD (so 2027-02-30 is not)? Every date a change brings in is checked with it. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function todayISO(): string {
  return fmt(new Date());
}

export function addDays(iso: string, n: number): string {
  const d = parse(iso);
  d.setDate(d.getDate() + n);
  return fmt(d);
}

export function dayOfWeek(iso: string): number {
  return parse(iso).getDay();
}

export function periodStart(iso: string, weekStartDay: number): string {
  return addDays(iso, -((dayOfWeek(iso) - weekStartDay + 7) % 7));
}

export function diffDays(a: string, b: string): number {
  return Math.round((parse(a).getTime() - parse(b).getTime()) / 86400000);
}

// The working days of a week (0 = Sunday … 6 = Saturday). Set from settings (cadence.workingDays) by the store; Mon–Fri
// until then. Every count of working days and every "last working day of a week" reads it.
let WORK = new Set([1, 2, 3, 4, 5]);
export function setWorkingDays(days: number[] | undefined) {
  const next = new Set((days ?? []).filter((d) => d >= 0 && d <= 6));
  WORK = next.size ? next : new Set([1, 2, 3, 4, 5]);
}
export function isWorkingDay(iso: string): boolean {
  return WORK.has(dayOfWeek(iso));
}
/** The last working day of the week that starts on this date (its last day if none is set). */
export function lastWorkingDay(weekStart: string): string {
  for (let i = 6; i >= 0; i--) { const d = addDays(weekStart, i); if (isWorkingDay(d)) return d; }
  return addDays(weekStart, 6);
}
/** The working days of the week that starts on this date, in order. */
export function workingDaysOfWeek(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).filter(isWorkingDay);
}

/** Working days (from settings) from b to a; negative when a is earlier. */
export function workingDays(a: string, b: string): number {
  if (a === b) return 0;
  const sign = a > b ? 1 : -1;
  const [start, to] = sign > 0 ? [b, a] : [a, b];
  let from = start;
  let n = 0;
  while (from < to) {
    from = addDays(from, 1);
    if (isWorkingDay(from)) n++;
  }
  return n * sign;
}

/** Add working days (from settings), skipping the others. */
export function addWorkingDays(iso: string, n: number): string {
  let d = iso;
  let left = Math.abs(n);
  const step = n >= 0 ? 1 : -1;
  while (left > 0) {
    d = addDays(d, step);
    if (isWorkingDay(d)) left--;
  }
  return d;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function short(iso?: string | null): string {
  if (!iso) return '—';
  const d = parse(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function long(iso?: string | null): string {
  if (!iso) return '—';
  const d = parse(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function range(a: string, b: string): string {
  const pa = parse(a), pb = parse(b);
  return pa.getMonth() === pb.getMonth()
    ? `${pa.getDate()}–${pb.getDate()} ${MONTHS[pb.getMonth()]}`
    : `${short(a)} – ${short(b)}`;
}
