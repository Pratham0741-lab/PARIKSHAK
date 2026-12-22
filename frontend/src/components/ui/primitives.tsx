import React from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { PartStatus, Verdict } from '../../data/types';
import { HEAT_CSS } from '../../lib/heat';

/** Shared formatting: never invents a value; missing numbers render as "n/a". */
export const fmt = (x: number | null | undefined, d = 2): string => (x == null || !Number.isFinite(x) ? 'n/a' : x.toFixed(d));
export const pct = (x: number | null | undefined, d = 1): string => (x == null || !Number.isFinite(x) ? 'n/a' : `${(100 * x).toFixed(d)}%`);
export const int = (x: number | null | undefined): string => (x == null || !Number.isFinite(x) ? 'n/a' : Math.round(x).toLocaleString('en-US'));
export const plural = (n: number, one: string, many = `${one}s`): string => `${int(n)} ${n === 1 ? one : many}`;

type Tone = 'pass' | 'review' | 'reject' | 'neutral';
const TONE: Record<string, Tone> = { PASS: 'pass', Accept: 'pass', REVIEW: 'review', Review: 'review', REJECT: 'reject', Reject: 'reject' };
const LABEL: Record<Tone, string> = { pass: 'Pass', review: 'Review', reject: 'Reject', neutral: 'No verdict' };
const PILL: Record<Tone, string> = {
  pass: 'bg-pass-bg text-pass', review: 'bg-review-bg text-review', reject: 'bg-reject-bg text-reject', neutral: 'bg-wash text-muted',
};
export const StatusPill: React.FC<{ status: Verdict | PartStatus | string | null | undefined; className?: string }> = ({ status, className = '' }) => {
  const t = TONE[status ?? ''] ?? 'neutral';
  return <span className={`inline-flex items-center rounded px-2 py-0.5 text-sm font-semibold ${PILL[t]} ${className}`}>{LABEL[t]}</span>;
};

/** Page opening: one sentence that says what matters, one line of support, one action. */
export const Lead: React.FC<{ title: React.ReactNode; children?: React.ReactNode; action?: React.ReactNode; className?: string }> = ({ title, children, action, className = '' }) => (
  <div className={`flex flex-wrap items-end justify-between gap-x-10 gap-y-5 pt-9 pb-7 ${className}`}>
    <div className="min-w-0 max-w-[820px]">
      <h1 className="headline">{title}</h1>
      {children && <div className="mt-3 text-lg text-muted max-w-[62ch]">{children}</div>}
    </div>
    {action && <div className="flex items-center gap-3 shrink-0">{action}</div>}
  </div>
);

/** Detail on demand: closed by default, so a screen shows one thing until more is asked for. */
export const More: React.FC<{ title: string; hint?: React.ReactNode; children: React.ReactNode; open?: boolean; testId?: string }> = ({ title, hint, children, open, testId }) => (
  <details className="group border-t border-line last:border-b" open={open} data-testid={testId}>
    <summary className="flex items-center gap-3 py-4 hover:text-ink">
      <ChevronRight size={18} className="shrink-0 text-muted transition-transform group-open:rotate-90" aria-hidden />
      <span className="heading">{title}</span>
      {hint && <span className="ml-auto text-right text-muted">{hint}</span>}
    </summary>
    <div className="pb-7 pl-[30px] pt-1">{children}</div>
  </details>
);

export const EmptyState: React.FC<{ title: string; reason?: React.ReactNode; action?: React.ReactNode }> = ({ title, reason, action }) => (
  <div className="py-20 text-center" role="status">
    <div className="heading">{title}</div>
    {reason && <div className="mt-2 mx-auto max-w-[48ch] text-muted">{reason}</div>}
    {action && <div className="mt-5">{action}</div>}
  </div>
);

export const LoadingState: React.FC<{ what?: string }> = ({ what = 'data' }) => (
  <div className="flex items-center justify-center gap-2 py-24 text-muted" role="status"><Loader2 size={18} className="animate-spin" aria-hidden /> Loading {what}…</div>
);

export const ErrorState: React.FC<{ message: string; onRetry?: () => void }> = ({ message, onRetry }) => (
  <div className="flex items-start justify-between gap-4 rounded-md bg-reject-bg px-4 py-3 text-reject" role="alert">
    <span>{message}</span>
    {onRetry && <button className="font-semibold underline underline-offset-4" onClick={onRetry}>Try again</button>}
  </div>
);

export const Button: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' }> = ({ variant = 'secondary', className = '', ...rest }) => (
  <button {...rest} className={`inline-flex items-center justify-center gap-2 rounded-md border px-4 py-2 text-base font-semibold whitespace-nowrap transition active:translate-y-px disabled:pointer-events-none disabled:opacity-40 ${
    variant === 'primary' ? 'border-ink bg-ink text-white hover:bg-[#26333A]' : 'border-line bg-surface text-ink hover:border-ink'} ${className}`} />
);

/** A few exclusive options, one of them on. */
export function Segmented<T extends string | number>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: React.ReactNode; testId?: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md bg-wash p-1">
      {options.map(o => (
        <button key={String(o.value)} aria-pressed={o.value === value} data-testid={o.testId} onClick={() => onChange(o.value)}
          className={`rounded px-3.5 py-1.5 text-base font-medium transition-colors ${o.value === value ? 'bg-surface text-ink shadow-[0_1px_2px_rgba(16,25,30,.14)]' : 'text-muted hover:text-ink'}`}>{o.label}</button>
      ))}
    </div>
  );
}

/** Where a value sits between the lot's normal level and the datasheet limit. */
export const HeatBar: React.FC<{ pos: number | null; title?: string; className?: string }> = ({ pos, title, className = 'w-28' }) => (
  <span className={`relative block h-2.5 rounded-full ${className}`} style={{ background: HEAT_CSS }} title={title} aria-hidden>
    {pos != null && <span className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-ink" style={{ left: `${4 + 92 * pos}%` }} />}
  </span>
);

/** Horizontal bar with a label and value. */
export const BarRow: React.FC<{ label: string; value: number; max?: number; text: React.ReactNode }> = ({ label, value, max = 1, text }) => (
  <div className="grid grid-cols-[minmax(140px,36%)_1fr_64px] items-center gap-4 py-1.5">
    <span className="truncate" title={label}>{label}</span>
    <span className="h-2 rounded-full bg-wash"><span className="block h-full rounded-full bg-ink" style={{ width: `${100 * Math.max(0, Math.min(1, max > 0 ? value / max : 0))}%` }} /></span>
    <span className="text-right tabular-nums">{text}</span>
  </div>
);
