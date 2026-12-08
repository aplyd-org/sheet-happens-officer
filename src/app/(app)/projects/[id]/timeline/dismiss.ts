'use client';

import { useEffect, type RefObject } from 'react';

/**
 * The rule every opened thing follows: it closes on a click outside it and on Escape (and on a second click of the
 * control that opened it, which each control handles itself). While the cursor is in a box inside it, Escape is left
 * to the box first.
 */
export function useDismiss(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>, also?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    // "also": a part drawn elsewhere (a menu drawn on top of the page) that counts as inside.
    const inside = (n: Node) => !!ref.current?.contains(n) || !!also?.current?.contains(n);
    const onDown = (e: PointerEvent) => { if (ref.current && !inside(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    // Wait a tick so the click that opened it does not close it.
    const id = setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
    window.addEventListener('keydown', onKey, true);
    return () => { clearTimeout(id); document.removeEventListener('pointerdown', onDown, true); window.removeEventListener('keydown', onKey, true); };
  }, [open, close, ref, also]);
}
