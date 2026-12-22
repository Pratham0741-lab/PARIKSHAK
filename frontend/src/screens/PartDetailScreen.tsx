import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useStore } from '../store/useStore';
import { INTERVALS, PARAMS, PARAM_LABEL, PARAM_UNIT, Param, Verdict, lotLimit, lotParam } from '../data/types';
import { Button, EmptyState, LoadingState, More, Segmented, StatusPill, fmt } from '../components/ui/primitives';
import { PartChart } from '../components/ui/PartChart';
import { robust, valuesAt } from '../lib/lotStats';
import { shortId, sig } from '../lib/heat';
import { PARAM_WORD, driftReason, limitParam, limitReason, outlierReason } from '../lib/plain';

/** Signed bar centred on zero. */
const SignedBar: React.FC<{ label: string; value: number; max: number; text: string }> = ({ label, value, max, text }) => {
  const w = Math.min(1, Math.abs(value) / (max || 1)) * 50;
  return (
    <div className="grid grid-cols-[minmax(130px,42%)_1fr_64px] items-center gap-3 py-1.5">
      <span className="truncate" title={label}>{label}</span>
      <span className="relative h-2 rounded-full bg-wash">
        <span className="absolute inset-y-[-3px] left-1/2 w-px bg-dim" />
        <span className={`absolute inset-y-0 rounded-full ${value >= 0 ? 'bg-reject' : 'bg-dim'}`} style={value >= 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} />
      </span>
      <span className="text-right tabular-nums">{text}</span>
    </div>
  );
};

const CheckRow: React.FC<{ title: string; bad: boolean; children: React.ReactNode; testId?: string }> = ({ title, bad, children, testId }) => (
  <li className="flex gap-3.5 border-t border-line py-4" data-testid={testId}>
    <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${bad ? 'bg-reject text-white' : 'bg-pass-bg text-pass'}`}>
      {bad ? <X size={15} strokeWidth={3} aria-label="Fails" /> : <Check size={15} strokeWidth={3} aria-label="Passes" />}
    </span>
    <div><div className="font-semibold">{title}</div><div className="text-muted">{children}</div></div>
  </li>
);

// A verdict is a screening result, not proof of a defect: say what was seen, never that the part is bad.
const HEADLINE: Record<Verdict, string> = { REJECT: 'looks wrong for its lot', REVIEW: 'needs a second look', PASS: 'behaves like its lot' };

export const PartDetailScreen: React.FC = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { activeLot, parts, predictions, explanations, loadExplanation, selectedPartId, selectPart, navigatePart, openDecisionDialog, config } = useStore();
  const partId = id ? decodeURIComponent(id) : selectedPartId;
  const [revealed, setRevealed] = useState(false);
  const [picked, setPicked] = useState<Param | null>(null);

  // The URL wins when it changes (a click, a link, Back) and once its lot has loaded. Only after that does a
  // new selection (J/K, arrows) change the URL. The selection is read fresh: it may have changed since this render.
  const syncedId = useRef<string | null>(null);
  useEffect(() => {
    if (!id || !partId) return;
    const selected = useStore.getState().selectedPartId;
    if (syncedId.current !== id) {
      if (!parts.some(p => p.partId === partId)) return;
      syncedId.current = id;
      if (selected !== partId) selectPart(partId);
    } else if (selected && selected !== partId) {
      navigate(`/part/${encodeURIComponent(selected)}`, { replace: true });
    }
  }, [id, partId, parts, selectedPartId, selectPart, navigate]);
  useEffect(() => { setRevealed(false); setPicked(null); }, [partId]);

  const part = parts.find(p => p.partId === partId) ?? null;
  const pred = part ? predictions[part.partId] : undefined;
  const exp = part ? explanations[part.partId] : undefined;
  useEffect(() => { if (part) loadExplanation(part.partId); }, [part, loadExplanation]);

  // The picture shows the parameter that caused the flag, unless the inspector picks another one.
  const used = ((activeLot?.sourceDetail?.parameters_used as Param[] | undefined) ?? [...PARAMS]).filter(p => PARAMS.includes(p));
  const cause = exp ? limitParam(exp) ?? (exp.moduleB.flag ? exp.moduleB.driver : exp.moduleA.flag ? (exp.moduleA.topContributor as Param | null) : null) : null;
  const param: Param = picked ?? (cause && used.includes(cause) ? cause : lotParam(activeLot));
  const unit = PARAM_UNIT[param];
  const limit = lotLimit(activeLot, param, config?.datasheetLimits);
  const lot = useMemo(() => INTERVALS.flatMap(t => { const r = robust(valuesAt(parts, param, t)); return r ? [{ t, median: r.median, mad: r.mad }] : []; }), [parts, param]);

  if (!activeLot) return <EmptyState title="No lot loaded" />;
  if (!part) {
    return <EmptyState title={partId ? `${partId} is not in lot ${activeLot.lotNumber}` : 'No part selected'} reason="Pick its lot at the top, or open a part from the lot picture."
      action={<Button onClick={() => navigate('/')}>Back to the lot</Button>} />;
  }

  const name = shortId(part.partId, activeLot.lotNumber);
  const d = pred?.moduleB?.perParam[param] ?? null;
  const readings: Record<number, number | null> = Object.fromEntries(INTERVALS.map(t => [t, part.allReadings.find(r => r.intervalHours === t)?.values[param] ?? null]));
  const later = [96, 168].some(t => readings[t] != null);
  const aZ = (exp?.moduleA.contributions ?? []).flatMap(c => [
    { key: `${c.parameter}-level`, label: PARAM_LABEL[c.parameter], z: c.robustZ },
    { key: `${c.parameter}-growth`, label: `${PARAM_LABEL[c.parameter]}, 24 h change`, z: c.growthZ ?? null },
  ]).filter((x): x is { key: string; label: string; z: number } => x.z != null);
  const bC = (exp?.moduleB.contributions ?? []).filter(c => c.feature !== '__other__').slice(0, 5);
  const maxZ = Math.max(1, ...aZ.map(c => Math.abs(c.z)));
  const maxC = Math.max(1e-9, ...bC.map(c => Math.abs(c.value)));
  const verdict = pred?.verdict;
  const driver = exp?.moduleB.driver ?? param;
  const dd = pred?.moduleB?.perParam[driver];

  return (
    <div className="wrap" data-testid="part-detail">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5 pb-7 pt-9">
        <div>
          <h1 className="headline">{name} {part.insufficientData ? 'has a missing reading.' : verdict ? `${HEADLINE[verdict]}.` : 'has no verdict.'}</h1>
          {part.statusSource === 'inspector' && <div className="mt-3 flex items-center gap-2 text-lg text-muted">Inspector {part.inspector} decided: <StatusPill status={part.status} /></div>}
          {part.firstSignature && <p className="mt-3 text-lg text-review" data-testid="first-signature">{part.firstSignature} signed the release. It counts once a second inspector signs too.</p>}
        </div>
        <div className="flex items-center gap-2">
          <Button aria-label="Previous part" title="Previous part (K)" className="!px-2.5" onClick={() => navigatePart('prev')}><ChevronLeft size={18} /></Button>
          <Button aria-label="Next part" title="Next part (J)" className="!px-2.5" onClick={() => navigatePart('next')}><ChevronRight size={18} /></Button>
          <Button variant="primary" className="ml-2 !px-5" data-testid="open-decision" onClick={() => openDecisionDialog(part.status, [part.partId])}>Decide</Button>
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1fr)_350px]">
        <div>
          <PartChart readings={readings} lot={lot} unit={unit} limit={limit} forecast={d?.forecast168h ?? null} lower={d?.intervalLower ?? null} upper={d?.intervalUpper ?? null} revealed={revealed} />
          <div className="flex flex-wrap items-center gap-4 py-4">
            {later && <Button onClick={() => setRevealed(r => !r)} aria-pressed={revealed} data-testid="reveal">{revealed ? 'Hide what happened' : 'Show what really happened'}</Button>}
            <span className="text-muted">{revealed ? 'Red was measured later. The model never saw it.' : 'The model sees only the first two readings.'}</span>
            {used.length > 1 && <div className="sm:ml-auto"><Segmented label="Parameter" value={param} onChange={setPicked} options={used.map(p => ({ value: p, label: PARAM_LABEL[p] }))} /></div>}
          </div>
        </div>

        <section data-testid="why-flagged" aria-label="Checks">
          {part.insufficientData ? <p className="text-lg text-muted">A 0 h or 24 h reading is missing, so the model gave no score. Measure it again or decide by hand.</p>
            : exp === undefined ? <LoadingState what="the reasons" /> : exp === null ? <p className="text-lg text-muted">Reasons come from the backend. This part has none.</p> : (
              <ul className="border-b border-line">
                <CheckRow title="Compared with its lot" bad={exp.moduleA.flag} testId="check-lot">{outlierReason(exp) ?? 'Its readings sit within the lot.'}</CheckRow>
                <CheckRow title="Drift by 168 hours" bad={exp.moduleB.flag} testId="check-drift">{driftReason(exp, pred) ?? `Rising no faster than the lot${d?.forecast168h != null ? `, towards ${sig(d.forecast168h)} ${unit}` : ''}.`}</CheckRow>
                <CheckRow title="Datasheet limit" bad={limitReason(exp) != null} testId="check-limit">{limitReason(exp) ?? 'Under the limit, now and in the forecast.'}</CheckRow>
              </ul>
            )}
        </section>
      </div>

      {exp && (
        <div className="pb-14 pt-6">
          <More title="Show the maths" testId="evidence">
            <div className="grid gap-x-14 gap-y-8 lg:grid-cols-2">
              <div>
                <h3 className="font-semibold">Compared with its lot</h3>
                <p className="mb-3 text-muted">Score {fmt(exp.moduleA.score)}, flagged from {fmt(exp.moduleA.threshold)}. Distance from the lot's median, in robust z. The score adds up the bars to the right.</p>
                {aZ.map(c => <SignedBar key={c.key} label={c.label} value={c.z} max={maxZ} text={c.z.toFixed(2)} />)}
              </div>
              <div>
                <h3 className="font-semibold">Drift by 168 hours</h3>
                <p className="mb-3 text-muted">
                  Score {fmt(exp.moduleB.score)}, flagged from {fmt(exp.moduleB.thresholdK)}.
                  {dd?.predictedRate != null && ` Forecast rate ${dd.predictedRate.toFixed(4)}, lot's safety slope ${fmt(dd.safetySlope, 4)} ${PARAM_UNIT[driver]}/h.`}
                  {dd?.intervalLower != null && ` 90% range ${fmt(dd.intervalLower)} to ${fmt(dd.intervalUpper)} ${PARAM_UNIT[driver]}.`}
                </p>
                {bC.map(c => <SignedBar key={c.feature} label={c.label} value={c.value} max={maxC} text={c.value.toFixed(3)} />)}
                <p className="mt-2 text-sm text-muted">What pushed the {PARAM_WORD[driver]} forecast up (red) or down, as TreeSHAP values.</p>
              </div>
            </div>
            <h3 className="mt-8 font-semibold">Written justification</h3>
            <p className="mt-1 max-w-[80ch] whitespace-pre-line text-muted">{exp.summary}</p>
          </More>
        </div>
      )}
    </div>
  );
};
