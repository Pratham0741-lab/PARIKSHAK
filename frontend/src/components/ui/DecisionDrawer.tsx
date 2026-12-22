import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { MIN_COMMENT_LENGTH, useStore } from '../../store/useStore';
import { PartStatus } from '../../data/types';
import { Button } from './primitives';

const OPTIONS: { status: PartStatus; label: string; hint: string; cls: string }[] = [
  { status: 'Accept', label: 'Pass', hint: 'Release the part', cls: 'text-pass' },
  { status: 'Review', label: 'Review', hint: 'Hold and test again', cls: 'text-review' },
  { status: 'Reject', label: 'Reject', hint: 'Take it out of the lot', cls: 'text-reject' },
];

/** Every disposition change (single, bulk or keyboard) goes through this drawer: a mandatory written comment and
 * the inspector ID; the backend writes the audit log. */
export const DecisionDrawer: React.FC = () => {
  const { decisionDialog, closeDecisionDialog, submitDecision, parts, inspector, setInspector, mode } = useStore();
  const [status, setStatus] = useState<PartStatus>(decisionDialog.status);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (decisionDialog.open) {
      setStatus(decisionDialog.status);
      setComment('');
      setError(null);
    }
  }, [decisionDialog.open, decisionDialog.status]);

  const serials = decisionDialog.partIds.map(id => parts.find(p => p.id === id)?.partId ?? id);
  const tooShort = comment.trim().length < MIN_COMMENT_LENGTH;

  const onSubmit = async () => {
    setBusy(true);
    setError(null);
    try {
      await submitDecision(status, comment, decisionDialog.partIds);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={decisionDialog.open} onOpenChange={o => !o && closeDecisionDialog()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/40" />
        <Dialog.Content className="fixed right-0 top-0 h-full w-[460px] max-w-full overflow-auto bg-surface z-50 p-8 flex flex-col gap-6 focus:outline-none"
          data-testid="decision-drawer">
          <div className="flex items-center justify-between">
            <Dialog.Title className="headline !text-[30px]">Your decision</Dialog.Title>
            <Dialog.Close aria-label="Close" className="text-muted hover:text-ink"><X size={18} /></Dialog.Close>
          </div>
          <Dialog.Description className="-mt-3 text-muted">
            {serials.length === 1 ? <>Part <strong className="text-ink">{serials[0]}</strong></> : <><strong className="text-ink">{serials.length}</strong> parts: {serials.slice(0, 6).join(', ')}{serials.length > 6 ? ', …' : ''}</>}
            {mode === 'offline' && <span className="text-review"> Offline demo: this is not saved.</span>}
          </Dialog.Description>
          <fieldset>
            <legend className="sr-only">Decision</legend>
            <div role="radiogroup" className="flex flex-col gap-2">
              {OPTIONS.map(o => (
                <label key={o.status} className={`flex items-start gap-3 px-4 py-3 rounded-md border cursor-pointer ${status === o.status ? 'border-ink bg-wash' : 'border-line hover:border-ink'}`}>
                  <input type="radio" name="disposition" value={o.status} checked={status === o.status} onChange={() => setStatus(o.status)} className="mt-1.5 accent-[var(--ink)]" />
                  <span><span className={`font-semibold ${o.cls}`}>{o.label}</span><span className="block text-muted">{o.hint}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="font-semibold">Inspector ID
            <input value={inspector} onChange={e => setInspector(e.target.value)} placeholder="Your badge ID"
              className="field mt-1.5 block w-full font-normal" />
          </label>
          <label className="font-semibold">Reason <span className="font-normal text-muted">(at least {MIN_COMMENT_LENGTH} characters)</span>
            <textarea autoFocus value={comment} onChange={e => setComment(e.target.value)} rows={5} data-testid="decision-comment"
              className="field mt-1.5 block w-full font-normal" />
          </label>
          {error && <div className="text-reject" role="alert">{error}</div>}
          <div className="mt-auto flex justify-end gap-2">
            <Button onClick={closeDecisionDialog}>Cancel</Button>
            <Button variant="primary" onClick={onSubmit} disabled={tooShort || busy}>{busy ? 'Saving…' : 'Record decision'}</Button>
          </div>
          <p className="text-sm text-muted">Saved to the audit log with your ID and reason.</p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
