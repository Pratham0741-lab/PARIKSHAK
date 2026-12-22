import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MIN_COMMENT_LENGTH, useStore } from '../../store/useStore';
import { canLead } from '../../data/auth';
import { LotOutcome, LotState } from '../../data/types';
import { shortId } from '../../lib/heat';
import { PARAM_WORD } from '../../lib/plain';
import { FilePick } from './FilePick';
import { InspectorField } from './InspectorField';
import { Button, Segmented, int, plural } from './primitives';

export const OUTCOME_WORD: Record<LotOutcome, string> = { ACCEPTED: 'accepted', HELD: 'on hold', REJECTED: 'rejected' };
const FAILED_WORD = { LIMIT: 'over the datasheet limit', DRIFT: 'rose more than its lot', LEVEL: 'far above its lot' } as const;

/** The report's headline: where the lot stands. */
export function lotHeadline(s: LotState | null): string {
  if (!s) return 'The record for this lot.';
  if (s.decision) return `This lot is ${OUTCOME_WORD[s.decision.outcome]}.`;
  if (s.canAccept) return 'This lot can be accepted.';
  return s.blockers.length === 1 ? 'One thing stands between this lot and acceptance.' : `${int(s.blockers.length)} things stand between this lot and acceptance.`;
}

/** What blocks the lot, the 168 h check, and the accept / hold / reject decision. */
export const LotDecisionPanel: React.FC = () => {
  const { activeLot, lotState: s, auth, openDecisionDialog, decideLot, addReadings } = useStore();
  const [outcome, setOutcome] = useState<LotOutcome>('HELD');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { setOutcome('HELD'); setNotes(''); setError(null); setNote(null); }, [activeLot?.id]);
  if (!activeLot || !s) return null;

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try { await f(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const upload = (csv: string, name: string) => run(async () => {
    const r = await addReadings(csv, name);
    setNote(`${plural(r.added, 'reading')} added at ${r.hours.map(h => `${h} h`).join(' and ')}.${r.nUnknownParts ? ` ${plural(r.nUnknownParts, 'part')} in the file ${r.nUnknownParts === 1 ? 'is' : 'are'} not in this lot.` : ''}${r.nIncomplete ? ` ${plural(r.nIncomplete, 'incomplete row')} left out.` : ''}`);
  });
  const closed = s.decision?.outcome === 'ACCEPTED' || s.decision?.outcome === 'REJECTED';
  const choices: LotOutcome[] = closed ? ['HELD'] : ['ACCEPTED', 'HELD', 'REJECTED'];
  const missing = s.blockers.some(b => b.code === 'FINAL_READINGS');

  return (
    <section className="no-print pb-10" data-testid="lot-decision" aria-label="Lot decision">
      {s.decision && <p className="pb-6 text-lg text-muted">{s.decision.decidedBy}, {new Date(s.decision.decidedAt).toLocaleString()}: {s.decision.notes}{!s.decision.verified && ' (ID not checked)'}</p>}
      {!closed && s.blockers.length > 0 && (
        <ul className="border-b border-line" data-testid="lot-blockers">{s.blockers.map(b => (
          <li key={b.code} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line py-4">
            <span className="min-w-0 flex-1 text-lg">{b.text}</span>
            {['UNDECIDED', 'SECOND_SIGNATURE', 'RETEST'].includes(b.code) && <Link to="/review" className="link font-semibold">Review them</Link>}
            {b.code === 'FINAL_READINGS' && <FilePick id="later-readings" label="Add 168 h readings" disabled={busy} onFile={upload} />}
            {b.code === 'FINAL_CHECK' && <Button onClick={() => openDecisionDialog('Reject', s.finalFailures.map(f => f.partId))}>Decide {plural(s.finalFailures.length, 'part')}</Button>}
          </li>))}</ul>
      )}
      {!closed && s.finalFailures.length > 0 && (
        <ul className="mt-4 grid gap-x-10 sm:grid-cols-2" data-testid="final-failures">{s.finalFailures.slice(0, 12).map(f => (
          <li key={f.id} className="flex gap-4 py-1.5"><Link to={`/part/${encodeURIComponent(f.partId)}`} className="link font-semibold tabular-nums">{shortId(f.partId, activeLot.lotNumber)}</Link>
            <span className="text-muted">{PARAM_WORD[f.parameter]} {FAILED_WORD[f.reason]}</span></li>))}
          {s.finalFailures.length > 12 && <li className="py-1.5 text-muted">and {s.finalFailures.length - 12} more</li>}</ul>
      )}
      <p className="mt-5 max-w-[75ch] text-muted" data-testid="final-check">
        168-hour check: {int(s.checked)} of {plural(s.nParts, 'part')} measured, {int(s.failed)} failed{s.failedAfterPass > 0 ? `, ${int(s.failedAfterPass)} of them passed at 24 hours` : ''}. A fixed rule compares each part with its lot and its limit; the model has no say.
        {s.pulledEarly > 0 && ` ${plural(s.pulledEarly, 'part')} left burn-in early, up to 144 hours each.`}
        {!missing && s.checked < s.nParts && ' Rejected parts need no 168 h reading.'}
      </p>
      {note && <p className="mt-4 font-semibold text-pass" role="status">{note}</p>}
      {error && <p className="mt-4 text-reject" role="alert">{error}</p>}

      {auth.inspector && !canLead(auth) ? <p className="mt-6 text-muted">A lead inspector accepts or rejects the lot.</p> : (
        <div className="mt-7 grid max-w-[860px] items-end gap-5 md:grid-cols-[auto_1fr_auto]">
          <div><div className="mb-1.5 font-semibold">{closed ? 'Reopen it' : 'Decide on the lot'}</div>
            <Segmented label="Lot decision" value={closed ? 'HELD' : outcome} onChange={setOutcome} options={choices.map(o => ({ value: o, label: { ACCEPTED: 'Accept', HELD: 'Hold', REJECTED: 'Reject' }[o], testId: `lot-${o.toLowerCase()}` }))} /></div>
          <label className="font-semibold">Reason
            <input value={notes} onChange={e => setNotes(e.target.value)} className="field mt-1.5 block w-full font-normal" data-testid="lot-reason" /></label>
          <Button variant="primary" data-testid="lot-submit" onClick={() => run(async () => { await decideLot(closed ? 'HELD' : outcome, notes); setNotes(''); })}
            disabled={busy || notes.trim().length < MIN_COMMENT_LENGTH || (auth.required && !auth.inspector) || (!closed && outcome === 'ACCEPTED' && !s.canAccept)}>{busy ? 'Saving…' : 'Record'}</Button>
          <div className="md:col-span-3"><div className="max-w-[340px]"><InspectorField /></div>
            {!closed && outcome === 'ACCEPTED' && !s.canAccept && <p className="mt-3 text-muted">Accept opens once nothing is left on the list above.</p>}</div>
        </div>
      )}
    </section>
  );
};
