import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { useStore } from '../store/useStore';
import { PARAM_LABEL, PARAM_UNIT, Part, lotLimit, lotParam } from '../data/types';
import { reasonFromVerdict } from '../data/api';
import { Button, EmptyState, HeatBar, Lead, Segmented, StatusPill, int, pct, plural } from '../components/ui/primitives';
import { Column, DataTable } from '../components/ui/DataTable';
import { useNarrow } from '../components/ui/charts';
import { severity } from '../lib/exportCsv';
import { heatPos, shortId, sig } from '../lib/heat';
import { robust, valuesAt } from '../lib/lotStats';

type Filter = 'first' | 'open' | 'high' | 'all';
const FIRST = 10;

/** Flagged parts of the selected lot, worst first. "Undecided" = no inspector decision yet. */
export const ReviewQueueScreen: React.FC = () => {
  const { activeLot, parts, predictions, selectedPartIds, togglePartSelection, selectAllParts, clearPartSelection, openDecisionDialog, config, operating, loadOperating } = useStore();
  const navigate = useNavigate();
  const narrow = useNarrow();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('first');
  const param = lotParam(activeLot);
  const unit = PARAM_UNIT[param];
  const limit = lotLimit(activeLot, param, config?.datasheetLimits);
  const median = useMemo(() => robust(valuesAt(parts, param, 24))?.median ?? null, [parts, param]);
  useEffect(() => clearPartSelection, [clearPartSelection]);
  useEffect(() => { loadOperating(); }, [loadOperating]);

  const queue = useMemo(() => parts.filter(p => {
    const v = predictions[p.partId]?.verdict;
    return v === 'REVIEW' || v === 'REJECT' || p.status !== 'Accept';
  }), [parts, predictions]);
  const isOpen = (p: Part) => p.statusSource !== 'inspector';
  const isReject = (p: Part) => predictions[p.partId]?.verdict === 'REJECT';
  const nOpen = queue.filter(isOpen).length, nReject = queue.filter(isReject).length;
  // A lot can have forty flags. The worst ten come first, because that is where the defects are.
  const first = useMemo(() => new Set([...queue].filter(isOpen).sort((a, b) => (severity(predictions[b.partId]) ?? -1) - (severity(predictions[a.partId]) ?? -1))
    .slice(0, FIRST).map(p => p.partId)), [queue, predictions]);
  const rows = queue.filter(p => {
    if (filter === 'first' && !first.has(p.partId)) return false;
    if (filter === 'open' && !isOpen(p)) return false;
    if (filter === 'high' && !isReject(p)) return false;
    const s = q.trim().toLowerCase();
    return !s || p.partId.toLowerCase().includes(s) || p.reason.toLowerCase().includes(s);
  });

  if (!activeLot) return <EmptyState title="No lot loaded" />;
  const forecast = (p: Part) => predictions[p.partId]?.moduleB?.perParam[param]?.forecast168h ?? null;
  const columns: Column<Part>[] = [
    { key: 'part', header: 'Part', width: 'minmax(90px,1fr)', render: p => <span className="truncate font-semibold tabular-nums">{shortId(p.partId, activeLot.lotNumber)}</span>, sortValue: p => p.partId },
    { key: 'score', header: 'Verdict', width: '100px', render: p => <StatusPill status={predictions[p.partId]?.verdict} />, sortValue: p => severity(predictions[p.partId]) },
    { key: 'reason', header: 'Why', width: 'minmax(180px,2.4fr)', render: p => <span className="truncate text-muted" title={predictions[p.partId]?.verdictReason}>{reasonFromVerdict(predictions[p.partId]?.verdictReason)}</span> },
    { key: 'pred', header: narrow ? 'At 168 h' : `${PARAM_LABEL[param]} forecast, 168 h`, width: narrow ? '88px' : '250px', sortValue: forecast, render: p => (
      <span className="flex items-center gap-4">{!narrow && <HeatBar pos={heatPos(forecast(p), median, limit)} title={limit != null ? `From the lot's median (${sig(median)}) to the limit (${sig(limit)} ${unit})` : undefined} />}<span className="tabular-nums">{sig(forecast(p))} {unit}</span></span>) },
    { key: 'decision', header: 'Inspector', width: '100px', render: p => (p.firstSignature ? <span className="text-review" title={`Signed by ${p.firstSignature}`}>1 of 2 signed</span> : isOpen(p) ? <span className="text-muted">Undecided</span> : <span title={p.inspector}><StatusPill status={p.status} /></span>), sortValue: p => (isOpen(p) ? '' : p.status) },
  ];
  const worth = operating?.budget.find(b => b.k === FIRST);
  const sel = [...selectedPartIds].filter(id => rows.some(r => r.partId === id));
  return (
    <div className="wrap flex flex-1 flex-col pb-8" data-testid="review-queue">
      <Lead title={queue.length === 0 ? 'Nothing to review.' : nOpen === 0 ? 'Every flagged part has a decision.' : `${plural(nOpen, 'part')} ${nOpen === 1 ? 'needs' : 'need'} your decision.`}>
        {queue.length > 0 && (nOpen > FIRST && worth
          ? `Start with the worst ${FIRST}. In our tests ${pct(worth.precision, 0)} of them were truly defective, and they held ${pct(worth.recall, 0)} of a lot's defects.`
          : 'Worst first. Open one to see why it was flagged, or tick several to decide them together.')}
      </Lead>
      {queue.length > 0 && <>
        <div className="flex flex-wrap items-center gap-4 pb-4">
          <Segmented label="Show" value={filter} onChange={setFilter} options={[
            { value: 'first', label: `Worst ${int(first.size)}`, testId: 'chip-first' }, { value: 'open', label: `Undecided ${int(nOpen)}`, testId: 'chip-unassigned' }, { value: 'high', label: `Reject ${int(nReject)}`, testId: 'chip-high' }, { value: 'all', label: `All ${int(queue.length)}`, testId: 'chip-all' }]} />
          <label className="relative">
            <Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
            <input data-search value={q} onChange={e => setQ(e.target.value)} placeholder="Find a part" aria-label="Find a part" className="field w-56 !pl-9" />
          </label>
          {sel.length > 0 && (
            <div className="rise ml-auto flex items-center gap-4">
              <button className="link" onClick={clearPartSelection}>Clear</button>
              <Button variant="primary" onClick={() => openDecisionDialog('Review', sel)} data-testid="bulk-decision">Decide {plural(sel.length, 'part')}</Button>
            </div>
          )}
        </div>
        <DataTable columns={narrow ? columns.filter(c => c.key !== 'reason' && c.key !== 'decision') : columns} rows={rows} rowKey={p => p.partId} height="max(300px, calc(100vh - 440px))" testId="queue-table"
          onOpen={p => navigate(`/part/${encodeURIComponent(p.partId)}`)} initialSort={{ key: 'score', dir: 'desc' }}
          emptyText={(filter === 'open' || filter === 'first') && !q ? 'All decided.' : 'No part matches.'}
          selectable={{ selected: selectedPartIds, toggle: togglePartSelection, setAll: keys => (keys.length ? selectAllParts(keys) : clearPartSelection()) }} />
      </>}
    </div>
  );
};
