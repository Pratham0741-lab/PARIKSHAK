import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, Plus } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts';
import { getHealth, getModelReport } from '../../data/modelApi';
import { PARAM_LABEL, PARAM_UNIT, Param, PARAMS, lotParam } from '../../data/types';
import { KeyboardHelpModal } from './KeyboardHelpModal';
import { DevControlModal } from './DevControlModal';
import { DecisionDrawer } from '../ui/DecisionDrawer';
import { InspectorField } from '../ui/InspectorField';
import { ErrorState, LoadingState } from '../ui/primitives';
import { sourceTag } from '../../lib/sourceTag';

/** Five places. Everything else opens from inside one of them. */
const NAV: { to: string; label: string; also: string[] }[] = [
  { to: '/', label: 'Lot', also: ['lot', 'part'] },
  { to: '/review', label: 'Review', also: [] },
  { to: '/trends', label: 'All lots', also: [] },
  { to: '/model', label: 'Proof', also: ['judge'] },
  { to: '/reports', label: 'Report', also: [] },
];

/** Connection, inspector and settings: one quiet button, details on click. */
const StatusMenu: React.FC = () => {
  const { mode, config, inspector, auth, setDevModalOpen, setShortcutModalOpen } = useStore();
  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<boolean | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mode === 'offline') return;
    let alive = true;
    const tick = () => getHealth().then(h => alive && setHealth(h));
    tick();
    const t = setInterval(tick, 30000);
    return () => { alive = false; clearInterval(t); };
  }, [mode]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const label = mode === 'offline' ? 'Offline demo' : health ? 'Connected' : health === false ? 'No connection' : 'Connecting';
  const dot = mode === 'offline' ? 'bg-review-dot' : health ? 'bg-pass' : health === false ? 'bg-reject' : 'bg-dim';
  const run = config?.latestRun;
  return (
    <div className="relative" ref={box}>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} className="flex items-center gap-2 rounded-md px-2 py-2 text-base text-muted hover:text-ink" data-testid="status-menu">
        <span className={`h-2.5 w-2.5 rounded-full ${dot}`} aria-hidden />
        <span data-testid="api-health" className="sr-only md:not-sr-only">{auth.required ? auth.inspector?.badge_id ?? 'Sign in' : inspector || label}</span><ChevronDown size={15} aria-hidden />
      </button>
      {open && (
        <div className="rise absolute right-0 top-full z-40 mt-2 w-[300px] rounded-md border border-line bg-surface p-5 shadow-[0_18px_40px_-18px_rgba(16,25,30,.35)]">
          <InspectorField />
          <p className="mt-4 text-sm text-muted">{label}. {run ? `Model trained ${new Date(run.createdAt).toLocaleString()}, run ${run.id.slice(0, 8)}.` : mode === 'offline' ? '' : 'No screening run yet.'}</p>
          <div className="mt-4 flex gap-5">
            <button className="link font-semibold" onClick={() => { setOpen(false); setDevModalOpen(true); }}>Data source</button>
            <button className="link font-semibold" onClick={() => { setOpen(false); setShortcutModalOpen(true); }}>Shortcuts</button>
          </div>
        </div>
      )}
    </div>
  );
};

const Header: React.FC<{ screen: string }> = ({ screen }) => {
  const { lots, activeLot, setActiveLot } = useStore();
  const navigate = useNavigate();
  return (
    <header className="no-print sticky top-0 z-30 shrink-0 border-b border-line bg-ground">
      <div className="wrap flex flex-wrap items-center gap-x-6 md:h-16 md:flex-nowrap lg:gap-9">
        <NavLink to="/" className="flex h-14 items-center gap-2.5 md:h-auto" aria-label="PARIKSHAK, home">
          <img src="/mark.svg" alt="" width={26} height={26} />
          <span className="hidden text-[17px] font-bold tracking-[0.01em] lg:block" style={{ fontStretch: '122%' }}>PARIKSHAK</span>
        </NavLink>
        <nav aria-label="Main" className="order-last -mx-3 flex h-11 w-full items-stretch justify-between md:order-none md:mx-0 md:h-full md:w-auto md:justify-start md:gap-1">
          {NAV.map(n => {
            const on = n.to === `/${screen}` || n.also.includes(screen);
            return (
              <NavLink key={n.to} to={n.to} aria-current={on ? 'page' : undefined}
                className={`flex items-center whitespace-nowrap border-b-[3px] px-3 pt-[3px] text-base font-medium transition-colors ${on ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink'}`}>{n.label}</NavLink>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {lots.length > 0 && (
            <select value={activeLot?.id ?? ''} aria-label="Lot" className="field max-w-[130px] sm:max-w-[190px] !py-1.5 font-semibold"
              onChange={async e => { await setActiveLot(e.target.value); if (['part', 'trends', 'ingest', 'model', 'judge'].includes(screen)) navigate('/'); }}>
              {lots.map(l => <option key={l.id} value={l.id}>{l.lotNumber}</option>)}
            </select>
          )}
          <NavLink to="/ingest" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-3 py-1.5 text-base font-semibold transition hover:border-ink active:translate-y-px"><Plus size={16} aria-hidden /><span className="hidden sm:inline">Add lot</span><span className="sr-only sm:hidden">Add lot</span></NavLink>
          <StatusMenu />
        </div>
      </div>
    </header>
  );
};

/** Where the data on this screen comes from and under what conditions it was measured. On every screen. */
const Provenance: React.FC<{ screen: string }> = ({ screen }) => {
  const { activeLot, mode, judgeSource } = useStore();
  const tag = sourceTag(activeLot, mode) + (screen === 'judge' && judgeSource ? ` · judge mode: ${judgeSource}` : '');
  const used = ((activeLot?.sourceDetail?.parameters_used as Param[] | undefined) ?? [...PARAMS]).map(p => PARAM_LABEL[p] ?? p);
  const assumed = (f: string) => (activeLot?.conditionsAssumed.includes(f) ? ' (assumed)' : '');
  return (
    <footer className="no-print mt-auto border-t border-line text-sm text-muted" data-testid="data-source">
      <div className="wrap flex flex-wrap justify-between gap-x-8 gap-y-1 py-4">
        <span data-testid="data-source-tag" title={(activeLot?.sourceDetail as { sha256?: string } | null)?.sha256}>{tag}</span>
        {activeLot && <span data-testid="test-conditions">
          {activeLot.temperatureC == null ? 'Temperature unknown' : `${activeLot.temperatureC} °C`}{assumed('temperature_c')}, limit on {PARAM_LABEL[lotParam(activeLot)].toLowerCase()} in {PARAM_UNIT[lotParam(activeLot)]}, measured: <span data-testid="parameters-used">{used.join(', ')}</span>{activeLot.supplier ? `, supplier ${activeLot.supplier}` : ''}
        </span>}
      </div>
    </footer>
  );
};

export const AppShell: React.FC = () => {
  const { fetchInitialData, loadMetrics, isLoading, error, lots, mode, auth, setDevModalOpen } = useStore();
  const location = useLocation();
  const screen = location.pathname.split('/')[1] ?? '';
  const scroller = useRef<HTMLDivElement>(null);
  useKeyboardShortcuts();
  useEffect(() => { fetchInitialData(); }, [fetchInitialData]);
  // The proof takes seconds to compute on the server: ask early so the screen opens at once.
  const ready = !isLoading && lots.length > 0 && mode !== 'offline';
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => { if (!useStore.getState().metrics) loadMetrics(); getModelReport().catch(() => undefined); }, 1200);
    return () => clearTimeout(t);
  }, [ready, loadMetrics]);
  useEffect(() => { scroller.current?.scrollTo(0, 0); }, [screen]);

  if (auth.locked && !auth.inspector) return (
    <main className="mx-auto flex min-h-screen w-full max-w-[430px] flex-col justify-center gap-7 px-6 py-10" data-testid="sign-in-page">
      <img src="/mark.svg" alt="" width={40} height={40} />
      <h1 className="headline">Sign in to PARIKSHAK.</h1>
      <InspectorField />
      <p className="text-muted">No badge yet? An administrator creates it on the server.</p>
    </main>
  );
  return (
    <div ref={scroller} className="scroller flex h-screen flex-col overflow-auto text-base">
      <Header screen={screen} />
      <main className="flex flex-1 flex-col" id={`screen-${screen || 'overview'}`}>
        {mode === 'offline' && (
          <div className="bg-review-bg text-review"><div className="wrap py-2">
            Offline demo: made-up data and simple rules, not the trained model.{' '}
            <button className="font-semibold underline underline-offset-4" onClick={() => setDevModalOpen(true)}>Switch to the backend</button>
          </div></div>
        )}
        {error && <div className="wrap pt-5"><ErrorState message={error} onRetry={fetchInitialData} /></div>}
        {isLoading ? <LoadingState what="lots" /> : !(error && lots.length === 0) && <Outlet />}
        <Provenance screen={screen} />
      </main>
      <KeyboardHelpModal />
      <DevControlModal />
      <DecisionDrawer />
    </div>
  );
};
