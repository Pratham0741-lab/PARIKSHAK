import React from 'react';
import { area, line, scaleLinear, scaleLog } from 'd3';
import { INTERVALS } from '../../data/types';
import { logTicks, sig } from '../../lib/heat';
import { useWidth } from './charts';

const MONO = { fontVariantNumeric: 'tabular-nums' as const };

/** One part against its lot, on the same heat scale as the lot view (normal level cool, datasheet limit hot).
 * `revealed` adds the 96 h and 168 h measurements, which the model did not have. */
export const PartChart: React.FC<{
  readings: Record<number, number | null>; lot: { t: number; median: number; mad: number }[]; unit: string; limit: number | null;
  forecast: number | null; lower: number | null; upper: number | null; revealed: boolean; height?: number;
}> = ({ readings, lot, unit, limit, forecast, lower, upper, revealed, height = 420 }) => {
  const [ref, width] = useWidth<HTMLDivElement>(760);
  const m = { top: 30, right: width < 520 ? 146 : 150, bottom: 38, left: width < 520 ? 40 : 52 };
  const v24 = readings[24];
  const vals = [...INTERVALS.map(t => readings[t]), forecast, lower, upper, limit, ...lot.map(l => l.median - l.mad), ...lot.map(l => l.median + l.mad)]
    .filter((v): v is number => v != null && v > 0);
  if (!vals.length) return <div ref={ref} className="py-16 text-center text-muted">No readings to draw.</div>;
  const lo = Math.min(...vals) * 0.85, hi = Math.max(...vals) * 1.12;
  const x = scaleLinear().domain([0, 168]).range([m.left, width - m.right]);
  const y = scaleLog().domain([lo, hi]).range([height - m.bottom, m.top]);
  const med = lot.find(l => l.t === 24)?.median ?? lot[0]?.median ?? null;
  const path = line<{ t: number; v: number }>().x(d => x(d.t)).y(d => y(d.v));
  const band = area<{ t: number; a: number; b: number }>().x(d => x(d.t)).y0(d => y(Math.max(d.a, lo))).y1(d => y(Math.max(d.b, lo)));
  const pts = (ts: readonly number[]) => ts.filter(t => readings[t] != null && (readings[t] as number) > 0).map(t => ({ t, v: readings[t] as number }));
  const early = pts([0, 24]), actual = pts([24, 96, 168]);
  const heat0 = med != null && limit != null ? y(med) : height, heat1 = limit != null ? y(limit) : 0;
  // Direct labels at the right edge, pushed apart so they never overlap.
  const end: { key: string; y: number; text: string; bold?: boolean; color?: string }[] = [];
  const lastLot = lot[lot.length - 1];
  if (lastLot) end.push({ key: 'lot', y: y(lastLot.median), text: `Lot, ${sig(lastLot.median)} ${unit}` });
  if (forecast != null && forecast > 0) end.push({ key: 'fc', y: y(forecast), text: `Forecast, ${sig(forecast)} ${unit}`, bold: true });
  if (revealed && readings[168] != null && (readings[168] as number) > 0) end.push({ key: 'act', y: y(readings[168] as number), text: `Measured, ${sig(readings[168])} ${unit}`, bold: true, color: 'var(--reject)' });
  end.sort((a, b) => a.y - b.y);
  for (let i = 1; i < end.length; i++) end[i].y = Math.max(end[i].y, end[i - 1].y + 19);
  const over = end.length ? end[end.length - 1].y - (height - m.bottom) : 0;
  if (over > 0) end.forEach(e => { e.y -= over; });
  return (
    <div ref={ref} data-testid="trajectory">
      <svg width={width} height={height} className="block rounded-md" role="img"
        aria-label={`Readings of this part against its lot. ${forecast != null ? `Forecast at 168 hours ${sig(forecast)} ${unit}.` : ''}`}>
        <defs>
          <linearGradient id="heat-y" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={heat0} y2={Math.min(heat1, heat0 - 20)}>
            <stop offset="0" stopColor="var(--heat-0)" /><stop offset=".4" stopColor="var(--heat-1)" /><stop offset=".68" stopColor="var(--heat-2)" />
            <stop offset=".87" stopColor="var(--heat-3)" /><stop offset="1" stopColor="var(--heat-4)" />
          </linearGradient>
        </defs>
        <rect width={width} height={height} fill={limit != null ? 'url(#heat-y)' : 'var(--heat-0)'} />
        {logTicks(lo, hi).filter(t => limit == null || Math.abs(y(t) - y(limit)) > 14).map(t => (
          <text key={t} x={m.left - 14} y={y(t) + 5} textAnchor="end" fontSize="14" fill="var(--ink)" opacity=".7" style={MONO}>{t}</text>
        ))}
        {INTERVALS.filter(t => width >= 520 || t !== 24).map(t => <text key={t} x={x(t)} y={height - 13} textAnchor="middle" fontSize="14" fill="var(--ink)" opacity=".7" style={MONO}>{t} h</text>)}
        {lot.length > 1 && <>
          <path d={band(lot.map(l => ({ t: l.t, a: l.median - l.mad, b: l.median + l.mad }))) ?? ''} fill="var(--ink)" opacity=".1" />
          <path d={path(lot.map(l => ({ t: l.t, v: l.median }))) ?? ''} fill="none" stroke="var(--ink)" strokeOpacity=".45" strokeWidth="2" />
        </>}
        {limit != null && <>
          <line x1={m.left} x2={width} y1={y(limit)} y2={y(limit)} stroke="var(--ink)" strokeWidth="2" />
          <text x={m.left} y={y(limit) - 9} fontSize="14" fontWeight="600" fill="var(--ink)">Datasheet limit, {sig(limit)} {unit}</text>
        </>}
        {v24 != null && v24 > 0 && forecast != null && forecast > 0 && <>
          {lower != null && upper != null && <path d={band([{ t: 24, a: v24, b: v24 }, { t: 168, a: lower, b: upper }]) ?? ''} fill="white" opacity=".5" />}
          <path d={path([{ t: 24, v: v24 }, { t: 168, v: forecast }]) ?? ''} fill="none" stroke="var(--ink)" strokeWidth="2.5" strokeDasharray="2 7" strokeLinecap="round" />
          <circle cx={x(168)} cy={y(forecast)} r="6" fill="white" stroke="var(--ink)" strokeWidth="2.5" />
        </>}
        {revealed && actual.length > 1 && <>
          <path className="rise" d={path(actual) ?? ''} fill="none" stroke="var(--reject)" strokeWidth="3.5" strokeLinejoin="round" />
          {actual.slice(1).map(p => <circle key={p.t} cx={x(p.t)} cy={y(p.v)} r="6" fill="var(--reject)" stroke="white" strokeWidth="2" />)}
        </>}
        <path d={path(early) ?? ''} fill="none" stroke="var(--ink)" strokeWidth="4" strokeLinecap="round" />
        {early.map(p => <circle key={p.t} cx={x(p.t)} cy={y(p.v)} r="6.5" fill="var(--ink)" stroke="white" strokeWidth="2" />)}
        {end.map(e => <text key={e.key} x={width - m.right + 14} y={e.y + 5} fontSize="14" fontWeight={e.bold ? 650 : 400} fill={e.color ?? 'var(--ink)'} style={MONO}>{e.text}</text>)}
      </svg>
    </div>
  );
};
