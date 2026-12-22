import React, { useEffect, useRef, useState } from 'react';
import * as d3 from 'd3';

/** Width of a container, for responsive SVG charts. */
export function useWidth<T extends HTMLElement>(initial = 600): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.clientWidth > 0 && setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth || initial);
    return () => ro.disconnect();
  }, [initial]);
  return [ref, w];
}

/** True below `px` of window width. */
export function useNarrow(px = 720): boolean {
  const q = `(max-width: ${px - 1}px)`;
  const [narrow, set] = useState(() => globalThis.matchMedia?.(q).matches ?? false);
  useEffect(() => {
    const m = globalThis.matchMedia(q);
    const f = () => set(m.matches);
    f();
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [q]);
  return narrow;
}

const C = { grid: 'var(--line)', text: 'var(--muted)', limit: 'var(--ink)', dot: 'var(--ink)' };

const Legend: React.FC<{ items: { label: string; color: string; kind?: 'bar' | 'line' | 'dash' | 'band' | 'dot' }[] }> = ({ items }) => (
  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted mt-2" aria-label="Legend">
    {items.map(i => (
      <span key={i.label} className="inline-flex items-center gap-1.5">
        <svg width="18" height="10" aria-hidden>
          {i.kind === 'line' ? <line x1="0" x2="18" y1="5" y2="5" stroke={i.color} strokeWidth="2" />
            : i.kind === 'dash' ? <line x1="0" x2="18" y1="5" y2="5" stroke={i.color} strokeWidth="2" strokeDasharray="4 3" />
              : i.kind === 'band' ? <rect width="18" height="10" fill={i.color} opacity="0.25" />
                : i.kind === 'dot' ? <circle cx="9" cy="5" r="3.5" fill={i.color} />
                  : <rect width="18" height="10" rx="2" fill={i.color} />}
        </svg>
        {i.label}
      </span>
    ))}
  </div>
);

// ------------------------------------------------------------------ Line chart (continuous lines + markers)
export interface Series { id: string; label: string; color: string; points: { x: number; y: number | null }[]; dashed?: boolean; width?: number }
export interface Band { id: string; label: string; color: string; points: { x: number; lo: number; hi: number }[] }

export const LineChart: React.FC<{
  series: Series[]; bands?: Band[]; hLines?: { y: number; label: string; color: string }[]; xTicks: { x: number; label: string }[];
  xLabel: string; yLabel: string; height?: number; yMin?: number; testId?: string; extraLegend?: { label: string; color: string; kind?: 'bar' | 'line' | 'dash' | 'band' | 'dot' }[];
}> = ({ series, bands = [], hLines = [], xTicks, xLabel, yLabel, height = 280, yMin, testId, extraLegend = [] }) => {
  const [ref, width] = useWidth<HTMLDivElement>();
  const m = { top: 16, right: 20, bottom: 44, left: 56 };
  const ys = [...series.flatMap(s => s.points.map(p => p.y)), ...bands.flatMap(b => b.points.flatMap(p => [p.lo, p.hi])), ...hLines.map(h => h.y)]
    .filter((v): v is number => v != null && Number.isFinite(v));
  const xs = [...xTicks.map(t => t.x), ...series.flatMap(s => s.points.map(p => p.x))];
  if (ys.length === 0) return <div ref={ref} className="text-sm text-muted py-6 text-center">No data to plot.</div>;
  const lo = yMin ?? Math.min(0, d3.min(ys) as number);
  const x = d3.scaleLinear().domain([d3.min(xs) as number, d3.max(xs) as number]).range([m.left, width - m.right]);
  const y = d3.scaleLinear().domain([lo, (d3.max(ys) as number) * 1.08 || 1]).nice().range([height - m.bottom, m.top]);
  const line = d3.line<{ x: number; y: number | null }>().defined(p => p.y != null && Number.isFinite(p.y)).x(p => x(p.x)).y(p => y(p.y as number));
  const area = d3.area<{ x: number; lo: number; hi: number }>().x(p => x(p.x)).y0(p => y(p.lo)).y1(p => y(p.hi));
  return (
    <div ref={ref} data-testid={testId}>
      <svg width={width} height={height} role="img" aria-label={`${yLabel} vs ${xLabel}`}>
        {y.ticks(5).map(t => (
          <g key={t}><line x1={m.left} x2={width - m.right} y1={y(t)} y2={y(t)} stroke={C.grid} />
            <text x={m.left - 6} y={y(t) + 4} textAnchor="end" fontSize="13" fill={C.text}>{t}</text></g>
        ))}
        {xTicks.map(t => <text key={t.x} x={x(t.x)} y={height - m.bottom + 18} textAnchor="middle" fontSize="13" fill={C.text}>{t.label}</text>)}
        {bands.map(b => <path key={b.id} d={area(b.points) ?? ''} fill={b.color} opacity={0.15} />)}
        {hLines.map(h => <line key={h.label} x1={m.left} x2={width - m.right} y1={y(h.y)} y2={y(h.y)} stroke={h.color} strokeWidth={1.5} strokeDasharray="5 3" />)}
        {series.map(s => (
          <g key={s.id}>
            <path d={line(s.points) ?? ''} fill="none" stroke={s.color} strokeWidth={s.width ?? 2.25} strokeDasharray={s.dashed ? '6 4' : undefined} strokeLinejoin="round" />
            {s.points.filter(p => p.y != null && Number.isFinite(p.y)).map(p => (
              <circle key={p.x} cx={x(p.x)} cy={y(p.y as number)} r={s.dashed ? 3 : 4} fill={s.dashed ? 'white' : s.color} stroke={s.color} strokeWidth={1.75}>
                <title>{`${s.label}: ${(p.y as number).toFixed(3)}`}</title>
              </circle>
            ))}
          </g>
        ))}
        <text x={(m.left + width - m.right) / 2} y={height - 6} textAnchor="middle" fontSize="13" fill={C.text}>{xLabel}</text>
        <text transform="rotate(-90)" x={-(height - m.bottom + m.top) / 2} y={14} textAnchor="middle" fontSize="13" fill={C.text}>{yLabel}</text>
      </svg>
      <Legend items={[
        ...series.map(s => ({ label: s.label, color: s.color, kind: (s.dashed ? 'dash' : 'line') as 'dash' | 'line' })),
        ...bands.map(b => ({ label: b.label, color: b.color, kind: 'band' as const })),
        ...hLines.map(h => ({ label: h.label, color: h.color, kind: 'dash' as const })),
        ...extraLegend,
      ]} />
    </div>
  );
};

// ------------------------------------------------------------------ Scatter (predicted vs actual)
export const ScatterPlot: React.FC<{ points: { x: number; y: number; title?: string }[]; xLabel: string; yLabel: string; height?: number; testId?: string }> = ({
  points, xLabel, yLabel, height = 300, testId,
}) => {
  const [ref, width] = useWidth<HTMLDivElement>();
  const m = { top: 14, right: 16, bottom: 44, left: 56 };
  if (points.length === 0) return <div ref={ref} className="text-sm text-muted py-6 text-center">No points.</div>;
  const hi = (d3.max(points, p => Math.max(p.x, p.y)) as number) * 1.05;
  const lo = Math.min(0, d3.min(points, p => Math.min(p.x, p.y)) as number);
  const x = d3.scaleLinear().domain([lo, hi]).nice().range([m.left, width - m.right]);
  const y = d3.scaleLinear().domain(x.domain()).range([height - m.bottom, m.top]);
  const [d0, d1] = x.domain();
  return (
    <div ref={ref} data-testid={testId}>
      <svg width={width} height={height} role="img" aria-label={`${yLabel} vs ${xLabel}`}>
        {y.ticks(5).map(t => (
          <g key={t}><line x1={m.left} x2={width - m.right} y1={y(t)} y2={y(t)} stroke={C.grid} />
            <text x={m.left - 6} y={y(t) + 4} textAnchor="end" fontSize="13" fill={C.text}>{t}</text></g>
        ))}
        {x.ticks(6).map(t => <text key={t} x={x(t)} y={height - m.bottom + 16} textAnchor="middle" fontSize="13" fill={C.text}>{t}</text>)}
        <line x1={x(d0)} y1={y(d0)} x2={x(d1)} y2={y(d1)} stroke={C.limit} strokeDasharray="5 3" />
        {points.map((p, i) => <circle key={i} cx={x(p.x)} cy={y(p.y)} r={2.2} fill={C.dot} opacity={0.28}>{p.title && <title>{p.title}</title>}</circle>)}
        <text x={(m.left + width - m.right) / 2} y={height - 6} textAnchor="middle" fontSize="13" fill={C.text}>{xLabel}</text>
        <text transform="rotate(-90)" x={-(height - m.bottom + m.top) / 2} y={14} textAnchor="middle" fontSize="13" fill={C.text}>{yLabel}</text>
      </svg>
      <Legend items={[{ label: 'one part', color: C.dot, kind: 'dot' }, { label: 'perfect forecast', color: C.limit, kind: 'dash' }]} />
    </div>
  );
};
