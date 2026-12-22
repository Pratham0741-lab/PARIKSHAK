import { scaleLog } from 'd3';

/**
 * The heat scale: where a reading sits between its lot's median (0, cool) and the datasheet limit (1, hot).
 * Logarithmic, because drift multiplies a reading; the same distance always means the same factor.
 */
export function heatPos(v: number | null | undefined, median: number | null | undefined, limit: number | null | undefined): number | null {
  if (v == null || limit == null || !Number.isFinite(v) || v <= 0 || limit <= 0) return null;
  const lo = median != null && median > 0 && median < limit ? median : limit / 100;
  return Math.max(0, Math.min(1, Math.log(v / lo) / Math.log(limit / lo)));
}

const STOPS: [number, string][] = [[0, 'var(--heat-0)'], [0.4, 'var(--heat-1)'], [0.68, 'var(--heat-2)'], [0.87, 'var(--heat-3)'], [1, 'var(--heat-4)']];

/** CSS gradient with the scale's ends at the given pixel positions along the axis. */
export function heatGradient(direction: 'to right' | 'to top', fromPx: number, toPx: number): string {
  return `linear-gradient(${direction}, ${STOPS.map(([p, c]) => `${c} ${(fromPx + p * (toPx - fromPx)).toFixed(1)}px`).join(', ')})`;
}
export const HEAT_CSS = `linear-gradient(to right, ${STOPS.map(([p, c]) => `${c} ${p * 100}%`).join(', ')})`;

/** Round axis values (1, 2, 5, 10, …) inside a log domain; finer steps when the domain spans less than a factor of 4. */
export function logTicks(lo: number, hi: number): number[] {
  if (hi / lo < 4) {
    const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].find(s => (hi - lo) / s <= 6) ?? (hi - lo) / 5;
    const out: number[] = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(Number(t.toPrecision(6)));
    return out;
  }
  return scaleLog().domain([lo, hi]).ticks().filter(t => /^[125]/.test(t.toExponential()));
}

/** Part ID without the lot number in front of it. */
export const shortId = (partId: string, lotNumber: string | null | undefined): string =>
  lotNumber && partId.startsWith(`${lotNumber}-`) ? partId.slice(lotNumber.length + 1) : partId;

/** Readable number: 3 significant figures, no exponent. */
export const sig = (x: number | null | undefined): string => {
  if (x == null || !Number.isFinite(x)) return 'n/a';
  const a = Math.abs(x);
  return x.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3);
};
