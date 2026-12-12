/**
 * Where deliverable diamonds and their labels go on one workstream's row: the one rule, used by every scale.
 *
 * 1. One diamond per day. Deliverables share a diamond only when they fall on the same day.
 * 2. A diamond sits on its own day. Diamonds too close to tell apart are spread just enough to see and click each one,
 *    in date order, as near their days as they can be.
 * 3. A label goes right of its diamond if it fits before the next one, else left if it fits after the last label or
 *    diamond, else it is not drawn: the diamond still says everything when pointed at, and opens when clicked.
 *
 * Pure (no screen, no store), so it is tested on its own.
 */

/**
 * The least distance between two diamonds' centres, in pixels: a 16px square turned 45° (timeline.css .pg-marker) is
 * about 23px across, so at 20 two neighbours touch only at their corners and each can be pointed at.
 */
export const DIAMOND_GAP = 20;

/**
 * A workstream row, top to bottom: its bar, then one line for its deliverables (diamond and label), then a little room.
 * The chart sets these as CSS variables and its stylesheet reads them, so the row is always tall enough for what it
 * draws, and nothing in it is placed by a number kept somewhere else.
 */
export const ROW = { barTop: 9, barH: 24, gap: 2, lineH: 20, below: 3 } as const;
/** The middle of the deliverable line: where a diamond's centre sits. */
export const MARK_Y = ROW.barTop + ROW.barH + ROW.gap + ROW.lineH / 2;
/** A workstream row's least height: bar, deliverable line and the room below. */
export const WS_ROW_H = MARK_Y + ROW.lineH / 2 + ROW.below;
/** The same numbers as CSS variables, for the chart's root element. */
export const rowVars = () => ({ '--bar-top': `${ROW.barTop}px`, '--bar-h': `${ROW.barH}px`, '--mark-y': `${MARK_Y}px`, '--line-h': `${ROW.lineH}px` }) as Record<string, string>;

export type MarkerIn<T> = {
  /** What is drawn: a deliverable, kept as given. */
  item: T;
  /** The day it is drawn on (YYYY-MM-DD): delivered on, else due. */
  day: string;
  /** Where that day is on the row, in pixels. */
  x: number;
};

export type MarkerOut<T> = {
  /** Everything due (or delivered) on this day, in the order given. */
  items: T[];
  day: string;
  /** Where the day really is. */
  dayX: number;
  /** Where the diamond is drawn (the same, unless spread from a close neighbour). */
  x: number;
  /** Which side its label goes, or null when there is no room for it. */
  side: 'right' | 'left' | null;
};

export type MarkerRoom = {
  /** The row's width in pixels. */
  width: number;
  /** The least distance between two diamonds' centres. */
  gap: number;
  /** The space between a diamond's centre and its label. */
  pad: number;
};

/** Same-day groups, in day order. */
export function groupByDay<T>(list: MarkerIn<T>[]): { items: T[]; day: string; dayX: number }[] {
  const byDay = new Map<string, { items: T[]; day: string; dayX: number }>();
  for (const m of [...list].sort((a, b) => a.day.localeCompare(b.day))) {
    const g = byDay.get(m.day);
    if (g) g.items.push(m.item);
    else byDay.set(m.day, { items: [m.item], day: m.day, dayX: m.x });
  }
  return [...byDay.values()];
}

/**
 * Centres `gap` apart at least, in the same order, each as near its own x as it can be (the least total movement),
 * and inside 0..width.
 */
export function spread(xs: number[], gap: number, width: number): number[] {
  // A run's members sit at start, start+gap, start+2·gap, …; `sum` adds up (x_k − k·gap) over them, so the start that
  // moves them least is its mean.
  type Run = { n: number; sum: number; start: number };
  const runs: Run[] = [];
  const fit = (r: Run) => { r.start = Math.min(Math.max(r.sum / r.n, 0), Math.max(0, width - (r.n - 1) * gap)); };
  for (const x of xs) {
    const r: Run = { n: 1, sum: x, start: x };
    fit(r);
    runs.push(r);
    // Two runs too close become one, and are placed again together.
    while (runs.length > 1) {
      const b = runs[runs.length - 1], a = runs[runs.length - 2];
      if (a.start + a.n * gap <= b.start + 1e-9) break;
      runs.pop();
      // b's members are now a.n places further along the run.
      a.sum += b.sum - b.n * a.n * gap;
      a.n += b.n;
      fit(a);
    }
  }
  const out: number[] = [];
  for (const r of runs) for (let k = 0; k < r.n; k++) out.push(r.start + k * gap);
  return out;
}

/**
 * Diamonds and label sides for one row. `labelW` gives the width a group's label needs.
 */
export function layoutMarkers<T>(list: MarkerIn<T>[], labelW: (g: { items: T[]; day: string }) => number, room: MarkerRoom): MarkerOut<T>[] {
  const groups = groupByDay(list);
  const xs = spread(groups.map((g) => g.dayX), room.gap, room.width);
  const half = room.gap / 2;
  let used = -Infinity; // the right edge of what is already drawn on this row (a label, else a diamond)
  return groups.map((g, i) => {
    const x = xs[i];
    const w = labelW(g);
    const nextLeft = i + 1 < xs.length ? xs[i + 1] - half : room.width;
    const prevRight = Math.max(used, i > 0 ? xs[i - 1] + half : -Infinity);
    let side: MarkerOut<T>['side'] = null;
    if (x + room.pad + w <= Math.min(nextLeft - 4, room.width)) side = 'right';
    else if (x - room.pad - w >= Math.max(0, prevRight + 4)) side = 'left';
    used = side === 'right' ? x + room.pad + w : x + half;
    return { ...g, x, side };
  });
}
