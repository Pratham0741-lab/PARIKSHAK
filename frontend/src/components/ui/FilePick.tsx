import React, { useRef } from 'react';
import { Button } from './primitives';

/** A button that opens a CSV file and hands over its text. */
export const FilePick: React.FC<{ id: string; label: string; primary?: boolean; disabled?: boolean; onFile: (text: string, name: string) => void }> = ({ id, label, primary, disabled, onFile }) => {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept=".csv,text/csv" className="hidden" data-testid={`file-${id}`} aria-label={label}
        onChange={e => {
          const f = e.target.files?.[0];
          if (!f) return;
          const r = new FileReader();
          r.onload = ev => onFile(String(ev.target?.result ?? ''), f.name);
          r.readAsText(f);
          e.target.value = '';
        }} />
      <Button variant={primary ? 'primary' : 'secondary'} disabled={disabled} onClick={() => ref.current?.click()}>{label}</Button>
    </>
  );
};
