import type { Config, FactLayer, RowFactsDef } from './types';
import { DEFAULT_CONFIG } from './config';

/**
 * Show less, open for more. Each level's facts and where they appear come from the configuration
 * (views.rowFacts); the row renderers only say which facts they have, and this picks what shows where.
 */
export function rowFactsOf(cfg: Config, level: RowFactsDef['level']): RowFactsDef {
  const fromCfg = cfg.views.rowFacts?.find((r) => r.level === level);
  return fromCfg ?? DEFAULT_CONFIG.views.rowFacts!.find((r) => r.level === level)!;
}

/** Where one fact appears; a fact the record does not name is off. */
export function layerOf(cfg: Config, level: RowFactsDef['level'], key: string): FactLayer {
  return rowFactsOf(cfg, level).facts.find((f) => f.key === key)?.layer ?? 'off';
}

export type Fact<N = unknown> = { key: string; text: string; node?: N };

/**
 * From the facts a row has (absent ones left out), the few printed at a glance, in priority order, and the
 * sentence shown on pointing: glance facts that did not fit, then the hover facts.
 */
export function pickFacts<N>(cfg: Config, level: RowFactsDef['level'], have: Fact<N>[]): { glance: Fact<N>[]; hover: string[] } {
  const def = rowFactsOf(cfg, level);
  const ordered = def.facts.map((f) => ({ f, x: have.find((h) => h.key === f.key && h.text) })).filter((y) => y.x);
  const glanceAll = ordered.filter((y) => y.f.layer === 'glance').map((y) => y.x!);
  const glance = glanceAll.slice(0, Math.max(0, def.maxGlance));
  const hover = [...glanceAll.slice(glance.length), ...ordered.filter((y) => y.f.layer === 'hover').map((y) => y.x!)].map((x) => x.text);
  return { glance, hover };
}
