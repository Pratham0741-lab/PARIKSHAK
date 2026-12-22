import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store/useStore';
import { AuditCheck, PARAM_LABEL, PARAM_UNIT, Param, lotParam } from '../data/types';
import { LotConditions } from '../components/common/LotConditions';
import { Button, EmptyState, Lead, More, StatusPill, fmt, int, plural } from '../components/ui/primitives';
import { LotDecisionPanel, OUTCOME_WORD, lotHeadline } from '../components/ui/LotDecisionPanel';
import { shortId } from '../lib/heat';
import { lotCsv } from '../lib/exportCsv';

export const AuditReportScreen: React.FC = () => {
  const { parts, predictions, activeLot, auditEvents, inspector, auth, config, api, lotState, loadLotState } = useStore();
  const param = lotParam(activeLot);
  const [docHash, setDocHash] = useState<string>('computing…');

  const [audit, setAudit] = useState<AuditCheck | null>(null);
  // `parts` is a new list after every decision or upload, so the lot's state is asked for again then.
  useEffect(() => { loadLotState(); api.verifyAuditLog().then(setAudit).catch(() => setAudit(null)); }, [parts, api, loadLotState]);

  const counts = useMemo(() => ({
    accept: parts.filter(p => p.status === 'Accept').length,
    review: parts.filter(p => p.status === 'Review').length,
    reject: parts.filter(p => p.status === 'Reject').length,
    byInspector: parts.filter(p => p.statusSource === 'inspector').length,
  }), [parts]);
  const total = parts.length || 1;
  const flagged = parts.filter(p => p.isFlagged);

  const csvRows = useMemo(() => lotCsv(activeLot, parts, predictions), [activeLot, parts, predictions]);

  // Hash of the exact exported content (not a placeholder): changes whenever any row changes.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csvRows));
        const hex = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
        if (!cancelled) setDocHash(hex);
      } catch {
        if (!cancelled) setDocHash('unavailable (Web Crypto not supported in this context)');
      }
    })();
    return () => { cancelled = true; };
  }, [csvRows]);

  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([csvRows], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeLot?.lotNumber || 'lot'}_screening_report.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!activeLot) return <EmptyState title="No lot loaded" />;
  const cost = (x: number | undefined) => (x == null || Number.isNaN(x) ? 'n/a' : x);
  return (
    <div className="wrap pb-14" data-testid="reports">
      <div className="no-print">
        <Lead title={lotHeadline(lotState)}
          action={<><Button onClick={exportCsv}>Export CSV</Button><Button variant="primary" onClick={() => window.print()}>Print</Button></>}>
          {counts.byInspector === 0 ? 'No inspector decision yet, so every verdict below is the model\'s.' : `${int(counts.byInspector)} decided by an inspector. The rest are the model's verdicts.`}
        </Lead>
        <LotDecisionPanel />
      </div>
      <article className="mx-auto min-h-[1100px] max-w-[860px] border border-line bg-white px-6 py-10 sm:py-12 sm:px-14 print:border-0 print:p-0" aria-label="Report preview">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-ink pb-6">
          <div><div className="text-sm font-semibold text-muted">PARIKSHAK, burn-in screening report</div><h2 className="headline !text-[34px] mt-1">{activeLot.lotNumber}</h2></div>
          <div className="text-sm text-muted sm:text-right">{new Date().toLocaleString()}<br />{plural(parts.length, 'part')}<br />{api.description}</div>
        </header>
        <div className="grid grid-cols-3 gap-6 py-7">
          {([['Reject', counts.reject, 'text-reject'], ['Review', counts.review, 'text-review'], ['Pass', counts.accept, 'text-pass']] as const).map(([k, n, c]) => (
            <div key={k}><div className={`figure text-[44px] leading-none ${c}`}>{int(n)}</div><div className="mt-1">{k}, {((n / total) * 100).toFixed(1)}%</div></div>))}
        </div>

        <h3 className="heading border-t border-line pt-6">Flagged parts</h3>
        <div className="overflow-x-auto print:overflow-visible"><table className="mt-3 w-full min-w-[560px] text-sm">
          <thead><tr className="border-b border-ink text-left text-muted [&>th]:py-2 [&>th]:pr-4 [&>th]:font-semibold"><th>Part</th><th className="text-right">24 h, {PARAM_UNIT[param]}</th><th className="whitespace-nowrap text-right">168 h forecast</th><th>Reason</th><th>Status</th></tr></thead>
          <tbody>{flagged.slice(0, 40).map(p => (
            <tr key={p.id} className="border-b border-line [&>td]:py-1.5 [&>td]:pr-4">
              <td className="whitespace-nowrap font-semibold">{shortId(p.partId, activeLot.lotNumber)}</td><td className="text-right tabular-nums">{fmt(p.readings[24])}</td>
              <td className="text-right tabular-nums">{fmt(predictions[p.partId]?.moduleB?.perParam[param]?.forecast168h)}</td><td className="text-muted">{p.reason}</td><td><StatusPill status={p.status} /></td>
            </tr>))}</tbody>
        </table></div>
        {flagged.length > 40 && <p className="mt-3 text-sm text-muted">{flagged.length - 40} more in the CSV.</p>}

        {lotState && <>
          <h3 className="heading mt-10 border-t border-line pt-6">Lot decision</h3>
          <div className="mt-3 space-y-1 text-sm">
            <p className="text-base font-semibold">{lotState.decision ? `The lot is ${OUTCOME_WORD[lotState.decision.outcome]}.` : 'No decision yet.'}</p>
            {lotState.decision && <p>{lotState.decision.decidedBy}{lotState.decision.verified ? ' (signed in)' : ' (ID not checked)'}, {new Date(lotState.decision.decidedAt).toLocaleString()}: {lotState.decision.notes}</p>}
            <p>168-hour check: {int(lotState.checked)} of {plural(lotState.nParts, 'part')} measured, {int(lotState.failed)} failed.</p>
            <p>Rejected: {int(lotState.rejected)} ({lotState.rejectedPercent.toFixed(1)}%). This site accepts a lot with up to {lotState.limitPercent}%.</p>
            {lotState.blockers.length > 0 && <p>Still open: {lotState.blockers.map(b => b.text).join('; ')}.</p>}
          </div>
        </>}

        <h3 className="heading mt-10 border-t border-line pt-6">How it was screened</h3>
        <div className="mt-3 space-y-1 text-sm">
          <p><LotConditions lot={activeLot} /></p>
          <p>Datasheet limits: {config ? Object.entries(config.datasheetLimits).map(([k, v]) => `${PARAM_LABEL[k as Param] ?? k} ${v} ${PARAM_UNIT[k as Param] ?? ''}`).join(', ') : 'n/a'}</p>
          <p>A missed defect counts {cost(config?.fnCost)}, a false flag {cost(config?.fpCost)}. Threshold strategy: {config?.thresholdStrategy ?? 'n/a'}</p>
          <p>Model run: {config?.latestRun ? `${config.latestRun.id}, ${new Date(config.latestRun.createdAt).toLocaleString()}` : 'n/a'}</p>
          <p className="text-muted">{config?.latestRun?.protocol}</p>
        </div>

        <div className="mt-12 grid grid-cols-3 gap-8 text-sm">
          {[['Inspector ID', auth.inspector?.badge_id ?? (auth.required ? '' : inspector)], ['Signature', ''], ['Date', '']].map(([k, v]) => <div key={k}><div className="h-7 border-b border-ink font-semibold">{v}</div><div className="mt-1 text-muted">{k}</div></div>)}
        </div>
        <p className="mt-10 break-all text-xs text-muted">SHA-256 of the CSV export: {docHash}</p>
        {audit?.headHash && <p className="mt-1 break-all text-xs text-muted" data-testid="audit-head">Audit log at printing: {plural(audit.events, 'entry', 'entries')}, {audit.intact ? 'chain unbroken' : `chain broken at entry ${audit.firstBrokenSeq}`}, last hash {audit.headHash}</p>}
      </article>

      <div className="no-print mt-12">
        {audit && !audit.intact && <div className="mb-6 rounded-md bg-reject-bg px-4 py-3 text-reject" role="alert">The audit log was changed after it was written: entry {audit.firstBrokenSeq} no longer matches its hash.</div>}
        <More title="Audit log" hint={auditEvents.length ? plural(auditEvents.length, 'entry', 'entries') : 'nothing yet'} testId="audit-log">
          {audit?.intact && <p className="mb-3 text-muted">Nobody has changed an entry: all {int(audit.events)} match their hash chain. The last hash is printed on the report, so a copy on paper can prove it later.</p>}
          {auditEvents.length === 0 ? <p className="text-muted">Decisions on this lot will be listed here, with who made them and why.</p> : (
            <ul>{auditEvents.map(e => (
              <li key={e.id} className="grid gap-x-8 border-b border-line py-3 md:grid-cols-[220px_1fr]"><span className="text-muted">{new Date(e.timestamp).toLocaleString()}</span><span><strong>{e.action}</strong>, {e.actor}<span className="block text-muted">{e.details}</span></span></li>))}</ul>
          )}
        </More>
      </div>
    </div>
  );
};
