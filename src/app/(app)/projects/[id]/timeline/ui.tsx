'use client';


import type { CSSProperties } from 'react';
import type { HealthKey, LevelRole } from '@/lib/timeline/types';

import { useStore } from './store';

const cssVar = (c: string) => ({ ['--c' as string]: c }) as CSSProperties;

export function HealthBadge({ k, withName = true }: { k: HealthKey; withName?: boolean }) {
  const { cfg } = useStore();
  const b = cfg.health.bands.find((x) => x.key === k);
  return (
    <span className="health" style={cssVar(b?.color ?? '#999')} title={b?.name}>
      <span className="dot" />
      {withName && b?.name}
    </span>
  );
}

export function bandColor(k: string, cfg: ReturnType<typeof useStore>['cfg']) {
  return cfg.health.bands.find((b) => b.key === k)?.color ?? 'var(--text-3)';
}

export function StatusChip({ role, k }: { role: LevelRole; k: string }) {
  const { status } = useStore();
  const s = status(role, k);
  return (
    <span className="chip" style={cssVar(s?.color ?? '#888')} title={s?.description || undefined}>
      {s?.name ?? k}
    </span>
  );
}

export { cssVar };
