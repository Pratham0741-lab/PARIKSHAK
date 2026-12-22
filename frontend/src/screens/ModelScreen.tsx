import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store/useStore';
import { PARAMS, PARAM_LABEL, Param } from '../data/types';
import { ModelReport, ScoreBlock, getModelReport, lastModelReport } from '../data/modelApi';
import { BarRow, Button, EmptyState, ErrorState, Lead, LoadingState, More, Segmented, fmt, int, pct } from '../components/ui/primitives';
import { LineChart, ScatterPlot } from '../components/ui/charts';
import { HundredDots } from '../components/ui/HundredDots';
import { ProofTabs } from '../components/ui/ProofTabs';
import { BundleInfo, judgeApi } from '../data/judgeApi';
import { DEFAULT_API_URL } from '../data/api';
import { sig } from '../lib/heat';

/** Recomputes every visible metric and lot count from the raw rows on the server and compares. */
const Recompute: React.FC = () => {
  const { metrics, lots } = useStore();
  const [res, setRes] = useState<{ ok: boolean; text: string; bad: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const http = await fetch(`${DEFAULT_API_URL}/debug/recompute`);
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

/** The evidence: how the screening does on lots it was never trained on. */
export const ModelScreen: React.FC = () => {
  const { metrics, costCurves, loadMetrics, mode, config, lots } = useStore();
  const [report, setReport] = useState<ModelReport | null>(lastModelReport);
  const [err, setErr] = useState<string | null>(null);
  const [fn, setFn] = useState<number | null>(null);
  const [fp, setFp] = useState<number | null>(null);
  const [fiParam, setFiParam] = useState<Param>('leakage_current_ua');
  const [bundles, setBundles] = useState<BundleInfo[] | null>(null);

  useEffect(() => {
    if (mode === 'offline') return;
    loadMetrics();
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
      <Lead className="!pt-6" title={`Catches ${pct(m.recall, 0)} of defective parts at hour 24.`}>
        Tested on {split ? `${int(split.n_lots)} ${simulated ? 'simulated ' : ''}lots, ${int(split.n_parts)} parts` : `${int(bad + good)} parts`}, each scored by a model that never saw its lot. The cost of catching them: good parts get flagged too.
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
