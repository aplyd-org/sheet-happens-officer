'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { load, save, useStore } from './store';


/**
 * Show less, open for more: the pieces that keep things folded until someone asks.
 * A remembered choice is kept per person (the one being viewed as), so each person's page stays as they left it.
 */
export function usePersonFlag(name: string, init: boolean): [boolean, (v: boolean) => void] {
  const { viewer } = useStore();
  const key = `mat.ui.${name}.${viewer.role}.${viewer.id}`;
  const [st, setSt] = useState<{ key: string; v: boolean }>({ key: '', v: init });
  useEffect(() => { setSt({ key, v: load<boolean>(key, init) }); }, [key, init]); // eslint-disable-line react-hooks/set-state-in-effect -- read once the page is in the browser
  const set = useCallback((v: boolean) => { save(key, v); setSt({ key, v }); }, [key]);
  return [st.key === key ? st.v : init, set];
}

/** The key, folded behind one "Key" button. Closed by default; remembered per person; second click and Escape close it. */
export function KeyFold({ children }: { children: ReactNode }) {
  const { t } = useStore();
  const [open, setOpen] = usePersonFlag('keyopen', false);
  useEffect(() => {
    if (!open) return;
    // Escape closes the key unless a panel or a box has it first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.drawer')) return;
      const a = document.activeElement;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA')) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);
  return (
    <div className="keyfold">
      <button className="btn sm ghost keybtn" aria-expanded={open} title={t('key_btn_tip')} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {t('key_btn')}</button>
      {open && children}
    </div>
  );
}

/** "More": the rest of a panel, closed by default and remembered per person. */
export function MoreFold({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useStore();
  const [open, setOpen] = usePersonFlag(`more.${name}`, false);
  return (
    <div className="morefold">
      <button className="linkbtn small morebtn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? `▾ ${t('less_btn')}` : `▸ ${t('more_btn')}`}</button>
      {open && <div className="morebody">{children}</div>}
    </div>
  );
}
