import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../store/useStore';
import { Lot } from '../data/types';
import { BarRow, EmptyState, Lead, More, Segmented, int, pct, plural } from '../components/ui/primitives';
import { HIGHLIGHT_Z, highlightThreshold, lotRates } from '../lib/lotStats';

type Metric = 'rejectRate' | 'anomalyRate' | 'driftRate';
const METRICS: { value: Metric; label: string; what: string }[] = [
  { value: 'rejectRate', label: 'Rejected', what: 'rejected' },
  { value: 'anomalyRate', label: 'Unlike their lot', what: 'flagged as unlike their lot' },
  { value: 'driftRate', label: 'Drifting', what: 'flagged for drift' },
];
const rate = (l: Lot, m: Metric) => (m === 'rejectRate' ? (l.totalParts ? l.rejectCount / l.totalParts : null) : lotRates(l)[m]);

/** Every lot side by side: which ones are out of line. */
export const TrendsScreen: React.FC = () => {
  const { lots, activeLot, setActiveLot } = useStore();
  const navigate = useNavigate();
  const [metric, setMetric] = useState<Metric>('rejectRate');
  const [hover, setHover] = useState<string | null>(null);
  const series = useMemo(() => lots.map(l => ({ l, v: rate(l, metric) })).filter((x): x is { l: Lot; v: number } => x.v != null), [lots, metric]);
  const thr = highlightThreshold(series.map(s => s.v));
  const out = thr == null ? [] : series.filter(s => s.v > thr);
  const suppliers = useMemo(() => {
    const g = new Map<string, { n: number; rej: number; lots: number }>();
    for (const l of lots) {
      if (!l.supplier) continue;
      const e = g.get(l.supplier) ?? { n: 0, rej: 0, lots: 0 };
      e.n += l.totalParts; e.rej += l.rejectCount; e.lots += 1;
      g.set(l.supplier, e);
    }
    return [...g.entries()].map(([s, e]) => ({ s, rate: e.n ? e.rej / e.n : 0, ...e })).sort((a, b) => b.rate - a.rate);
  }, [lots]);
  if (lots.length === 0) return <EmptyState title="No lots yet" />;

  const open = async (l: Lot) => { await setActiveLot(l.id); navigate('/'); };
  const max = Math.max(thr ?? 0, ...series.map(s => s.v)) * 1.08 || 1;
  const n = lots.reduce((a, l) => a + l.totalParts, 0);
  const what = METRICS.find(m => m.value === metric)?.what;
  const shown = series.find(s => s.l.id === hover) ?? null;
  return (
    <div className="wrap pb-14" data-testid="trends">
      <Lead title={out.length === 0 ? `No lot stands out among ${int(lots.length)}.` : out.length === 1 ? `${out[0].l.lotNumber} stands out.` : `${int(out.length)} of ${int(lots.length)} lots stand out.`}
        action={<Segmented label="Measure" value={metric} onChange={setMetric} options={METRICS.map(({ value, label }) => ({ value, label }))} />}>
        Share of parts {what} in each lot, {int(n)} parts in all.
      </Lead>
      {series.length === 0 ? <EmptyState title="No counts for this data source" /> : (
        <div data-testid="rate-by-lot">
          <div className="h-7 text-lg" aria-live="polite">
            {shown ? <><b>{shown.l.lotNumber}</b>, {pct(shown.v, 0)} of {plural(shown.l.totalParts, 'part')}</> : <span className="text-muted">Point at a lot, or click to open it.</span>}
          </div>
          <div className="relative mt-3 flex h-[min(44vh,400px)] items-end gap-[3px] border-b-2 border-ink" onMouseLeave={() => setHover(null)}>
            {thr != null && (
              <div className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-dashed border-ink/50" style={{ bottom: `${(100 * thr) / max}%` }}>
                <span className="absolute -top-7 right-0 bg-ground px-1 text-sm text-muted">Out of line above {pct(thr, 0)}</span>
              </div>
            )}
            {series.map(({ l, v }) => (
              <button key={l.id} onMouseEnter={() => setHover(l.id)} onFocus={() => setHover(l.id)} onClick={() => open(l)} aria-label={`${l.lotNumber}, ${pct(v, 0)}`}
                className="group flex h-full min-w-0 flex-1 items-end">
                <span className={`block w-full rounded-t-[2px] transition-[height,background-color] duration-500 ${thr != null && v > thr ? 'bg-reject' : l.id === activeLot?.id ? 'bg-ink' : 'bg-ink/30 group-hover:bg-ink/60'}`} style={{ height: `${Math.max(0.6, (100 * v) / max)}%` }} />
              </button>
            ))}
          </div>
          <div className="flex justify-between gap-6 py-2 text-sm text-muted [&>span]:truncate"><span>{series[0].l.lotNumber}</span><span>{series[series.length - 1].l.lotNumber}</span></div>
        </div>
      )}
      <div className="mt-6">
        {suppliers.length > 0 && (
          <More title="By supplier" testId="suppliers">
            {suppliers.map(s => <BarRow key={s.s} label={`${s.s}, ${plural(s.lots, 'lot')}`} value={s.rate} max={suppliers[0].rate || 1} text={pct(s.rate)} />)}
          </More>
        )}
        <More title="Table of lots" testId="recent-lots">
          <div className="overflow-x-auto"><table className="w-full min-w-[620px]">
            <thead><tr className="border-b border-ink text-right text-sm text-muted [&>th]:py-2 [&>th]:font-semibold"><th className="text-left">Lot</th><th>Parts</th><th>Reject</th><th>Review</th><th>Pass</th><th>Unlike lot</th><th>Drifting</th></tr></thead>
            <tbody>{lots.map(l => (
              <tr key={l.id} className="border-b border-line text-right tabular-nums [&>td]:py-2">
                <td className="text-left"><button className="link font-semibold" onClick={() => open(l)}>{l.lotNumber}</button></td>
                <td>{int(l.totalParts)}</td><td>{int(l.rejectCount)}</td><td>{int(l.reviewCount)}</td><td>{int(l.passCount)}</td><td>{int(l.moduleAFlagCount)}</td><td>{int(l.moduleBFlagCount)}</td>
              </tr>))}</tbody>
          </table></div>
          <p className="mt-4 text-sm text-muted">A lot is out of line above the median of all lots plus {HIGHLIGHT_Z} robust standard deviations. Counts are model verdicts.</p>
        </More>
      </div>
    </div>
  );
};
