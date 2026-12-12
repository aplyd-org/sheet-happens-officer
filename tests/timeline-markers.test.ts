import { describe, expect, it } from 'vitest';
import { DIAMOND_GAP, groupByDay, layoutMarkers, spread } from '@/lib/timeline/markers';

const room = { width: 1000, gap: DIAMOND_GAP, pad: 12 };
const mk = (id: string, day: string, x: number) => ({ item: id, day, x });

describe('deliverable diamonds', () => {
  it('share a diamond only when due the same day', () => {
    const g = groupByDay([mk('a', '2026-12-16', 300), mk('b', '2026-12-18', 330), mk('c', '2026-12-16', 300)]);
    expect(g.map((x) => x.items)).toEqual([['a', 'c'], ['b']]);
  });

  it('two in the same week on different days get two diamonds', () => {
    const out = layoutMarkers([mk('a', '2026-12-14', 200), mk('b', '2026-12-18', 260)], () => 40, room);
    expect(out.map((o) => o.items)).toEqual([['a'], ['b']]);
    expect(out.map((o) => o.x)).toEqual([200, 260]);
  });

  it('diamonds too close are spread just enough, in date order, around their days', () => {
    const xs = spread([100, 105, 110], 20, 1000);
    expect(xs[1] - xs[0]).toBeCloseTo(20);
    expect(xs[2] - xs[1]).toBeCloseTo(20);
    // Centred on where they belong: the middle one stays on its day.
    expect(xs[1]).toBeCloseTo(105);
  });

  it('diamonds far apart stay exactly on their days', () => {
    expect(spread([50, 200, 400], 20, 1000)).toEqual([50, 200, 400]);
  });

  it('spreading never pushes a diamond off the row', () => {
    const xs = spread([995, 998, 999], 20, 1000);
    expect(Math.max(...xs)).toBeLessThanOrEqual(1000);
    expect(xs[1] - xs[0]).toBeCloseTo(20);
    const ys = spread([0, 1, 2], 20, 1000);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
  });

  it('a crowd joining an earlier crowd keeps every gap', () => {
    const xs = spread([100, 101, 125, 126, 127], 20, 1000);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(20 - 1e-9);
  });

  it('a label goes right when it fits, else left, else none (pointing still says it all)', () => {
    // a: room on its right. b: right is blocked by c, left by a's label → none. c: room on its right.
    const out = layoutMarkers([mk('a', '2026-12-04', 100), mk('b', '2026-12-16', 300), mk('c', '2026-12-18', 330)], () => 120, room);
    expect(out.map((o) => o.side)).toEqual(['right', null, 'right']);
  });

  it('a label goes left of its diamond when the right is blocked and the left is free', () => {
    const out = layoutMarkers([mk('a', '2026-12-16', 300), mk('b', '2026-12-18', 340)], () => 120, room);
    expect(out[0].side).toBe('left');
    expect(out[1].side).toBe('right');
  });

  it('a label never runs past the end of the row', () => {
    const out = layoutMarkers([mk('a', '2026-12-30', 950)], () => 120, room);
    expect(out[0].side).toBe('left');
  });
});
