import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store/useStore';
import { ModelHealth, PARAMS, PARAM_LABEL, Param } from '../data/types';
import { ModelReport, ScoreBlock, getModelReport, lastModelReport } from '../data/modelApi';
import { BarRow, Button, EmptyState, ErrorState, Lead, LoadingState, More, Segmented, fmt, int, pct, plural } from '../components/ui/primitives';
import { LineChart, ScatterPlot } from '../components/ui/charts';
import { HundredDots } from '../components/ui/HundredDots';
import { ProofTabs } from '../components/ui/ProofTabs';
import { BundleInfo, judgeApi } from '../data/judgeApi';
import { apiFetch } from '../data/auth';
import { sig } from '../lib/heat';

/** Recomputes every visible metric and lot count from the raw rows on the server and compares. */
const Recompute: React.FC = () => {
  const { metrics, lots } = useStore();
  const [res, setRes] = useState<{ ok: boolean; text: string; bad: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const http = await apiFetch('/debug/recompute');
      if (!http.ok) throw new Error(`Recompute failed with HTTP ${http.status}`);
      const r = await http.json();
      const b = r.benchmark;
      const rows: [string, number | null | undefined, number | null | undefined][] = [];
      if (metrics) rows.push(['recall', metrics.recall, b.recall], ['precision', metrics.precision, b.precision], ['F2', metrics.f2, b.f2_score],
        ['weighted cost', metrics.weightedCost, b.weighted_cost], ['TP', metrics.tp, b.true_positives], ['FP', metrics.fp, b.false_positives],
        ['FN', metrics.fn, b.false_negatives], ['TN', metrics.tn, b.true_negatives], ['MAE', metrics.maeLeakage, b.module_b_mae_leakage],
        ['linear MAE', metrics.linearMaeLeakage, b.linear_baseline_mae_leakage]);
      for (const l of lots) {
        const c = r.lots[l.id] ?? { pass: 0, review: 0, reject: 0 };
        rows.push([`${l.lotNumber} pass`, l.passCount, c.pass], [`${l.lotNumber} review`, l.reviewCount, c.review], [`${l.lotNumber} reject`, l.rejectCount, c.reject]);
      }
      const bad = rows.filter(([, s, v]) => s == null || v == null || Math.abs(s - v) >= 1e-4).map(([k, s, v]) => `${k}: shown ${s}, raw ${v}`);
      setRes({ ok: bad.length === 0, bad, text: bad.length ? `${bad.length} of ${rows.length} values differ from raw data` : `all ${rows.length} visible values match raw data` });
    } catch (e) {
      setRes({ ok: false, bad: [], text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-4">
      <Button onClick={run} disabled={busy}>{busy ? 'Checking…' : 'Recompute from raw data'}</Button>
      {res && <span className={`rise font-semibold ${res.ok ? 'text-pass' : 'text-reject'}`} role="status" title={res.bad.join('\n')} data-testid="recompute-result">{res.text}</span>}
    </div>
  );
};

/** "Theirs vs ours" in one line: a figure, what it beats, and by how much. */
const Versus: React.FC<{ label: string; ours: string; theirs: string; note: string; share: number }> = ({ label, ours, theirs, note, share }) => (
  <div>
    <div className="font-semibold">{label}</div>
    <div className="mt-2 flex items-baseline gap-3"><span className="figure text-[34px] leading-none">{ours}</span><span className="text-muted">{theirs}</span></div>
    <div className="mt-4 h-2.5 rounded-full bg-ink/15"><div className="h-full rounded-full bg-ink" style={{ width: `${100 * Math.max(0.01, Math.min(1, share))}%` }} /></div>
    <p className="mt-3 text-muted">{note}</p>
  </div>
);

const TRAIN_ROWS: [string, (b: ScoreBlock) => string][] = [
  ['Recall', b => pct(b.detection.recall)], ['Precision', b => pct(b.detection.precision)], ['F2', b => pct(b.detection.f2)],
  ['168 h leakage error (MAE, µA)', b => fmt(b.regression?.leakage_current_ua?.model.mae, 3)],
  ['168 h leakage error (RMSE, µA)', b => fmt(b.regression?.leakage_current_ua?.model.rmse, 3)],
];

const lotNames = (s: ModelHealth['signs'][number]) => (s.lots ?? []).slice(0, 4).map(l => l.lot_number).join(', ') + ((s.lots?.length ?? 0) > 4 ? ' and more' : '');
function healthText(s: ModelHealth['signs'][number]): string {
  if (s.code === 'READINGS') return s.ok ? `The readings of all ${plural(s.n, 'uploaded lot')} look like the lots it learned from.` : `${plural(s.count ?? 0, 'lot')} of ${int(s.n)} read outside the range it learned from: ${lotNames(s)}.`;
  if (s.code === 'FLAGS') return s.ok ? 'It flags a usual share of parts.' : `It flags an unusual share of parts in ${lotNames(s)}.`;
  if (s.code === 'INTERVALS') return `${pct(s.share, 0)} of ${int(s.n)} measured 168 h values fell inside the forecast range. The target is ${pct(s.target, 0)}.`;
  return `Inspectors cleared ${pct(s.share, 0)} of ${int(s.n)} flagged parts. In testing, ${pct(typeof s.expected === 'number' ? s.expected : null, 0)} of flags were false.`;
}

/** The evidence: how the screening does on lots it was never trained on. */
export const ModelScreen: React.FC = () => {
  const { metrics, costCurves, loadMetrics, operating: op, loadOperating, api, mode, config, lots } = useStore();
  const [report, setReport] = useState<ModelReport | null>(lastModelReport);
  const [err, setErr] = useState<string | null>(null);
  const [fn, setFn] = useState<number | null>(null);
  const [fp, setFp] = useState<number | null>(null);
  const [fiParam, setFiParam] = useState<Param>('leakage_current_ua');
  const [bundles, setBundles] = useState<BundleInfo[] | null>(null);
  const [health, setHealth] = useState<ModelHealth | null>(null);

  useEffect(() => {
    if (mode === 'offline') return;
    loadMetrics();
    loadOperating();
    api.getModelHealth().then(setHealth).catch(() => setHealth(null));
    getModelReport().then(setReport).catch(e => setErr(String(e)));
    judgeApi.listBundles().then(setBundles).catch(() => setBundles([]));
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (metrics && fn == null) { setFn(metrics.fnCost); setFp(metrics.fpCost); } }, [metrics]); // eslint-disable-line react-hooks/exhaustive-deps

  const pairs = useMemo(() => {
    const pts = report?.predicted_vs_actual.points ?? [];
    const withPi = pts.filter(p => p.lo != null && p.hi != null);
    return {
      points: pts.map(p => ({ x: p.pred, y: p.actual })),
      coverage: withPi.length ? withPi.filter(p => p.actual >= (p.lo as number) && p.actual <= (p.hi as number)).length / withPi.length : null,
    };
  }, [report]);

  if (mode === 'offline') return <div className="wrap"><ProofTabs /><EmptyState title="The proof needs the backend" reason="Results come from labelled lots scored on the server. Switch the data source to the backend." /></div>;
  if (err) return <div className="wrap pt-6"><ErrorState message={`Could not load the model report: ${err}`} /></div>;
  if (!metrics || !report) return <LoadingState what="results" />;

  const m = metrics, tr = report.train_optimistic, split = report.split;
  const bad = m.tp + m.fn, good = m.fp + m.tn;
  const flagAll = m.fpCost * good, flagNone = m.fnCost * bad;
  const fi = (report.feature_importance as { per_parameter?: Record<string, { label: string; share: number }[]> }).per_parameter ?? {};
  const curve = costCurves.A;
  const target = config?.intervalCoverageTarget;
  const costs: [string, number][] = [['This model', m.weightedCost], ['Flag every part', flagAll], ['Flag nothing', flagNone]];
  const simulated = split != null && lots.filter(l => l.source === 'SYNTHETIC').length >= split.n_lots;
  const maxCost = Math.max(...costs.map(c => c[1])) || 1;
  const cheaper = m.weightedCost < flagAll;

  return (
    <div className="wrap pb-14" data-testid="model-performance">
      <ProofTabs />
      <Lead className="!pt-6" title={op ? `Catches ${pct(m.recall, 0)} of defective parts at hour 24, ${pct(op.process.recall168h, 0)} by hour 168.` : `Catches ${pct(m.recall, 0)} of defective parts at hour 24.`}>
        Tested on {split ? `${int(split.n_lots)} ${simulated ? 'simulated ' : ''}lots, ${int(split.n_parts)} parts` : `${int(bad + good)} parts`}, each scored by a model that never saw its lot. {op ? 'A part that passes at 24 hours is not released: it stays in burn-in and has a second check at 168.' : 'The cost of catching them: good parts get flagged too.'}
      </Lead>

      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-2" data-testid="decision-bars">
        <HundredDots of="defective" hit={m.tp} total={bad} wrong="rest" hitWord="caught" restWord="missed" color="var(--reject)" testId="dots-defective" />
        <HundredDots of="good" hit={m.fp} total={good} wrong="hit" hitWord="flagged anyway" restWord="passed" color="var(--review-dot)" testId="dots-good" />
      </div>

      <div className="mt-14 grid gap-x-12 gap-y-9 md:grid-cols-3">
        <Versus label="Forecast error at 168 h" ours={`${sig(m.maeLeakage)} µA`} theirs={`straight line: ${sig(m.linearMaeLeakage)} µA`} share={m.maeLeakage / m.linearMaeLeakage}
          note="Mean miss on leakage, forecast from the first 24 hours." />
        <Versus label="Forecast ranges that hold" ours={pct(pairs.coverage, 0)} theirs={target != null ? `target: ${pct(target, 0)}` : ''} share={pairs.coverage ?? 0}
          note="How often the real 168 h value lands inside the range." />
        <Versus label="Cost of mistakes" ours={int(m.weightedCost)} theirs={`flag every part: ${int(flagAll)}`} share={m.weightedCost / flagAll}
          note={`A missed defect counts ${m.fnCost}, a false flag ${m.fpCost}. ${cheaper ? 'Lower than flagging everything.' : 'Not lower than flagging everything.'}`} />
      </div>

      <div className="mt-12">
        {op && <More title="What happens to every part" hint={`${int(op.process.releasedDefective)} defective of ${int(op.process.released)} released`} testId="process">
          <ol className="max-w-[820px]">
            {([['Hour 24, the model', `${int(op.process.flagged24h)} of ${int(op.nParts)} parts flagged for an inspector`, `${int(op.process.caught24h)} of ${int(op.nDefective)} defective parts are among them, 144 hours early.`],
              ['Hour 168, a fixed rule', `${int(op.process.caught168h + op.process.falseAlarms168h)} of the ${int(op.process.passed24h)} that passed are stopped`, `${int(op.process.caught168h)} of these are defective. They looked normal at 24 hours, so no early check could have found them all.`],
              ['Release', `${int(op.process.released)} parts go out`, `${int(op.process.releasedDefective)} of them defective: 1 in ${int(op.process.released / Math.max(1, op.process.releasedDefective))}.`]] as const).map(([when, what, note]) => (
              <li key={when} className="grid gap-x-8 border-b border-line py-4 md:grid-cols-[200px_1fr]"><span className="font-semibold">{when}</span><span><span className="text-lg">{what}</span><span className="block text-muted">{note}</span></span></li>))}
          </ol>
          <p className="mt-3 max-w-[75ch] text-sm text-muted">This assumes the inspector is right about every flagged part. {simulated && 'The defects are simulated and the rule suits them well, so expect less on real lots.'}</p>
        </More>}
        {op && <More title="If there is no time for every flag" hint={`${op.flaggedPerLot} of ${int(op.nParts / op.nLots)} per lot`} testId="review-budget">
          <table className="w-full max-w-[720px]">
            <thead><tr className="border-b border-ink text-right text-sm text-muted [&>th]:py-2 [&>th]:font-semibold"><th className="text-left">Check only the worst</th><th>Truly defective</th><th>Share of all defects found</th></tr></thead>
            <tbody>{op.budget.map(b => <tr key={b.k} className="border-b border-line text-right tabular-nums [&>td]:py-2"><td className="text-left font-semibold">{b.k} parts of a lot</td><td>{pct(b.precision, 0)}</td><td>{pct(b.recall, 0)}</td></tr>)}</tbody>
          </table>
          <p className="mt-3 text-sm text-muted">The review list opens with the worst 10.</p>
        </More>}
        <More title="Is the model still up to date?" hint={health == null || health.status === 'NO_DATA' ? 'no uploaded lots to compare yet' : health.status === 'OK' ? 'yes' : 'check it'} testId="model-health">
          {health == null || health.signs.length === 0 ? <p className="max-w-[70ch] text-muted">Once lots are uploaded, this compares them with the lots the model learned from: their readings, how many parts it flags, how often its forecasts hold and how often inspectors overrule it.</p> : (
            <ul className="max-w-[820px]">{health.signs.map(s => <li key={s.code} className="flex gap-4 border-b border-line py-3"><span className={`w-14 shrink-0 font-semibold ${s.ok ? 'text-pass' : 'text-reject'}`}>{s.ok ? 'Fine' : 'Check'}</span><span>{healthText(s)}</span></li>)}</ul>)}
          {health?.status === 'CHECK' && <p className="mt-4 max-w-[75ch]">Verdicts on these lots deserve less trust. Retrain with <code>run_screening.py --learn-from-decisions</code> once some lots have been accepted or rejected.</p>}
          {health?.ageDays != null && <p className="mt-3 text-sm text-muted">The model in use was trained {health.ageDays === 0 ? 'today' : `${plural(health.ageDays, 'day')} ago`}.</p>}
        </More>
        <More title="Every forecast against what happened" hint={`${int(pairs.points.length)} parts`} testId="pred-vs-actual">
          {pairs.points.length === 0 ? <EmptyState title="No forecasts to compare" /> :
            <ScatterPlot height={380} points={pairs.points} xLabel="forecast at 24 h for 168 h (µA)" yLabel="measured at 168 h (µA)" />}
        </More>
        <More title="What if a missed defect cost more?" hint={`now ${m.fnCost} to ${m.fpCost}`} testId="cost-panel">
          <div className="flex flex-wrap items-end gap-4">
            <label className="text-sm font-semibold">Missed defect<input type="number" min={0} step={1} value={fn ?? ''} onChange={e => setFn(Number(e.target.value))} className="field mt-1 block w-28 font-normal" aria-label="FN weight" /></label>
            <label className="text-sm font-semibold">False flag<input type="number" min={0} step={0.5} value={fp ?? ''} onChange={e => setFp(Number(e.target.value))} className="field mt-1 block w-28 font-normal" aria-label="FP weight" /></label>
            <Button onClick={() => loadMetrics({ fnCost: fn ?? undefined, fpCost: fp ?? undefined })}>Recalculate cost</Button>
          </div>
          <div className="mt-5 max-w-[720px]">{costs.map(([k, v]) => <BarRow key={k} label={k} value={v} max={maxCost} text={int(v)} />)}</div>
          {curve && curve.points.length > 0 && (() => {
            const xs = curve.points.map(p => p.threshold), lo = Math.min(...xs), hi = Math.max(...xs);
            return <div className="mt-6"><LineChart height={260} xLabel="outlier threshold" yLabel="cost of mistakes"
              xTicks={Array.from({ length: 6 }, (_, i) => lo + ((hi - lo) * i) / 5).map(x => ({ x, label: x.toFixed(1) }))}
              series={[{ id: 'cost', label: 'cost at each threshold', color: 'var(--ink)', width: 2, points: curve.points.map(p => ({ x: p.threshold, y: p.weightedCost })) },
                ...(curve.chosenThreshold != null ? [{ id: 'chosen', label: `chosen: ${curve.chosenThreshold.toFixed(2)}`, color: 'var(--heat-4)', points: [{ x: curve.chosenThreshold, y: Math.min(...curve.points.map(p => p.weightedCost)) }] }] : [])]}
              hLines={[{ y: flagAll, label: 'flag every part', color: 'var(--reject)' }]} /></div>;
          })()}
          <p className="mt-4 text-sm text-muted">The thresholds stay as trained; only the price of a mistake changes.</p>
          {op && <div className="mt-8" data-testid="cost-range">
            <h3 className="font-semibold">And if the model were retrained for another price?</h3>
            <p className="mt-1 max-w-[75ch] text-muted">{op.worthUsingUpTo != null
              ? `Nobody has measured the real price. The 24-hour screen saves work while a missed defect costs up to ${op.worthUsingUpTo} times a false flag. Above that, checking every part is as cheap.`
              : 'At no price does the 24-hour screen beat checking every part.'}</p>
            <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[560px] max-w-[820px]">
              <thead><tr className="border-b border-ink text-right text-sm text-muted [&>th]:py-2 [&>th]:pl-4 [&>th]:font-semibold"><th className="!pl-0 text-left">Missed defect to false flag</th><th>Parts flagged</th><th>Caught at 24 h</th><th>Caught by 168 h</th><th>Saved</th></tr></thead>
              <tbody>{op.costRange.map(c => <tr key={c.ratio} className={`border-b border-line text-right tabular-nums [&>td]:py-2 ${c.current ? 'bg-wash font-semibold' : ''}`}><td className="text-left">{c.ratio} to 1{c.current && ', in use'}</td><td>{pct(c.flaggedShare, 0)}</td><td>{pct(c.recall, 0)}</td><td>{pct(c.recall168h, 0)}</td><td>{c.saving > 0 ? pct(c.saving, 0) : 'nothing'}</td></tr>)}</tbody>
            </table></div>
            <p className="mt-3 text-sm text-muted">Saved: compared with flagging every part or none, whichever is cheaper.</p>
          </div>}
        </More>
        <More title="What the forecast looks at" testId="feature-importance">
          {(fi[fiParam] ?? []).length === 0 ? <EmptyState title="No feature importance" reason="The model file is not available." /> : <div className="max-w-[820px]">
            <Segmented label="Parameter" value={fiParam} onChange={setFiParam} options={PARAMS.filter(p => fi[p]).map(p => ({ value: p, label: PARAM_LABEL[p] }))} />
            <div className="mt-4">{fi[fiParam].slice(0, 6).map(f => <BarRow key={f.label} label={f.label} value={f.share} max={fi[fiParam][0].share} text={pct(f.share)} />)}</div>
            <p className="mt-3 text-sm text-muted">Share of LightGBM total gain.</p>
          </div>}
        </More>
        <More title="Exact numbers" hint="recall, precision, thresholds" testId="decision-matrix">
          <table className="w-full max-w-[720px]">
            <thead><tr className="border-b border-ink text-right text-sm text-muted [&>th]:py-2 [&>th]:font-semibold"><th className="text-left">Metric</th><th>Unseen lots</th><th>Training lots</th></tr></thead>
            <tbody>{TRAIN_ROWS.map(([k, f]) => (
              <tr key={k} className="border-b border-line text-right tabular-nums [&>td]:py-2"><td className="text-left">{k}</td><td className="font-semibold">{f({ ...report.held_out, detection: { ...report.held_out.detection, recall: m.recall, precision: m.precision, f2: m.f2 } })}</td><td className="text-muted">{tr ? f(tr) : 'n/a'}</td></tr>))}</tbody>
          </table>
          <p className="mt-4">Caught {int(m.tp)}, <span data-testid="fn-cell">missed {int(m.fn)}</span>, flagged wrongly {int(m.fp)}, passed correctly {int(m.tn)}.</p>
          <p className="mt-2 text-sm text-muted">Trust the first column. Training lots always look better, and are here to show the gap. {split?.method ?? report.protocol}. Thresholds: outlier {fmt(m.thresholds?.threshold_a, 3)}, drift {fmt(m.thresholds?.threshold_b, 3)}, {config?.thresholdStrategy ?? 'n/a'}.</p>
        </More>
        <More title="Are these numbers real?" hint="check them yourself" testId="recompute">
          <p className="mb-4 max-w-[62ch] text-muted">This recalculates every result here, and the verdict counts of every lot, from the stored readings, then compares them with what the screen shows.</p>
          <Recompute />
        </More>
        <More title="Model versions" testId="registry">
          {report.registry.length === 0 ? <EmptyState title="No screening runs" /> : (
            <table className="w-full max-w-[820px]">
              <thead><tr className="border-b border-ink text-left text-sm text-muted [&>th]:py-2 [&>th]:font-semibold"><th>Screening run</th><th>Trained</th><th className="text-right">Recall on unseen lots</th></tr></thead>
              <tbody>{report.registry.map(r => (
                <tr key={r.id} className="border-b border-line [&>td]:py-2"><td title={r.artifact ?? undefined} className="font-semibold">{r.id.slice(0, 8)}{r.current && <span className="ml-2 font-normal text-muted">in use</span>}</td><td>{new Date(r.created_at).toLocaleString()}</td><td className="text-right tabular-nums">{pct(r.held_out_recall)}</td></tr>))}</tbody>
            </table>
          )}
          {bundles && bundles.length > 0 && (
            <table className="mt-8 w-full max-w-[820px]" data-testid="bundles">
              <thead><tr className="border-b border-ink text-left text-sm text-muted [&>th]:py-2 [&>th]:font-semibold"><th>Saved model (.pkl)</th><th>Trained on</th><th className="text-right">Recall on unseen lots</th></tr></thead>
              <tbody>{bundles.map(b => (
                <tr key={b.file ?? b.bundle_id} className="border-b border-line [&>td]:py-2">
                  <td className="font-semibold" title={b.file ?? undefined}>{b.bundle_id ?? b.file}{b.status !== 'ok' ? <span className="ml-2 font-normal text-reject" title={b.status}>invalid</span> : b.current && <span className="ml-2 font-normal text-muted">in use</span>}
                    {b.version_mismatch?.length ? <span className="ml-2 font-normal text-review" title={b.version_mismatch.join('; ')}>other library versions</span> : null}</td>
                  <td>{b.source_file ?? 'n/a'}, {b.n_parts ?? 'n/a'} parts, {b.n_lots ?? 'n/a'} lots</td><td className="text-right tabular-nums">{pct(b.metrics_held_out?.recall)}</td>
                </tr>))}</tbody>
            </table>
          )}
        </More>
      </div>
    </div>
  );
};
