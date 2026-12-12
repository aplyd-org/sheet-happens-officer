"use client";
// The Timeline tab stands on its own: nothing on it, or in a panel opened from it, leads to another tab or page.
import type { CSSProperties, ReactNode } from "react";

/** On this tab, always: facts only, and no links away. */
export function useInTimeline() {
  return true;
}

/** A link from the tracker's panels: on the Timeline it is plain words (it would lead away). */
export function AppLink({ children, className, style, title }: { href: string; children: ReactNode; className?: string; style?: CSSProperties; title?: string }) {
  return <span className={className?.replace(/\bbtn\b/, "").trim() || undefined} style={style} title={title}>{children}</span>;
}
