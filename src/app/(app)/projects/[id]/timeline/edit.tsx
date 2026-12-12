'use client';

import { useEffect, useRef, useState } from 'react';
import { useStore } from './store';

/** Click a value to change it; Enter or leaving the field saves, Escape cancels. */
export function EditText({ value, onSave, className, placeholder, multiline }: {
  value: string; onSave: (v: string) => void; className?: string; placeholder?: string; multiline?: boolean;
}) {
  const { t } = useStore();
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]); // eslint-disable-line react-hooks/set-state-in-effect -- the tracker's own: a saved change shows in the box
  const commit = () => { setEditing(false); if (v !== value) onSave(v); };
  if (!editing)
    return (
      <span className={`editable ${className ?? ''}`} tabIndex={0} role="button" title={value ? `${value} · ${t('click_to_edit')}` : t('click_to_edit')}
        onClick={(e) => { e.stopPropagation(); setEditing(true); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setEditing(true); } }}>
        {value || <span className="faint">{placeholder}</span>}
      </span>
    );
  const props = {
    autoFocus: true, value: v, className: 'editinput', placeholder,
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setV(value); setEditing(false); }
      if (e.key === 'Enter' && !(multiline && e.shiftKey)) { e.preventDefault(); commit(); }
    },
  };
  return multiline
    ? <textarea {...props} rows={3} onChange={(e) => setV(e.target.value)} />
    : <input {...props} onChange={(e) => setV(e.target.value)} />;
}

/** Choose a value in place. */
export function EditChoice({ value, options, onSave, label }: { value: string; options: { value: string; label: string }[]; onSave: (v: string) => void; label: string }) {
  return (
    <select className="inlineselect" value={value} aria-label={label} onClick={(e) => e.stopPropagation()} onChange={(e) => onSave(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** The empty line at the end of a list: type and press Enter. Pasting several lines (or spreadsheet rows) adds them all. */
export function AddLine({ placeholder, onAdd }: { placeholder: string; onAdd: (rows: string[][]) => void }) {
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  return (
    <input ref={ref} className="addline" placeholder={placeholder} value={v} aria-label={placeholder}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && v.trim()) { onAdd([v.split('\t')]); setV(''); }
        if (e.key === 'Escape') setV('');
      }}
      onPaste={(e) => {
        const text = e.clipboardData.getData('text');
        if (!/[\n\t]/.test(text)) return;
        e.preventDefault();
        const rows = text.split(/\r?\n/).map((l) => l.split('\t')).filter((r) => r[0]?.trim());
        if (rows.length) onAdd(rows);
      }} />
  );
}
