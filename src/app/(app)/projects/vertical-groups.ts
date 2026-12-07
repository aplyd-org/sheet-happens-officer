/** Delivery projects grouped by the vertical they belong to (Projects page, Delivery projects tab). */
export type VerticalRef = { id: string; name: string; retired: boolean } | null | undefined;
export type VerticalGroup<P> = { key: string; name: string; retired: boolean; projects: P[] };

export const UNCLASSIFIED = "unclassified";

/**
 * One group per vertical that has at least one project in the list, keeping each group's projects in list order.
 * Order: active verticals A–Z (ignoring case), then retired verticals A–Z, then Unclassified last.
 */
export function groupByVertical<P extends { vertical?: VerticalRef }>(projects: P[]): VerticalGroup<P>[] {
  const byKey = new Map<string, VerticalGroup<P>>();
  for (const p of projects) {
    const v = p.vertical;
    const key = v ? v.id : UNCLASSIFIED;
    let g = byKey.get(key);
    if (!g) byKey.set(key, (g = { key, name: v ? v.name : "Unclassified", retired: !!v?.retired, projects: [] }));
    g.projects.push(p);
  }
  const rank = (g: VerticalGroup<P>) => (g.key === UNCLASSIFIED ? 2 : g.retired ? 1 : 0);
  return [...byKey.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}
