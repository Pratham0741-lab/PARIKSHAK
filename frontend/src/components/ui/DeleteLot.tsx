import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MIN_COMMENT_LENGTH, useStore } from '../../store/useStore';
import { canLead } from '../../data/auth';
import { InspectorField } from './InspectorField';
import { Button } from './primitives';

/** Removes an uploaded lot that nobody has decided on. The audit log keeps that it existed, who deleted it and why. */
export const DeleteLot: React.FC = () => {
  const { activeLot, parts, auth, deleteLot } = useStore();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!activeLot) return null;
  if (auth.inspector && !canLead(auth)) return <p className="text-muted">Only a lead inspector can delete a lot.</p>;
  if (parts.some(p => p.statusSource === 'inspector' || p.firstSignature)) return <p className="max-w-[70ch] text-muted">Decisions were recorded on this lot, so it stays. A lead inspector can reject the whole lot on the Report screen.</p>;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteLot(typed, reason);
      navigate('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div className="flex max-w-[460px] flex-col gap-4">
      <p>Its parts, readings and verdicts are deleted for good. The audit log keeps the lot number, who deleted it and why. A lot with a recorded decision cannot be deleted.</p>
      <InspectorField />
      <label className="font-semibold">Reason
        <input value={reason} onChange={e => setReason(e.target.value)} className="field mt-1.5 block w-full font-normal" />
      </label>
      <label className="font-semibold">Type {activeLot.lotNumber} to confirm
        <input value={typed} onChange={e => setTyped(e.target.value)} className="field mt-1.5 block w-full font-normal" autoComplete="off" />
      </label>
      {error && <div className="text-reject" role="alert">{error}</div>}
      <Button className="self-start !border-reject !text-reject" onClick={submit} disabled={busy || typed.trim() !== activeLot.lotNumber || reason.trim().length < MIN_COMMENT_LENGTH || (auth.required && !auth.inspector)}>
        {busy ? 'Deleting…' : 'Delete this lot'}</Button>
    </div>
  );
};
