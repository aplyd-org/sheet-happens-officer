// Timeline (project plan): calendar arithmetic on India days written "YYYY-MM-DD". Pure, so the server and the
// Timeline tab share it and it can be tested without a server. A week runs Monday to Sunday.

const DAY_MS = 86_400_000;
const at = (s: string) => Date.parse(`${s}T00:00:00Z`);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const addDaysTo = (s: string, n: number) => new Date(at(s) + n * DAY_MS).toISOString().slice(0, 10);
/** Whole days from `a` to `b` (negative when b is earlier). */
export const daysBetween = (a: string, b: string) => Math.round((at(b) - at(a)) / DAY_MS);

/** Monday of the week that holds `s`. */
export function mondayOf(s: string): string {
  const dow = (new Date(at(s)).getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return addDaysTo(s, -dow);
}

/** Whole weeks from Monday `a` to Monday `b` (negative when b is earlier). */
export const weeksBetween = (a: string, b: string) => Math.round(daysBetween(a, b) / 7);

/** "7 Dec" (with the year when it is not `thisYear`). */
export function dayLabel(s: string, thisYear?: number) {
  const d = new Date(at(s));
  const y = d.getUTCFullYear();
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}${thisYear && y !== thisYear ? ` ${y}` : ""}`;
}
/** "7–13 Dec", or "29 Dec – 4 Jan" across a month. */
export function weekLabel(monday: string) {
  const a = new Date(at(monday));
  const b = new Date(at(addDaysTo(monday, 6)));
  return a.getUTCMonth() === b.getUTCMonth()
    ? `${a.getUTCDate()}–${b.getUTCDate()} ${MON[b.getUTCMonth()]}`
    : `${a.getUTCDate()} ${MON[a.getUTCMonth()]} – ${b.getUTCDate()} ${MON[b.getUTCMonth()]}`;
}
export const monthShort = (s: string) => MON[new Date(at(s)).getUTCMonth()];
export const yearOf = (s: string) => new Date(at(s)).getUTCFullYear();
