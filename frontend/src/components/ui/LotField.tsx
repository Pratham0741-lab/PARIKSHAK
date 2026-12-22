import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { scaleLog } from 'd3';
import { Pause, Play } from 'lucide-react';
import { INTERVALS, Part, Prediction } from '../../data/types';
import { calculateMedian } from '../../lib/analytics/robustZ';
import { heatGradient, logTicks, shortId, sig } from '../../lib/heat';
import { useWidth } from './charts';
import { Segmented } from './primitives';

const DECISION_H = 24;
const MOVE_MS = 1100;
const HOLD_MS = 450;
type V = 'PASS' | 'REVIEW' | 'REJECT' | null;
const RANK: Record<string, number> = { REJECT: 2, REVIEW: 1, PASS: 0 };
const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * The whole lot, one dot per part, on the heat scale: the lot's median is cool, the datasheet limit is hot.
 * Moving through the burn-in hours moves every part to its next measured reading. Positions are measurements;
 * only the travel between them is animation.
 */
export const LotField: React.FC<{
  parts: Part[]; predictions: Record<string, Prediction>; limit: number | null; unit: string; lotNumber: string;
  height: number; onOpen: (partId: string) => void; topPartId?: string | null;
}> = ({ parts, predictions, limit, unit, lotNumber, height, onOpen, topPartId }) => {
  const [ref, width] = useWidth<HTMLDivElement>(1200);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hours = useMemo(() => INTERVALS.filter(t => parts.some(p => p.readings[t] != null)), [parts]);
  const decision = (hours as readonly number[]).includes(DECISION_H) ? DECISION_H : hours[0];
  const [hour, setHour] = useState<number>(0);
  const [playing, setPlaying] = useState(false);
  const [moving, setMoving] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const pad = { x: Math.max(28, width * 0.05), top: 46, bottom: 44 };

  const model = useMemo(() => {
    const all = parts.flatMap(p => hours.map(t => p.readings[t])).filter((v): v is number => v != null && v > 0);
    if (!all.length || width < 50) return null;
    let min = Infinity, max = -Infinity;
    for (const v of all) { if (v < min) min = v; if (v > max) max = v; }
    const lo = min * 0.93, hi = Math.max(max, limit ?? 0) * 1.04;
    const x = scaleLog().domain([lo, hi]).range([pad.x, width - pad.x]);
    const inner = height - pad.top - pad.bottom;
    // Dot plot: readings are stacked in columns one dot wide; the largest dot that fits every hour is used.
    const stack = (r: number) => hours.map(t => {
      const step = 2 * r + 2, cols = new Map<number, number[]>();
      parts.forEach((p, i) => {
        const v = p.readings[t] ?? [...hours].reverse().map(h => (h < t ? p.readings[h] : null)).find(q => q != null) ?? p.readings[decision];
        const c = Math.round(x(Math.max(v ?? lo, lo)) / step);
        cols.set(c, [...(cols.get(c) ?? []), i]);
      });
      return { step, cols };
    });
    let r = 11;
    let st = stack(r);
    while (r > 1.2 && st.some(s => [...s.cols.values()].some(c => c.length * s.step > inner))) { r *= 0.9; st = stack(r); }
    const mid = pad.top + inner / 2;
    const pos = st.map(({ step, cols }) => {
      const xy = new Float32Array(parts.length * 2);
      cols.forEach((ids, c) => {
        const order = [...ids].sort((a, b) => (RANK[predictions[parts[b].partId]?.verdict ?? 'PASS'] - RANK[predictions[parts[a].partId]?.verdict ?? 'PASS']));
        order.forEach((i, k) => {
          xy[2 * i] = c * step;
          xy[2 * i + 1] = mid + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * step + (order.length % 2 ? 0 : step / 2);
        });
      });
      return xy;
    });
    const at24 = parts.map(p => p.readings[decision]).filter((v): v is number => v != null && v > 0);
    const median = at24.length ? calculateMedian(at24) : null;
    return { x, lo, hi, r, pos, median };
  }, [parts, predictions, hours, decision, width, height, limit]); // eslint-disable-line react-hooks/exhaustive-deps

  const verdicts = useMemo<V[]>(() => parts.map(p => predictions[p.partId]?.verdict ?? null), [parts, predictions]);
  const order = useMemo(() => parts.map((_, i) => i).sort((a, b) => RANK[verdicts[a] ?? 'PASS'] - RANK[verdicts[b] ?? 'PASS']), [parts, verdicts]);
  const now = useRef<Float32Array | null>(null);

  const draw = useCallback((xy: Float32Array) => {
    const cv = canvas.current, g = cv?.getContext('2d');
    if (!cv || !g || !model) return;
    const dpr = globalThis.devicePixelRatio || 1;
    if (cv.width !== Math.round(width * dpr) || cv.height !== Math.round(height * dpr)) { cv.width = Math.round(width * dpr); cv.height = Math.round(height * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const css = getComputedStyle(document.documentElement);
    const col = { PASS: 'rgba(16,25,30,.24)', REVIEW: css.getPropertyValue('--review-dot'), REJECT: css.getPropertyValue('--reject') };
    for (const i of order) {
      const v = verdicts[i] ?? 'PASS';
      const r = v === 'REJECT' ? model.r * 1.12 : model.r;
      g.beginPath();
      g.arc(xy[2 * i], xy[2 * i + 1], r, 0, Math.PI * 2);
      g.fillStyle = col[v];
      g.fill();
      if (v !== 'PASS' && model.r > 3) { g.lineWidth = 1.5; g.strokeStyle = 'rgba(255,255,255,.9)'; g.stroke(); }
    }
    now.current = xy;
  }, [model, order, verdicts, width, height]);

  // A new lot starts at 0 h and settles at the decision point, once.
  useEffect(() => {
    setPlaying(false);
    if (reduced() || hours.length < 2) { setHour(decision); return; }
    setHour(hours[0]);
    const id = setTimeout(() => setHour(decision), 500);
    return () => clearTimeout(id);
  }, [lotNumber, hours, decision]);

  // Travel to the readings of the chosen hour.
  const shown = useRef<{ model: typeof model } | null>(null);
  useEffect(() => {
    if (!model) return;
    const target = model.pos[Math.max(0, (hours as readonly number[]).indexOf(hour))];
    const from = now.current;
    if (!from || from.length !== target.length || shown.current?.model !== model || reduced() || document.hidden) {
      shown.current = { model };
      draw(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const a = from.slice();
    setMoving(true);
    const finish = () => { draw(target); setMoving(false); };
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / MOVE_MS);
      if (k >= 1) { finish(); return; }
      const e = ease(k), xy = new Float32Array(a.length);
      for (let i = 0; i < a.length; i++) xy[i] = a[i] + (target[i] - a[i]) * e;
      draw(xy);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    const guard = setTimeout(finish, MOVE_MS + 400); // frames are paused while a tab is hidden
    return () => { cancelAnimationFrame(raf); clearTimeout(guard); setMoving(false); };
  }, [hour, model, hours, draw]);

  useEffect(() => {
    if (!playing) return;
    const i = (hours as readonly number[]).indexOf(hour);
    if (i >= hours.length - 1) { setPlaying(false); return; }
    const id = setTimeout(() => setHour(hours[i + 1]), hour === hours[0] ? 200 : reduced() ? 1200 : MOVE_MS + HOLD_MS);
    return () => clearTimeout(id);
  }, [playing, hour, hours]);
  const last = hours[hours.length - 1];
  const run = () => {
    if (playing) { setPlaying(false); return; }
    if (hour === last) setHour(hours[0]); else setHour(h => hours[(hours as readonly number[]).indexOf(h) + 1]);
    setPlaying(true);
  };

  if (!model) return <div ref={ref} className="py-16 text-center text-muted">No readings to draw.</div>;
  const { x, median } = model;
  const xy = model.pos[Math.max(0, (hours as readonly number[]).indexOf(hour))];
  const hit = (e: React.MouseEvent) => {
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const mx = e.clientX - b.left, my = e.clientY - b.top;
    let best = -1, d2 = (model.r + 6) ** 2;
    for (let i = 0; i < parts.length; i++) {
      const d = (xy[2 * i] - mx) ** 2 + (xy[2 * i + 1] - my) ** 2;
      if (d < d2) { d2 = d; best = i; }
    }
    return best >= 0 ? best : null;
  };
  const topIdx = topPartId ? parts.findIndex(p => p.partId === topPartId) : -1;
  const tagged = moving ? null : hover ?? (topIdx >= 0 ? topIdx : null);
  const tagX = tagged != null ? xy[2 * tagged] : 0, tagY = tagged != null ? xy[2 * tagged + 1] : 0;
  // Above the dot, not beside it: neighbours with close readings sit left and right.
  const tagCentre = Math.min(Math.max(tagX, 90), width - 90);
  const limitX = limit != null ? x(limit) : null;
  const ticks = logTicks(model.lo, model.hi).filter(t => (limitX == null || Math.abs(x(t) - limitX) > 34));
  const summary = `${parts.length} parts at ${hour} hours. Lot median ${sig(median)} ${unit}${limit != null ? `, datasheet limit ${sig(limit)} ${unit}` : ''}.`;

  return (
    <div>
      <div ref={ref} className="relative overflow-hidden" style={{ height }} data-testid="lot-field" data-hour={hour}>
        <div className="absolute inset-0" style={{ background: 'var(--heat-0)' }} />
        {limitX != null && median != null && (
          <div className="absolute inset-0 transition-opacity duration-1000" style={{ background: heatGradient('to right', Math.min(x(median), limitX - 40), limitX), opacity: hour <= 0 ? 0.45 : hour <= 24 ? 0.7 : 1 }} />
        )}
        <canvas ref={canvas} role="img" aria-label={summary} className={`absolute inset-0 h-full w-full ${hover != null ? 'cursor-pointer' : ''}`}
          onMouseMove={e => !moving && setHover(hit(e))} onMouseLeave={() => setHover(null)}
          onClick={e => { const i = hit(e); if (i != null) onOpen(parts[i].partId); }} />
        <div className="pointer-events-none absolute inset-0 text-sm tabular-nums">
          {limitX != null && limit != null && (
            <div className="absolute bottom-0 top-0 border-l-2 border-ink" style={{ left: limitX }}>
              <span className="absolute right-2.5 top-3 whitespace-nowrap font-semibold">Datasheet limit {sig(limit)} {unit}</span>
            </div>
          )}
          {median != null && <span className={`absolute -translate-x-1/2 whitespace-nowrap ${width < 620 ? 'top-10' : 'top-3'}`} style={{ left: Math.max(x(median), 110) }}>Normal for this lot, {sig(median)} {unit}</span>}
          {ticks.map(t => <span key={t} className="absolute bottom-3 -translate-x-1/2 text-ink/70" style={{ left: x(t) }}>{t}</span>)}
          {tagged != null && parts[tagged] && (
            <span className="absolute whitespace-nowrap rounded bg-ink px-2.5 py-1 font-medium text-white" style={{ left: tagCentre, top: tagY - model.r - 8, transform: 'translate(-50%, -100%)' }}>
              {shortId(parts[tagged].partId, lotNumber)}, {parts[tagged].readings[hour] != null ? `${sig(parts[tagged].readings[hour])} ${unit}` : 'no reading'}
            </span>
          )}
        </div>
      </div>
      <div className="wrap flex flex-wrap items-center gap-x-5 gap-y-3 py-4">
        {hours.length > 2 && (
          <button onClick={run} className="inline-flex w-[148px] items-center justify-center gap-2 rounded-md bg-ink px-4 py-2.5 text-base font-semibold text-white transition hover:bg-[#26333A] active:translate-y-px" data-testid="run-burn-in">
            {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />} {playing ? 'Pause' : 'Run burn-in'}
          </button>
        )}
        <Segmented label="Burn-in hours" value={hour} onChange={h => { setPlaying(false); setHour(h); }} options={hours.map(t => ({ value: t as number, label: `${t} h` }))} />
        <span className="text-muted" aria-live="polite">
          {hour <= DECISION_H ? 'The verdicts use only the 0 h and 24 h readings.' : 'Measured after the decision. The model never saw this.'}
        </span>
      </div>
    </div>
  );
};
