import React, { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../store/useStore';
import { previewCsv, INGEST_HEADER } from '../lib/csvPreview';
import { IngestResult, IngestSummary, PARAM_LABEL, Param } from '../data/types';
import { Upload } from 'lucide-react';
import { InspectorField } from '../components/ui/InspectorField';
import { Button, EmptyState, ErrorState, Lead, More, int, plural } from '../components/ui/primitives';

/**
 * CSV ingest. Validation and imputation rules are the backend's (single implementation):
 * missing cells are imputed with the lot median and flagged (never 0), duplicates and bad rows are
 * rejected, and the stored lot is screened through Modules A and B. A file with several lots is stored
 * and screened as that many lots, because every statistic is relative to a part's own lot.
 */
export const DataIngestScreen: React.FC = () => {
  const navigate = useNavigate();
  const { api, ingestCsv, setActiveLot, mode, auth } = useStore();
  const signedOut = auth.required && !auth.inspector;
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [lotNumber, setLotNumber] = useState('');
  const [validation, setValidation] = useState<IngestSummary | null>(null);
  const [result, setResult] = useState<IngestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unitsConfirmed, setUnitsConfirmed] = useState(false);
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async (text: string, name: string) => {
    setCsv(text);
    setFileName(name);
    setResult(null);
    setError(null);
    setValidation(null);
    setUnitsConfirmed(false);
    setSelectedRow(null);
    try {
      setValidation(await api.validateCsv(text));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const readFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = ev => load(String(ev.target?.result ?? ''), file.name);
    reader.readAsText(file);
  };

  const loadExample = async () => {
    const res = await fetch('/example_ingest.csv');
    await load(await res.text(), 'example_ingest.csv');
  };

  const commit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await ingestCsv(csv, lotNumber || undefined, { filename: fileName || undefined, unitsConfirmed });
      setResult(r);
      setValidation(r.validation);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const rows = csv ? previewCsv(csv) : [];
  const lineAt = (n: number) => {
    // file line n (1-based), found without splitting the whole (possibly 10k+ line) file
    let start = 0;
    for (let k = 1; k < n; k++) {
      const nl = csv.indexOf('\n', start);
      if (nl < 0) return '';
      start = nl + 1;
    }
    const end = csv.indexOf('\n', start);
    return csv.slice(start, end < 0 ? undefined : end).replace(/\r$/, '');
  };
  const openLot = async (lotId: string) => {
    await setActiveLot(lotId);
    navigate('/');
  };
  const verdictText = (x: Record<string, number>) => [['REJECT', 'reject'], ['REVIEW', 'review'], ['PASS', 'pass']].map(([k, w]) => `${x[k] ?? 0} ${w}`).join(', ');
  const v = validation;
  const multiLot = !!v && v.lots.length > 1;
  const done = result?.lotId && result.screening ? result : null;
  const reset = () => { setCsv(''); setFileName(''); setLotNumber(''); setValidation(null); setResult(null); setError(null); setSelectedRow(null); };

  if (mode === 'offline') return <div className="wrap" data-testid="ingest"><EmptyState title="Adding a lot needs the backend" reason="Files are checked, stored and screened on the server. Switch the data source to the backend." /></div>;

  if (done) return (
    <div className="wrap rise pb-14" data-testid="ingest">
      <Lead title={done.lots.length > 1 ? `${int(done.lots.length)} lots screened.` : `${done.lotNumber} is screened.`}
        action={<><Button onClick={reset}>Add another</Button>{done.lots.length <= 1 && <Button variant="primary" onClick={() => navigate('/')}>Open lot</Button>}</>}>
        {plural(done.screening!.nScreened, 'part')}: {verdictText(done.screening!.verdicts)}.
      </Lead>
      {done.screening!.warning && <p className="mb-6 rounded-md bg-review-bg px-4 py-3 text-review" role="status">{done.screening!.warning}</p>}
      {done.lots.length > 1 && (
        <ul className="border-t border-ink" data-testid="ingested-lots">{done.lots.map(l => (
          <li key={l.lotId} className="flex flex-wrap items-baseline justify-between gap-x-6 border-b border-line py-3">
            <button className="link break-all text-left text-lg font-semibold" onClick={() => openLot(l.lotId)}>{l.lotNumber}</button><span className="tabular-nums text-muted">{verdictText(l.screening.verdicts)}</span>
          </li>))}</ul>
      )}
    </div>
  );

  const notes = v ? [
    v.missingColumns.length > 0 && `Missing columns: ${v.missingColumns.join(', ')}.`,
    v.rowsRejected > 0 && `${plural(v.rowsRejected, 'row')} left out${v.duplicatePartIds ? `, ${v.duplicatePartIds} for a repeated part ID` : ''}.`,
    v.nonNumericCells > 0 && `${plural(v.nonNumericCells, 'cell')} not a usable number, treated as missing.`,
    v.imputedCells > 0 && `${plural(v.imputedCells, 'missing value')} shown as the lot median, and marked.`,
    v.insufficientDataParts > 0 && `${plural(v.insufficientDataParts, 'part')} without enough early readings: ${v.insufficientDataParts === 1 ? 'goes' : 'go'} to review, no score.`,
  ].filter((x): x is string => !!x) : [];

  return (
    <div className="wrap pb-14" data-testid="ingest">
      <Lead title={!v ? 'Add a lot.' : !v.ok ? 'This file can\'t be screened yet.' : multiLot ? `${plural(v.lots.length, 'lot')} ready to screen.` : `${plural(v.partsAccepted, 'part')} ready to screen.`}>
        {!v ? 'One CSV, with readings at 0 and 24 hours. Column names and units are worked out for you.' : fileName}
      </Lead>
      <input type="file" ref={fileRef} accept=".csv,text/csv" className="hidden" aria-label="CSV file" onChange={e => { if (e.target.files?.[0]) readFile(e.target.files[0]); e.target.value = ''; }} />

      {!v ? (
        <>
          <button onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); }} onClick={() => fileRef.current?.click()} aria-label="Upload CSV"
            className="flex min-h-[min(44vh,380px)] w-full flex-col items-center justify-center gap-4 rounded-md border-2 border-dashed border-dim bg-surface p-8 transition-colors hover:border-ink">
            <Upload size={34} strokeWidth={1.75} aria-hidden /><span className="heading">{csv && !error ? 'Reading the file…' : 'Drop a CSV here, or click to choose one'}</span>
          </button>
          <div className="mt-5"><button onClick={loadExample} className="link font-semibold">Try it with an example file</button></div>
          {error && <div className="mt-5"><ErrorState message={error} /></div>}
          <div className="mt-8"><More title="What the file can look like">
            <div className="max-w-[72ch] space-y-3 text-muted">
              <p>It needs a part ID and at least one of leakage, IDDQ or delay at 0 h and 24 h. Readings at 96 h and 168 h, lot, temperature and unit are optional.</p>
              <p>One row per part, or one row per reading. Headers can vary (Iddq_0h, I_0, T0, "leakage (nA) 24h"), and nA, mA and ps are converted.</p>
              <p>A file with several lots is stored and screened lot by lot.</p>
              <p className="break-all text-sm">Full header: {INGEST_HEADER.join(', ')}</p>
            </div>
          </More></div>
        </>
      ) : (
        <>
          <div className="grid gap-x-14 gap-y-8 border-t border-ink pt-7 md:grid-cols-[1fr_340px]">
            <div className="space-y-2 text-lg">
              {notes.length === 0 ? <p>Every row was read. Nothing is missing.</p> : notes.map(n => <p key={n}>{n}</p>)}
              {multiLot && (
                <ul className="!mt-5 max-h-[230px] overflow-auto border-t border-line text-base" data-testid="lots-in-file">{v.lots.map(l => (
                  <li key={l.name} className="flex justify-between gap-4 border-b border-line py-2"><span className="truncate font-semibold" title={l.name}>{l.name}</span><span className="whitespace-nowrap text-muted">{plural(l.partsAccepted, 'part')}{l.rowsRejected ? `, ${l.rowsRejected} left out` : ''}</span></li>))}</ul>
              )}
            </div>
            <div className="space-y-4">
              {v.needsUnitConfirmation && (
                <label className="flex cursor-pointer gap-3 rounded-md bg-review-bg px-4 py-3 text-review">
                  <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--ink)]" checked={unitsConfirmed} onChange={e => setUnitsConfirmed(e.target.checked)} data-testid="confirm-units" />
                  <span>The units below are right. <span className="block text-sm">One was converted or looks unusual, so please check.</span></span>
                </label>
              )}
              <input value={lotNumber} onChange={e => setLotNumber(e.target.value)} placeholder={multiLot ? 'Prefix for the lot names (optional)' : 'Lot name (optional)'} aria-label={multiLot ? 'Prefix for the lot names' : 'Lot number'} className="field w-full" />
              {signedOut && <InspectorField />}
              <Button variant="primary" className="w-full !py-3" onClick={commit} disabled={!v.ok || busy || signedOut || (v.needsUnitConfirmation && !unitsConfirmed)}>{busy ? 'Screening…' : multiLot ? `Screen ${v.lots.length} lots` : 'Screen this lot'}</Button>
              <button className="link font-semibold" onClick={reset}>Choose another file</button>
              {error && <ErrorState message={error} />}
            </div>
          </div>
          <div className="mt-10">
            {Object.keys(v.units).length > 0 && (
              <More title="Units" open={v.needsUnitConfirmation} testId="detected-units">
                <table className="w-full max-w-[760px]"><tbody>{Object.entries(v.units).map(([p, u]) => (
                  <tr key={p} className={`border-b border-line [&>td]:py-2 [&>td]:pr-6 ${u.implausible ? 'text-review' : ''}`}>
                    <td className="font-semibold">{PARAM_LABEL[p as Param] ?? p}</td><td>{Object.entries(u.detected).map(([unit, src]) => `${unit} (${src})`).join(', ')}, stored in {u.canonical}</td>
                    <td className="text-right">{u.median_0h_canonical != null && `median at 0 h: ${u.median_0h_canonical} ${u.canonical}`}{u.implausible && ', looks wrong'}</td>
                  </tr>))}</tbody></table>
              </More>
            )}
            {v.issues.length > 0 && (
              <More title="Problems found" hint={int(v.issues.length)} testId="issues">
                {selectedRow != null && <div className="mb-4 overflow-x-auto rounded-md bg-wash p-4 text-sm" data-testid="issue-row"><div className="whitespace-nowrap text-muted">Line 1: {lineAt(1)}</div><div className="whitespace-nowrap font-semibold">Line {selectedRow}: {lineAt(selectedRow) || '(not found)'}</div></div>}
                <ul className="max-h-[320px] overflow-auto">{v.issues.map((iss, i) => (
                  <li key={i} className="border-b border-line"><button onClick={() => setSelectedRow(iss.row)} title="Show this line of the file" className="w-full py-2 text-left hover:bg-wash">
                    <span className={`font-semibold ${iss.severity === 'error' ? 'text-reject' : 'text-review'}`}>Row {iss.row}</span>{iss.partId ? `, ${iss.partId}` : ''}{iss.column ? `, ${iss.column}` : ''}: {iss.message}
                  </button></li>))}</ul>
              </More>
            )}
            <More title="How the columns were read" hint={v.layout ? `${v.layout} layout, ${plural(v.rowsTotal, 'row')}` : undefined}>
              {v.columnMap.length > 0 && <table className="w-full max-w-[900px]" data-testid="parsed-preview"><tbody>{v.columnMap.map(c => (
                <tr key={c.header} className={`border-b border-line [&>td]:py-1.5 [&>td]:pr-6 ${c.role === 'ignored' ? 'text-muted' : ''}`}>
                  <td className="font-semibold">{c.header}</td><td>{c.role === 'reading' ? `${PARAM_LABEL[c.param as Param] ?? c.param}${c.hour != null ? ` at ${c.hour} h` : ''}${c.unit ? `, ${c.unit}` : ''}` : c.role.replace(/_/g, ' ')}{c.note ? `: ${c.note}` : ''}</td><td className="text-sm text-muted">{c.how ?? ''}</td>
                </tr>))}</tbody></table>}
              <div className="mt-6 overflow-x-auto"><div className="mb-2 text-sm text-muted">First {rows.length} lines of the file</div>
                <table className="text-sm tabular-nums"><tbody>{rows.map((r, i) => <tr key={i} className={i === 0 ? 'font-semibold' : ''}>{r.map((c, j) => <td key={j} className="whitespace-nowrap border-b border-line py-1 pr-5">{c === '' ? <span className="text-reject">empty</span> : c}</td>)}</tr>)}</tbody></table></div>
            </More>
          </div>
        </>
      )}
    </div>
  );
};
