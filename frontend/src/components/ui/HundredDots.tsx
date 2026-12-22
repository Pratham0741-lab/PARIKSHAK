import React from 'react';
import { int, pct } from './primitives';

/** One hundred dots, one per percent. `share` of them are flagged; the wrong ones carry the colour. */
export const HundredDots: React.FC<{ of: string; hit: number; total: number; wrong: 'hit' | 'rest'; hitWord: string; restWord: string; color: string; testId?: string }> = ({
  of, hit, total, wrong, hitWord, restWord, color, testId,
}) => {
  const n = total ? Math.round((100 * hit) / total) : 0;
  const right = 'var(--ink)', idle = 'var(--line)';
  const fill = (i: number) => (i < n ? (wrong === 'hit' ? color : right) : wrong === 'rest' ? color : idle);
  return (
    <figure data-testid={testId}>
      <figcaption className="heading">Of 100 {of} parts</figcaption>
      <svg viewBox="0 0 400 100" className="mt-5 block w-full" role="img" aria-label={`${n} of 100 ${of} parts ${hitWord}`}>
        {Array.from({ length: 100 }, (_, i) => {
          const col = Math.floor(i / 5), row = i % 5;
          return <circle key={i} className="rise" style={{ animationDelay: `${col * 18}ms` }} cx={10 + col * 20} cy={10 + row * 20} r={7.6} fill={fill(i)} />;
        })}
      </svg>
      <div className="mt-5 flex justify-between gap-6">
        <div><span className="figure text-[44px] leading-none" style={wrong === 'hit' ? { color: 'var(--review)' } : undefined}>{n}</span><span className="ml-2 text-lg">{hitWord}</span></div>
        <div className="text-right"><span className="figure text-[44px] leading-none" style={wrong === 'rest' ? { color } : undefined}>{100 - n}</span><span className="ml-2 text-lg">{restWord}</span></div>
      </div>
      <p className="mt-2 text-sm text-muted">Measured: {int(hit)} of {int(total)}, {pct(total ? hit / total : null)}</p>
    </figure>
  );
};
