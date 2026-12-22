import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useStore } from '../../store/useStore';
import { DEFAULT_API_URL } from '../../data/api';
import { X } from 'lucide-react';
import { Button } from '../ui/primitives';

/** Data-source switch (backend vs offline demo) and the offline demo generator settings. */
export const DevControlModal: React.FC = () => {
  const { isDevModalOpen, setDevModalOpen, offlineSettings, updateOfflineSettings, mode, setMode } = useStore();
  const [seed, setSeed] = useState(offlineSettings.seed);
  const [lotSize, setLotSize] = useState(offlineSettings.lotSize);
  const [defectRate, setDefectRate] = useState(offlineSettings.defectRate * 100);
  const [staticLimit, setStaticLimit] = useState(offlineSettings.staticLimitUa);

  useEffect(() => {
    if (isDevModalOpen) {
      setSeed(offlineSettings.seed);
      setLotSize(offlineSettings.lotSize);
      setDefectRate(offlineSettings.defectRate * 100);
      setStaticLimit(offlineSettings.staticLimitUa);
    }
  }, [isDevModalOpen, offlineSettings]);

  const applyOffline = async () => {
    setDevModalOpen(false);
    await updateOfflineSettings({ seed, lotSize, defectRate: defectRate / 100, staticLimitUa: staticLimit });
    if (mode !== 'offline') await setMode('offline');
  };

  const field = 'field mt-1 block w-full font-normal';
  return (
    <Dialog.Root open={isDevModalOpen} onOpenChange={setDevModalOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/40" />
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 max-h-[92vh] w-[520px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-md bg-surface p-8 focus:outline-none">
          <div className="mb-6 flex items-center justify-between">
            <Dialog.Title className="headline !text-[28px]">Data source</Dialog.Title>
            <Dialog.Close aria-label="Close" className="text-muted hover:text-ink"><X size={18} /></Dialog.Close>
          </div>
          <button onClick={async () => { setDevModalOpen(false); await setMode('http'); }} className={`w-full rounded-md border px-5 py-4 text-left ${mode === 'http' ? 'border-ink bg-wash' : 'border-line hover:border-ink'}`}>
            <span className="font-semibold">Backend</span>{mode === 'http' && <span className="text-muted"> (in use)</span>}
            <span className="mt-1 block text-muted">Stored lots, the trained model and its measured results. {DEFAULT_API_URL}</span>
          </button>
          <div className={`mt-4 rounded-md border px-5 py-4 ${mode === 'offline' ? 'border-ink bg-wash' : 'border-line'}`}>
            <span className="font-semibold">Offline demo</span>{mode === 'offline' && <span className="text-muted"> (in use)</span>}
            <p className="mt-1 text-muted">A made-up lot screened by simple rules in the browser. Not the trained model, and no results.</p>
            <div className="mt-4 grid grid-cols-2 gap-4">
              <label className="font-semibold">Seed<input type="number" value={seed} onChange={e => setSeed(Number(e.target.value))} className={field} /></label>
              <label className="font-semibold">Parts<select value={lotSize} onChange={e => setLotSize(Number(e.target.value))} className={field}>{[100, 400, 1000, 2500].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
              <label className="font-semibold">Defects, {defectRate.toFixed(1)}%<input type="range" min={0} max={25} step={0.5} value={defectRate} onChange={e => setDefectRate(Number(e.target.value))} className="mt-3 block w-full accent-[var(--ink)]" /></label>
              <label className="font-semibold">Leakage limit, µA<input type="number" value={staticLimit} onChange={e => setStaticLimit(Number(e.target.value))} className={field} /></label>
            </div>
            <Button className="mt-5" onClick={applyOffline}>Make a demo lot</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
