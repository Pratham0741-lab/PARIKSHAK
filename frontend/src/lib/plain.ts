/** Plain-language reasons built only from the model's own outputs (no fixed claims). */
import { Explanation, PARAM_UNIT, Param, Prediction } from '../data/types';
import { sig } from './heat';

export const PARAM_WORD: Record<Param, string> = { leakage_current_ua: 'leakage', iddq_ma: 'supply current (IDDQ)', propagation_delay_ns: 'propagation delay' };
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** "3.9 times" for large ratios, "12% above" for small ones. */
export function versus(value: number, median: number): string {
  const r = value / median;
  if (r >= 1.5) return `${r.toFixed(1)} times`;
  const p = Math.round((r - 1) * 100);
  return p === 0 ? 'level with' : `${Math.abs(p)}% ${p > 0 ? 'above' : 'below'}`;
}

const change = (x: number) => `${x < 0 ? '−' : '+'}${Math.abs(100 * x).toFixed(1)}%`;

export function outlierReason(e: Explanation | null | undefined): string | null {
  if (!e?.moduleA.flag) return null;
  const c = e.moduleA.contributions.find(x => x.parameter === e.moduleA.topContributor);
  if (c?.growth != null && c.lotGrowth != null && (c.growthZ ?? 0) > Math.max(0, c.robustZ ?? 0)) {
    return `${cap(PARAM_WORD[c.parameter])} moved ${change(c.growth)} in 24 hours. Its lot moved ${change(c.lotGrowth)}.`;
  }
  if (c?.value == null || !c.lotMedian) return 'It does not match its lot.';
  return `${cap(PARAM_WORD[c.parameter])} is ${versus(c.value, c.lotMedian)} the lot's median.`;
}

export function driftReason(e: Explanation | null | undefined, p: Prediction | undefined): string | null {
  if (!e?.moduleB.flag) return null;
  const d = p?.moduleB?.perParam[e.moduleB.driver];
  const word = cap(PARAM_WORD[e.moduleB.driver]);
  return d?.forecast168h != null
    ? `${word} is rising faster than the lot, towards ${sig(d.forecast168h)} ${PARAM_UNIT[e.moduleB.driver]} at 168 h.`
    : `${word} is rising faster than the lot.`;
}

const hit = (o: Record<string, boolean>) => (Object.entries(o).find(([, v]) => v)?.[0] as Param | undefined);
export const limitParam = (e: Explanation): Param | null => hit(e.staticLimit.observedBreach) ?? hit(e.staticLimit.forecastBreach) ?? null;

export function limitReason(e: Explanation | null | undefined): string | null {
  if (!e) return null;
  const seen = hit(e.staticLimit.observedBreach), soon = hit(e.staticLimit.forecastBreach);
  if (seen) return `${cap(PARAM_WORD[seen])} is over the datasheet limit.`;
  return soon ? `${cap(PARAM_WORD[soon])} is forecast to cross the datasheet limit.` : null;
}

export const reasons = (e: Explanation | null | undefined, p: Prediction | undefined): string[] =>
  [limitReason(e), outlierReason(e), driftReason(e, p)].filter((x): x is string => x != null);
