'use client';


import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  fill, type Vars,
} from '@/lib/timeline/analysis';
import { diffDays, long, range, short } from '@/lib/timeline/dates';
import { useStore, type DrillSpec } from './store';
import { HealthBadge, StatusChip, bandColor, cssVar } from './ui';

type S = ReturnType<typeof useStore>;

// ───────────── explanations ─────────────

export function measureExplain(s: S, key: string, vars: Vars = {}) {
  const m = s.cfg.measures.find((x) => x.key === key);
  return m ? { meaning: m.meaning, method: fill(m.method, vars) } : undefined;
}

/** ⓘ beside a number: what it means, how it is measured, when it changes colour. */
export function InfoMark({ explain }: { explain?: { meaning: string; method: string; limits?: string } }) {
  const { t } = useStore();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    // Escape closes only this explanation, not the panel underneath.
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); setOpen(false); } };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc, true); };
  }, [open]);
  if (!explain) return null;
  return (
    <span className="infowrap" ref={ref} onClick={(e) => e.stopPropagation()}>
      <button className="info" aria-label={t('info')} aria-expanded={open} onClick={(e) => { e.preventDefault(); setOpen((o) => !o); }}>i</button>
      {open && (
        <span className="infopop" role="tooltip">
          <b>{t('what_it_means')}</b> {explain.meaning}<br />
          <b>{t('how_measured')}</b> {explain.method}
          {explain.limits && <><br /><b>{t('when_coloured')}</b> {explain.limits}</>}
        </span>
      )}
    </span>
  );
}

/** A number that opens the records behind it. */
export function Num({ open, children, color, bold, title }: { open: () => DrillSpec; children: ReactNode; color?: string; bold?: boolean; title?: string }) {
  const { openDrill } = useStore();
  return (
    <button className="numlink" style={{ color, fontWeight: bold || color ? 650 : undefined }} title={title}
      onClick={(e) => { e.stopPropagation(); e.preventDefault(); openDrill(open()); }}>
      {children}
    </button>
  );
}

// ───────────── records behind a number ─────────────

// ───────────── the panel ─────────────

export function DrillPanel() {
  const { drill, openDrill, backDrill, drillDepth, drillTrail, t } = useStore();
  const path = usePathname();
  useEffect(() => { openDrill(null); }, [path, openDrill]);
  useEffect(() => {
    if (!drill) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = e.target as HTMLElement;
      // A box with text in it gives up focus first; an empty one lets the panel close.
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && (el as HTMLInputElement).value) { el.blur(); return; }
      if (el && el.tagName === 'SELECT') { el.blur(); return; }
      if (drillDepth > 1) backDrill(); else openDrill(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drill, openDrill, backDrill, drillDepth]);
  if (!drill) return null;
  return (
    <>
      <div className="scrim" onClick={() => openDrill(null)} />
      <aside className="drawer" role="dialog" aria-label={drill.title}>
        <header style={{ flexWrap: 'wrap' }}>
          {drillDepth > 1 && <button className="btn sm" onClick={backDrill}>← {t('back_to')}</button>}
          <h2 style={{ flex: 1, minWidth: 0 }}>{drill.head ?? drill.title}</h2>
          <button className="btn sm ghost" onClick={() => openDrill(null)} aria-label={t('close')}>✕</button>
          {drillDepth > 1 && !drill.ownTrail && <div className="trail small faint" style={{ width: '100%' }}>{drillTrail.join(' › ')}</div>}
        </header>
        <div className="body">
          {drill.explain && (
            <div className="note">
              <div><b>{t('what_it_means')}</b> {drill.explain.meaning}</div>
              <div><b>{t('how_measured')}</b> {drill.explain.method}</div>
              {drill.explain.limits && <div><b>{t('when_coloured')}</b> {drill.explain.limits}</div>}
            </div>
          )}
          {drill.body}
        </div>
      </aside>
    </>
  );
}
