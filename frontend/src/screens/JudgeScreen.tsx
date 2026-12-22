import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { reasonFromVerdict } from '../data/api';
import { judgeApi, JudgeMetrics, JudgeModelInfo, JudgePrediction, JudgeRow } from '../data/judgeApi';
import { Button, EmptyState, ErrorState, Lead, More, fmt, int, pct, plural } from '../components/ui/primitives';
import { ProofTabs } from '../components/ui/ProofTabs';

/**
 * Judge mode: train on a file with 168 h readings (labels optional), predict from 0/24 h files, download the
 * predictions and score them against the truth. Every number comes from the backend; `python -m evaluation.score`
 * reproduces the score exactly (the command is shown).
 */
const FilePick: React.FC<{ id: string; label: string; primary?: boolean; disabled?: boolean; onFile: (text: string, name: string) => void }> = ({ id, label, primary, disabled, onFile }) => {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept=".csv,text/csv" className="hidden" data-testid={`file-${id}`} aria-label={label}
        onChange={e => {
          const f = e.target.files?.[0];
          if (!f) return;
          const r = new FileReader();
          r.onload = ev => onFile(String(ev.target?.result ?? ''), f.name);
          r.readAsText(f);
          e.target.value = '';
        }} />
      <Button variant={primary ? 'primary' : 'secondary'} disabled={disabled} onClick={() => ref.current?.click()}>{label}</Button>
    </>
  );
};

/** "REVIEW: RULE_MODULE_A: long text" -> the short reason used everywhere else; the full text is in the row's details. */
const plainReason = (r: string) => reasonFromVerdict(r.replace(/^(PASS|REVIEW|REJECT):\s*/, ''));

const Step: React.FC<{ n: number; title: string; what: string; actions: React.ReactNode; ready: boolean; children?: React.ReactNode }> = ({ n, title, what, actions, ready, children }) => (
  <section className="grid gap-x-8 gap-y-5 border-t border-ink py-8 md:grid-cols-[72px_1fr]">
    <div className={`figure text-[56px] leading-[0.85] ${ready ? '' : 'text-dim'}`} aria-hidden>{n}</div>
    <div className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="max-w-[52ch]"><h2 className="heading">{title}</h2><p className="mt-1 text-muted">{what}</p></div>
        <div className="flex flex-wrap gap-3">{actions}</div>
      </div>
      {children && <div className="mt-6">{children}</div>}
    </div>
  </section>
);

const Score: React.FC<{ m: JudgeMetrics }> = ({ m }) => {
  const d = m.detection, c = m.confusion_matrix;
  const target = useStore(s => s.config?.intervalCoverageTarget);
  const flagAll = m.trivial_policies.flag_all_parts.weighted_cost;
  const rows: [string, string][] = [
    ['Precision', pct(d.precision)], ['F2', pct(d.f2)], [`Forecast error, MAE (${m.primary_parameter})`, fmt(m.regression.mae, 4)], ['Forecast error, RMSE', fmt(m.regression.rmse, 4)],
    [`Ranges that hold${target != null ? ` (target ${pct(target, 0)})` : ''}`, pct(m.interval.coverage)],
    [`Cost of mistakes (missed ×${d.cost_config.fn_cost}, false flag ×${d.cost_config.fp_cost})`, d.weighted_cost.toFixed(0)], ['Cost of flagging every part', flagAll.toFixed(0)],
  ];
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1"><span className="figure text-[56px] leading-none">{pct(d.recall)}</span><span className="text-lg">of defective parts caught, {int(c.fn)} missed, {plural(c.fp, 'good part')} flagged</span></div>
      {d.weighted_cost >= flagAll && <p className="mt-3 text-review">On this file, flagging every part would cost {d.weighted_cost > flagAll ? 'less than' : 'the same as'} the model: {flagAll.toFixed(0)} against {d.weighted_cost.toFixed(0)}.</p>}
      <details className="mt-4 group">
        <summary className="link inline font-semibold">All scores</summary>
        <div className="mt-4 max-w-[640px]">
          <table className="w-full"><tbody>{rows.map(([k, v]) => <tr key={k} className="border-b border-line [&>td]:py-2"><td>{k}</td><td className="text-right font-semibold tabular-nums">{v}</td></tr>)}</tbody></table>
          <p className="mt-3 tabular-nums" data-testid="confusion-matrix"><span className="mr-5">TP {c.tp}</span><span className="mr-5">FN {c.fn}</span><span className="mr-5">FP {c.fp}</span><span>TN {c.tn}</span></p>
          <p className="mt-1 text-sm text-muted">Scored {m.n_scored} of {m.n_predictions} predicted parts{m.n_excluded_no_truth ? `, ${m.n_excluded_no_truth} without truth left out` : ''}.</p>
        </div>
      </details>
    </div>
  );
};

export const JudgeScreen: React.FC = () => {
  const { mode, setJudgeSource } = useStore();
  const [model, setModel] = useState<JudgeModelInfo | null>(null);
  const [rule, setRule] = useState<{ id: string; text: string } | null>(null);
  const [job, setJob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pred, setPred] = useState<JudgePrediction | null>(null);
  const [score, setScore] = useState<JudgeMetrics | null>(null);
  const [open, setOpen] = useState<JudgeRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const offline = mode === 'offline';

  useEffect(() => {
    const parts = [model ? `UPLOADED: ${model.file} (training)` : null, pred ? `UPLOADED: ${pred.input.file} (prediction)` : null];
    setJudgeSource(parts.filter(Boolean).join(' · ') || null);
  }, [model, pred, setJudgeSource]);

  const bundleRef = useRef<HTMLInputElement>(null);
  const refresh = async () => {
    const r = await judgeApi.model();
    setModel(r.model);
    setRule(r.rule);
  };
  useEffect(() => { if (!offline) refresh().catch(e => setError(String(e))); }, [offline]);

  const guard = (f: () => Promise<void>) => async () => {
    setError(null);
    setBusy(true);
    try { await f(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); setJob(null); }
  };
  const clear = () => { setPred(null); setScore(null); setOpen(null); };

  const train = (text: string, name: string) => guard(async () => {
    const j = await judgeApi.train(text, name);
    setJob(`${name}: ${j.message}`);
    for (;;) {
      await new Promise(r => setTimeout(r, 1500));
      const s = await judgeApi.job(j.id);
      setJob(`${name}: ${s.message}`);
      if (s.state === 'failed') throw new Error(s.message);
      if (s.state === 'done') break;
    }
    clear();
    await refresh();
  })();
  const predict = (text: string, name: string) => guard(async () => { const p = await judgeApi.predict(text, name); clear(); setPred(p); })();
  const scoreTruth = (text: string, name: string) => guard(async () => setScore(await judgeApi.score(text, name)))();
  const download = guard(async () => {
    const { blob, name } = await judgeApi.exportBundle();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
  });

  if (offline) return <div className="wrap"><ProofTabs /><EmptyState title="Testing a file needs the backend" reason="Training and scoring run on the server. Switch the data source to the backend." /></div>;
  const mb = model?.bundle, ex = open?.explanation;
  return (
    <div className="wrap pb-14" data-testid="judge-panel">
      <ProofTabs />
      <Lead className="!pt-6" title="Bring your own lot. Check our claim.">Train on one file, predict another from its first 24 hours, then score us against what really happened.</Lead>
      {error && <div className="pb-6"><ErrorState message={error} /></div>}

      <Step n={1} title="Train" ready what="A CSV with readings up to 168 h. Defect labels are optional."
        actions={<FilePick id="Train on CSV" label="Train on a CSV" primary={!model} disabled={busy} onFile={train} />}>
        {job ? <p className="text-lg" role="status">Training on {job}</p> : model ? (
          <>
            <p className="text-lg" data-testid="trained-on">Trained on <strong>{model.file}</strong>, {model.n_parts} parts, {model.n_lots} lots</p>
            {model.banner?.length > 0 && <div className="mt-3 rounded-md bg-review-bg px-4 py-3 text-review" role="status" data-testid="judge-banner">{model.banner.map(b => <div key={b}>{b}</div>)}</div>}
            {model.flag_rate_warning && <p className="mt-3 text-review" data-testid="flag-rate-chip" title={model.flag_rate_warning}>It flags {pct(model.flag_rate)} of parts, over the {pct(model.max_flag_rate, 0)} guide.</p>}
            <details className="mt-4">
              <summary className="link inline font-semibold">About this model</summary>
              <div className="mt-4 space-y-2">
                <Score m={model.oof_metrics} />
                <p className={model.single_lot ? 'font-semibold text-review' : 'pt-3'}>Estimated on parts it had not seen: {model.evaluation_split}</p>
                <p data-testid="judge-path">Path: <strong>{model.path}</strong>. Labels used for thresholds: <strong>{model.label_source}</strong>.</p>
                <p className="text-muted">Thresholds: outlier {fmt(model.thresholds.threshold_a, 3)}, drift {fmt(model.thresholds.threshold_b, 3)} ({model.thresholds.source}). Parameters: {model.parameters.join(', ')}. File SHA-256 {model.data_sha256.slice(0, 12)}…</p>
                {mb && <p data-testid="bundle-loaded" className="text-muted">Loaded model: {mb.bundle_id}, trained on {mb.source_file ?? 'n/a'}.{mb.version_mismatch.length > 0 && <span className="text-review" data-testid="version-mismatch" title={mb.version_mismatch.join('; ')}> Library versions differ from training.</span>}</p>}
                {rule && <p className="text-muted" data-testid="defect-rule">Without labels, "defective" means ({rule.id}): {rule.text} It is never needed to predict.</p>}
                <div className="flex flex-wrap gap-3 pt-3">
                  <Button onClick={download} disabled={busy} data-testid="export-bundle">Save model (.pkl)</Button>
                  <Button onClick={() => bundleRef.current?.click()} disabled={busy} data-testid="import-bundle">Load model (.pkl)</Button>
                </div>
              </div>
            </details>
          </>
        ) : <button className="link font-semibold" onClick={() => bundleRef.current?.click()} data-testid="import-bundle">Or load a saved model (.pkl)</button>}
        <input ref={bundleRef} type="file" accept=".pkl" className="hidden" data-testid="file-bundle" aria-label="Load model"
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) guard(async () => { await judgeApi.importBundle(f); clear(); await refresh(); })(); }} />
      </Step>

      <Step n={2} title="Predict" ready={!!model} what="A new CSV with 0 h and 24 h readings. Later readings are ignored if they are there."
        actions={<>
          {pred && <a href={judgeApi.exportUrl} className="link self-center font-semibold">Download preds.csv</a>}
          <FilePick id="Predict from CSV" label="Predict a CSV" primary={!!model && !pred} disabled={!model || busy} onFile={predict} />
        </>}>
        {pred && (
          <>
            <p className="text-lg"><strong>{plural(pred.flagged, 'part')} flagged</strong> of {int(pred.input.n_parts)} in {pred.input.file}, {plural(pred.input.n_lots, 'lot')}{pred.input.ignored_intervals.length > 0 && <span className="text-muted">. Ignored: {pred.input.ignored_intervals.join(' h, ')} h</span>}</p>
            <div className="mt-4 max-h-[340px] overflow-auto border-y border-line">
              <table className="w-full">
                <thead className="sticky top-0 bg-ground"><tr className="text-left text-sm text-muted [&>th]:py-2 [&>th]:pr-5 [&>th]:font-semibold"><th>Part</th><th>Flag</th><th className="whitespace-nowrap text-right">Forecast, 168 h</th><th className="text-right">Range</th><th>Why</th></tr></thead>
                <tbody>{[...pred.rows].sort((a, b) => b.Flag - a.Flag || (b.Anomaly_score ?? -Infinity) - (a.Anomaly_score ?? -Infinity)).map(r => (
                  <tr key={r.Part_ID} onClick={() => setOpen(r)} className={`cursor-pointer border-t border-line hover:bg-wash [&>td]:py-2 [&>td]:pr-5 ${open?.Part_ID === r.Part_ID ? 'bg-wash' : ''}`}>
                    <td className="whitespace-nowrap"><button className="font-semibold">{r.Part_ID}</button></td><td className={r.Flag ? 'font-semibold text-reject' : 'text-muted'}>{r.Flag ? 'Flag' : 'Pass'}</td>
                    <td className="text-right tabular-nums">{fmt(r.Predicted_168h, 2)}</td><td className="whitespace-nowrap text-right tabular-nums text-muted">{fmt(r.PI_low, 2)} to {fmt(r.PI_high, 2)}</td>
                    <td className="max-w-[420px] truncate text-muted" title={r.Reason}>{plainReason(r.Reason)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
            {open && ex && (
              <div className="rise mt-4 rounded-md border border-line bg-surface p-5" data-testid="judge-explanation">
                <div className="heading">{open.Part_ID}</div>
                <p className="mt-1">{open.Reason}</p>
                <p className="mt-3 text-sm text-muted">Against its lot: score {fmt(ex.module_a.score, 3)}, threshold {fmt(ex.module_a.threshold, 3)}, mostly {ex.module_a.top_parameter} ({fmt(ex.module_a.value_0_24h_mean, 4)}, lot median {fmt(ex.module_a.lot_median, 4)}, robust z {fmt(ex.module_a.robust_z)}).{ex.module_a.growth != null && ex.module_a.lot_median_growth != null && ` It changed by ${(100 * ex.module_a.growth).toFixed(1)}% in 24 h, its lot by ${(100 * ex.module_a.lot_median_growth).toFixed(1)}%.`}</p>
                <p className="text-sm text-muted">Drift: score {fmt(ex.module_b.score, 3)}, threshold {fmt(ex.module_b.k, 3)}, mostly {ex.module_b.top_parameter} (rate {fmt(ex.module_b.predicted_rate, 5)}, safe slope {fmt(ex.module_b.safety_slope, 5)}).</p>
                <p className="text-sm text-muted">Limit: {ex.static_limit.observed_breach ? 'already crossed' : ex.static_limit.forecast_breach ? 'forecast to be crossed' : 'not crossed, now or in the forecast'}.</p>
              </div>
            )}
          </>
        )}
      </Step>

      <Step n={3} title="Score" ready={!!pred} what={`The same parts with their 168 h readings. Uses the file's labels if it has them, else the rule ${rule?.id ?? 'for unlabelled files'}.`}
        actions={<FilePick id="Upload truth CSV" label="Upload the truth" primary={!!pred && !score} disabled={!pred || busy} onFile={scoreTruth} />}>
        {score && (
          <div className="rise" data-testid="judge-score">
            <Score m={score} />
            <div className="h-6" />
            <More title="Reproduce this score without the website">
              <p className="text-muted">Truth: {score.truth_source}</p>
              <code className="mt-3 block overflow-x-auto rounded-md bg-ink px-4 py-3 text-sm text-white">{score.reproduce_with}</code>
            </More>
          </div>
        )}
      </Step>
    </div>
  );
};
