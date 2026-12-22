import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { useStore } from '../store/useStore';
import { PARAM_UNIT, lotLimit, lotParam } from '../data/types';
import { reasonFromVerdict } from '../data/api';
import { Button, EmptyState, Lead, StatusPill, int, plural } from '../components/ui/primitives';
import { LotField } from '../components/ui/LotField';
import { anomalyScore } from '../lib/exportCsv';
import { shortId, sig } from '../lib/heat';
import { PARAM_WORD, reasons } from '../lib/plain';

const TOP_N = 3;

/** The lot in one sentence and one picture. */
export const OverviewScreen: React.FC = () => {
  const { activeLot, parts, predictions, config, explanations, loadExplanation } = useStore();
  const navigate = useNavigate();
  const param = lotParam(activeLot);
  const unit = PARAM_UNIT[param];
  const limit = lotLimit(activeLot, param, config?.datasheetLimits);
  const [height, setHeight] = useState(() => Math.max(260, Math.min(430, globalThis.innerHeight - 470)));
  useEffect(() => {
    const f = () => setHeight(Math.max(260, Math.min(430, globalThis.innerHeight - 470)));
    globalThis.addEventListener('resize', f);
    return () => globalThis.removeEventListener('resize', f);
  }, []);

  const n = useMemo(() => {
    const c = { PASS: 0, REVIEW: 0, REJECT: 0, open: 0, overLimit: 0 };
    for (const p of parts) {
      const v = predictions[p.partId]?.verdict;
      if (v) c[v] += 1;
      if (v && v !== 'PASS' && p.statusSource !== 'inspector') c.open += 1;
      if (limit != null && [0, 24].some(t => (p.readings[t] ?? 0) > limit)) c.overLimit += 1;
    }
    return c;
  }, [parts, predictions, limit]);

  const worst = useMemo(() => parts
    .filter(p => ['REJECT', 'REVIEW'].includes(predictions[p.partId]?.verdict ?? ''))
    .sort((a, b) => (anomalyScore(predictions[b.partId]) ?? -1) - (anomalyScore(predictions[a.partId]) ?? -1))
    .slice(0, TOP_N), [parts, predictions]);
  useEffect(() => { worst.forEach(p => loadExplanation(p.partId)); }, [worst, loadExplanation]);

  if (!activeLot) return <EmptyState title="No lot yet" reason="Add a CSV of burn-in readings to start." action={<Button variant="primary" onClick={() => navigate('/ingest')}>Add a lot</Button>} />;
  const open = (id: string) => navigate(`/part/${encodeURIComponent(id)}`);
  const title = n.REJECT + n.REVIEW === 0 ? `Nothing stands out in these ${int(parts.length)} parts.`
    : <>{n.REJECT > 0 && <>{int(n.REJECT)} of {int(parts.length)} parts {n.REJECT === 1 ? 'looks' : 'look'} wrong for this lot.</>}{n.REJECT === 0 && <>{plural(n.REVIEW, 'part')} of {int(parts.length)} need a second look.</>}</>;

  return (
    <div data-testid="overview">
      <div className="wrap">
        <Lead title={title} action={n.open > 0 ? <Button variant="primary" className="!px-5 !py-3" onClick={() => navigate('/review')}>Review {plural(n.open, 'part')} <ArrowRight size={17} aria-hidden /></Button> : undefined}>
          {limit == null ? `Verdicts for ${activeLot.lotNumber} from the first 24 hours.`
            : n.overLimit === 0 ? `Every one is still under the ${sig(limit)} ${unit} ${PARAM_WORD[param]} limit at 24 hours. The datasheet alone would pass them all.`
              : `The ${sig(limit)} ${unit} ${PARAM_WORD[param]} limit alone would catch ${int(n.overLimit)} by 24 hours.`}
        </Lead>
      </div>
      <LotField parts={parts} predictions={predictions} limit={limit} unit={unit} lotNumber={activeLot.lotNumber} height={height} onOpen={open} topPartId={worst[0]?.partId} />
      <div className="wrap">
        <div className="flex flex-wrap items-center gap-x-7 gap-y-2 border-t border-line py-4" data-testid="verdict-counts">
          <span className="flex items-center gap-2"><i className="h-3 w-3 rounded-full bg-reject" aria-hidden /><b className="tabular-nums">{int(n.REJECT)}</b> reject</span>
          <span className="flex items-center gap-2"><i className="h-3 w-3 rounded-full bg-review-dot" aria-hidden /><b className="tabular-nums">{int(n.REVIEW)}</b> review</span>
          <span className="flex items-center gap-2"><i className="h-3 w-3 rounded-full bg-ink/25" aria-hidden /><b className="tabular-nums">{int(n.PASS)}</b> pass</span>
          <Link to="/lot" className="link ml-auto font-semibold">Lot {activeLot.lotNumber} in numbers</Link>
        </div>
        {worst.length > 0 && (
          <section className="pb-14 pt-8" data-testid="priority-alerts">
            <h2 className="heading mb-2">Look at these first</h2>
            {worst.map(p => {
              const why = reasons(explanations[p.partId], predictions[p.partId]);
              return (
                <button key={p.partId} onClick={() => open(p.partId)} className="group grid w-full grid-cols-[84px_110px_1fr_24px] items-center gap-4 border-t border-line py-4 text-left last:border-b hover:bg-wash">
                  <StatusPill status={predictions[p.partId]?.verdict} className="justify-self-start" />
                  <span className="font-semibold tabular-nums">{shortId(p.partId, activeLot.lotNumber)}</span>
                  <span className="text-muted">{why.length ? why.join(' ') : reasonFromVerdict(predictions[p.partId]?.verdictReason)}</span>
                  <ArrowRight size={18} className="transition-transform group-hover:translate-x-1" aria-hidden />
                </button>
              );
            })}
          </section>
        )}
      </div>
    </div>
  );
};
