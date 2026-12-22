import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useStore } from '../store/useStore';
import { INTERVALS, PARAMS, PARAM_LABEL, PARAM_UNIT, Param, lotParam } from '../data/types';
import { EmptyState, Lead, More, Segmented, int, pct } from '../components/ui/primitives';
import { outsideFraction, ROBUST_Z_CUT, robust, valuesAt } from '../lib/lotStats';
import { sig } from '../lib/heat';
import { PARAM_WORD } from '../lib/plain';

/** One lot in numbers: its normal level at each reading, and a what-if on the outlier threshold. */
export const LotAnalysisScreen: React.FC = () => {
  const { activeLot, parts, predictions } = useStore();
  const used = useMemo(() => ((activeLot?.sourceDetail?.parameters_used as Param[] | undefined) ?? [...PARAMS]).filter(p => PARAMS.includes(p)), [activeLot]);
  const first = lotParam(activeLot);
  const [param, setParam] = useState<Param>(first);
  useEffect(() => setParam(first), [first]);
  const unit = PARAM_UNIT[param];
  const perT = useMemo(() => INTERVALS.map(t => { const v = valuesAt(parts, param, t); return { t, r: robust(v), out: outsideFraction(v) }; }).filter(x => x.r), [parts, param]);

  const production = useMemo(() => Object.values(predictions).find(p => p.moduleA?.threshold != null)?.moduleA?.threshold ?? null, [predictions]);
  const [thr, setThr] = useState(2);
  useEffect(() => { if (production != null) setThr(Number(production.toFixed(2))); }, [production]);
  // The model's own statistic: the sum of positive robust z over the parameters present.
  const scores = useMemo(() => parts.flatMap(p => {
    const z = Object.entries(predictions[p.partId]?.moduleA?.robustZ ?? {}).filter(([k]) => used.includes(k as Param)).map(([, v]) => v as number);
    return z.length ? [z.reduce((a, v) => a + Math.max(0, v), 0)] : [];
  }), [parts, predictions, used]);
  const flagged = parts.filter(p => predictions[p.partId]?.moduleA?.flag).length;
  const drift = parts.filter(p => predictions[p.partId]?.moduleB?.flag).length;
  const whatIf = scores.filter(s => s >= thr).length;

  if (!activeLot) return <EmptyState title="No lot loaded" />;
  const at24 = perT.find(x => x.t === 24)?.r;
  return (
    <div className="wrap pb-14" data-testid="lot-analysis">
      <Link to="/" className="mt-6 inline-flex items-center gap-1.5 text-muted hover:text-ink"><ArrowLeft size={16} aria-hidden /> {activeLot.lotNumber}</Link>
      <Lead className="!pt-3" title={at24 ? `A normal part here reads ${sig(at24.median)} ${unit}.` : 'This lot has no 24 h readings.'}
        action={used.length > 1 ? <Segmented label="Parameter" value={param} onChange={setParam} options={used.map(p => ({ value: p, label: PARAM_LABEL[p] }))} /> : undefined}>
        {at24 && `Half the lot is within ${sig(at24.mad)} ${unit} of that ${PARAM_WORD[param]} at 24 hours.`}
      </Lead>
      <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-lg" data-testid="per-time-bars">
        <thead><tr className="border-b border-ink text-right text-sm text-muted [&>th]:py-2 [&>th]:font-semibold"><th className="text-left">Burn-in</th><th>Normal level (median)</th><th>Typical spread (MAD)</th><th>Far from the lot</th></tr></thead>
        <tbody>{perT.map(({ t, r, out }) => (
          <tr key={t} className="border-b border-line text-right tabular-nums [&>td]:py-4">
            <td className="text-left font-semibold">{t} h</td><td><span className="figure text-xl">{sig(r!.median)}</span> {unit}</td><td>± {sig(r!.mad)} {unit}</td><td>{pct(out, 0)} of parts</td>
          </tr>))}</tbody>
      </table></div>
      <p className="py-4 text-sm text-muted">Far means more than {ROBUST_Z_CUT} robust standard deviations from the median. Verdicts use 0 h and 24 h only.</p>
      <div className="mt-4">
        <More title="What if the outlier threshold moved?" hint={`${int(flagged)} unlike the lot, ${int(drift)} drifting`} testId="module-a-whatif">
          <div className="flex flex-wrap items-center gap-x-10 gap-y-4">
            <label className="min-w-[220px] flex-1">
              <span className="flex justify-between"><span className="font-semibold">Threshold {thr.toFixed(2)}</span><span className="text-muted">the model uses {production != null ? production.toFixed(2) : 'n/a'}</span></span>
              <input type="range" min={0} max={10} step={0.05} value={thr} onChange={e => setThr(Number(e.target.value))} className="mt-3 block w-full accent-[var(--ink)]" aria-label="Outlier threshold" />
            </label>
            <div data-testid="whatif-count"><span className="figure text-[44px] leading-none">{int(whatIf)}</span> <span className="text-muted">of {int(scores.length)} parts would be flagged</span></div>
          </div>
          <p className="mt-4 text-sm text-muted">Only a what-if. It changes no verdict.</p>
        </More>
      </div>
    </div>
  );
};
