/**
 * Global store. All data comes from the active ParikshakApi (backend by default).
 * Every disposition change goes through the decision dialog and requires a comment.
 */

import { create } from 'zustand';
import { Costs, createApi, initialMode, ParikshakApi, persistMode } from '../data/api';
import { AuthState, OPEN, getAuthState, setSessionEndHandler, signIn, signOut } from '../data/auth';
import { DEFAULT_OFFLINE_SETTINGS, OfflineDemoApi, OfflineDemoSettings } from '../data/offlineDemo';
import {
  ApiMode, AuditEvent, BenchmarkMetrics, CostCurve, Explanation, IngestOptions, IngestResult, Lot, LotOutcome, LotState, Operating, Part, PartStatus,
  Prediction, ReadingsAdded, SystemConfig, lotParam,
} from '../data/types';

export const MIN_COMMENT_LENGTH = 5; // same rule as the backend (ReviewActionRequest.inspector_notes)
const INSPECTOR_KEY = 'parikshak.inspector';

function initialInspector(): string {
  try {
    return globalThis.localStorage?.getItem(INSPECTOR_KEY) || '';
  } catch {
    return '';
  }
}

interface DecisionDialogState {
  open: boolean;
  status: PartStatus;
  partIds: string[]; // component ids
}

interface ParikshakStore {
  mode: ApiMode;
  api: ParikshakApi;
  config: SystemConfig | null;
  lots: Lot[];
  activeLot: Lot | null;
  parts: Part[];
  predictions: Record<string, Prediction>;
  explanations: Record<string, Explanation | null>;
  selectedPartId: string | null;
  selectedPartIds: Set<string>;
  auditEvents: AuditEvent[];
  metrics: BenchmarkMetrics | null;
  costCurves: { A: CostCurve | null; B: CostCurve | null };
  /** What the screen is worth, measured on labelled lots (Proof and Review use it). */
  operating: Operating | null;
  /** What still blocks accepting the active lot. Loaded by the Report screen. */
  lotState: LotState | null;
  inspector: string;
  /** Is sign-in required by the server, and who is signed in. */
  auth: AuthState;
  offlineSettings: OfflineDemoSettings;
  isLoading: boolean;
  error: string | null;
  decisionDialog: DecisionDialogState;
  isShortcutModalOpen: boolean;
  isDevModalOpen: boolean;
  /** Data-source tag for the Judge screen (its files are not lots). */
  judgeSource: string | null;
  setJudgeSource: (tag: string | null) => void;

  fetchInitialData: () => Promise<void>;
  setActiveLot: (lotId: string) => Promise<void>;
  selectPart: (partId: string) => void;
  navigatePart: (direction: 'next' | 'prev') => void;
  togglePartSelection: (partId: string) => void;
  selectAllParts: (filteredIds?: string[]) => void;
  clearPartSelection: () => void;
  openDecisionDialog: (status: PartStatus, partIds?: string[]) => void;
  closeDecisionDialog: () => void;
  submitDecision: (status: PartStatus, comment: string, partIds: string[]) => Promise<void>;
  loadExplanation: (partId: string) => Promise<void>;
  loadMetrics: (costs?: Costs) => Promise<void>;
  loadOperating: () => Promise<void>;
  loadLotState: () => Promise<void>;
  decideLot: (outcome: LotOutcome, notes: string) => Promise<void>;
  addReadings: (csv: string, filename: string) => Promise<ReadingsAdded>;
  deleteLot: (typedLotNumber: string, reason: string) => Promise<void>;
  setMode: (mode: ApiMode) => Promise<void>;
  updateOfflineSettings: (s: Partial<OfflineDemoSettings>) => Promise<void>;
  setInspector: (name: string) => void;
  refreshAuth: () => Promise<void>;
  signIn: (badge: string, pin: string) => Promise<void>;
  signOut: () => Promise<void>;
  ingestCsv: (csv: string, lotNumber?: string, opts?: IngestOptions) => Promise<IngestResult>;
  setShortcutModalOpen: (open: boolean) => void;
  setDevModalOpen: (open: boolean) => void;
}

/** The badge a write is recorded under: the signed-in one, else the typed one. */
function badgeOrThrow(auth: AuthState, typed: string, what: string): string {
  if (auth.required && !auth.inspector) throw new Error(`Sign in before ${what}.`);
  const badge = (auth.inspector?.badge_id ?? typed).trim();
  if (badge.length < 2) throw new Error(`Enter your inspector ID before ${what}.`);
  return badge;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

let lotRequest = 0; // the newest lot asked for: an older, slower answer must not replace it

export const useStore = create<ParikshakStore>((set, get) => {
  const mode = initialMode();
  setSessionEndHandler(() => { get().refreshAuth(); });
  return {
    mode,
    api: createApi(mode),
    config: null,
    lots: [],
    activeLot: null,
    parts: [],
    predictions: {},
    explanations: {},
    selectedPartId: null,
    selectedPartIds: new Set(),
    auditEvents: [],
    metrics: null,
    costCurves: { A: null, B: null },
    operating: null,
    lotState: null,
    inspector: initialInspector(),
    auth: OPEN,
    offlineSettings: DEFAULT_OFFLINE_SETTINGS,
    isLoading: true,
    error: null,
    decisionDialog: { open: false, status: 'Review', partIds: [] },
    isShortcutModalOpen: false,
    isDevModalOpen: false,

    fetchInitialData: async () => {
      set({ isLoading: true, error: null });
      const { api } = get();
      await get().refreshAuth();
      if (get().auth.locked && !get().auth.inspector) return set({ isLoading: false }); // the shell shows the sign-in page
      try {
        const [config, lots] = await Promise.all([api.getConfig(), api.getLots()]);
        set({ config, lots });
        const keep = get().activeLot && lots.find(l => l.id === get().activeLot!.id);
        const active = keep || lots[0];
        if (active) await get().setActiveLot(active.id);
        set({ isLoading: false });
      } catch (e) {
        set({ isLoading: false, error: `Could not load data from ${api.description}: ${errorText(e)}` });
      }
    },

    setActiveLot: async (lotId: string) => {
      const { api, lots } = get();
      const lot = lots.find(l => l.id === lotId) ?? null;
      if (!lot) return;
      const request = ++lotRequest;
      try {
        const [{ parts, predictions }, auditEvents] = await Promise.all([api.getParts(lotId, lotParam(lot)), api.getAuditLog(lotId)]);
        if (request !== lotRequest) return; // another lot was chosen meanwhile
        const current = get().selectedPartId;
        const selected = parts.find(p => p.partId === current) ?? parts.find(p => p.isFlagged) ?? parts[0];
        set({
          activeLot: lot, parts, predictions, auditEvents, explanations: {}, lotState: get().activeLot?.id === lot.id ? get().lotState : null,
          selectedPartId: selected ? selected.partId : null, selectedPartIds: new Set(), error: null,
        });
      } catch (e) {
        if (request === lotRequest) set({ error: `Could not load lot ${lot.lotNumber}: ${errorText(e)}` });
      }
    },

    selectPart: (partId: string) => set({ selectedPartId: partId }),

    navigatePart: (direction) => {
      const { parts, selectedPartId } = get();
      if (parts.length === 0) return;
      const i = parts.findIndex(p => p.partId === selectedPartId);
      const next = direction === 'next' ? (i + 1) % parts.length : (i - 1 + parts.length) % parts.length;
      set({ selectedPartId: parts[next].partId });
    },

    togglePartSelection: (partId: string) => {
      const s = new Set(get().selectedPartIds);
      if (s.has(partId)) s.delete(partId);
      else s.add(partId);
      set({ selectedPartIds: s });
    },
    selectAllParts: (filteredIds) => set({ selectedPartIds: new Set(filteredIds ?? get().parts.map(p => p.partId)) }),
    clearPartSelection: () => set({ selectedPartIds: new Set() }),

    openDecisionDialog: (status, partIds) => {
      const { selectedPartIds, selectedPartId, parts } = get();
      const serials = partIds ?? (selectedPartIds.size > 0 ? [...selectedPartIds] : selectedPartId ? [selectedPartId] : []);
      const ids = serials.map(sn => parts.find(p => p.partId === sn)?.id).filter((x): x is string => !!x);
      if (ids.length === 0) return;
      set({ decisionDialog: { open: true, status, partIds: ids } });
    },
    closeDecisionDialog: () => set({ decisionDialog: { ...get().decisionDialog, open: false } }),

    submitDecision: async (status, comment, partIds) => {
      const { api, activeLot, auth } = get();
      if (!activeLot) return;
      if (comment.trim().length < MIN_COMMENT_LENGTH) throw new Error(`A comment of at least ${MIN_COMMENT_LENGTH} characters is required.`);
      const inspector = badgeOrThrow(auth, get().inspector, 'recording a decision');
      let saved = 0;
      try {
        for (const id of partIds) {
          await api.submitDecision({ partId: id, lotId: activeLot.id, newStatus: status, comment: comment.trim(), inspector });
          saved += 1;
        }
      } catch (e) {
        if (saved === 0) throw e;
        await get().setActiveLot(activeLot.id); // show what was saved before the refusal
        set({ decisionDialog: { ...get().decisionDialog, partIds: partIds.slice(saved) } });
        throw new Error(`${saved} saved, ${partIds.length - saved} not: ${errorText(e)}`);
      }
      set({ decisionDialog: { ...get().decisionDialog, open: false }, selectedPartIds: new Set() });
      await get().setActiveLot(activeLot.id); // re-read statuses and the audit log from the source of truth
    },

    loadExplanation: async (partId: string) => {
      const part = get().parts.find(p => p.partId === partId);
      if (!part || partId in get().explanations) return;
      try {
        const exp = await get().api.getExplanation(part.id);
        set({ explanations: { ...get().explanations, [partId]: exp } });
      } catch (e) {
        set({ error: `Could not load explanation for ${partId}: ${errorText(e)}` });
      }
    },

    loadMetrics: async (costs?: Costs) => {
      const { api } = get();
      try {
        const [metrics, A, B] = await Promise.all([api.getMetrics(costs), api.getCostCurve('A', costs), api.getCostCurve('B', costs)]);
        set({ metrics, costCurves: { A, B } });
      } catch (e) {
        set({ error: `Could not load metrics: ${errorText(e)}` });
      }
    },

    loadOperating: async () => {
      if (get().operating) return;
      const operating = await get().api.getOperating().catch(() => null); // an extra: the screens work without it
      set({ operating });
    },

    loadLotState: async () => {
      const { api, activeLot } = get();
      if (!activeLot) return;
      try {
        const lotState = await api.getLotState(activeLot.id);
        if (get().activeLot?.id === activeLot.id) set({ lotState });
      } catch (e) {
        set({ error: `Could not check lot ${activeLot.lotNumber}: ${errorText(e)}` });
      }
    },

    decideLot: async (outcome, notes) => {
      const { api, activeLot, auth, inspector } = get();
      if (!activeLot) return;
      if (notes.trim().length < MIN_COMMENT_LENGTH) throw new Error(`A reason of at least ${MIN_COMMENT_LENGTH} characters is required.`);
      const lotState = await api.decideLot(activeLot.id, outcome, notes.trim(), badgeOrThrow(auth, inspector, 'deciding on the lot'));
      set({ lotState });
      await get().setActiveLot(activeLot.id);
    },

    addReadings: async (csv, filename) => {
      const { api, activeLot, auth, inspector } = get();
      if (!activeLot) throw new Error('No lot loaded.');
      if (auth.required && !auth.inspector) throw new Error('Sign in before adding readings.');
      const added = await api.addReadings(activeLot.id, csv, filename, inspector || 'QA Inspector');
      await get().setActiveLot(activeLot.id);
      return added;
    },

    deleteLot: async (typedLotNumber, reason) => {
      const { api, activeLot, auth, inspector } = get();
      if (!activeLot) return;
      await api.deleteLot(activeLot.id, typedLotNumber.trim(), reason.trim(), badgeOrThrow(auth, inspector, 'deleting a lot'));
      set({ activeLot: null, lotState: null });
      await get().fetchInitialData();
    },

    setMode: async (mode: ApiMode) => {
      persistMode(mode);
      const api = mode === 'offline' ? new OfflineDemoApi(get().offlineSettings) : createApi('http');
      set({ mode, api, activeLot: null, lots: [], parts: [], predictions: {}, explanations: {}, metrics: null, costCurves: { A: null, B: null }, operating: null, lotState: null });
      await get().fetchInitialData();
    },

    updateOfflineSettings: async (s) => {
      const merged = { ...get().offlineSettings, ...s };
      set({ offlineSettings: merged });
      const { api } = get();
      if (api instanceof OfflineDemoApi) {
        api.regenerate(merged); // every setting (seed, size, defect rate, static limit) is applied
        set({ activeLot: null });
        await get().fetchInitialData();
      }
    },

    setInspector: (name: string) => {
      try {
        globalThis.localStorage?.setItem(INSPECTOR_KEY, name);
      } catch {
        /* ignore */
      }
      set({ inspector: name });
    },

    refreshAuth: async () => {
      if (get().mode === 'offline') return set({ auth: OPEN });
      try {
        set({ auth: await getAuthState() });
      } catch {
        /* the data request that follows reports a missing backend */
      }
    },
    signIn: async (badge, pin) => {
      const inspector = await signIn(badge, pin);
      const { locked } = get().auth;
      set({ auth: { required: true, locked, inspector } });
      if (locked && get().lots.length === 0) await get().fetchInitialData();
    },
    signOut: async () => {
      await signOut().catch(() => undefined);
      await get().refreshAuth();
      if (get().auth.locked) set({ config: null, lots: [], activeLot: null, parts: [], predictions: {}, explanations: {}, auditEvents: [], metrics: null, operating: null, lotState: null });
    },

    ingestCsv: async (csv: string, lotNumber?: string, opts?: IngestOptions) => {
      const res = await get().api.ingestCsv(csv, lotNumber, get().inspector || 'QA Inspector', opts);
      if (res.lotId) {
        const lots = await get().api.getLots();
        set({ lots });
        await get().setActiveLot(res.lotId);
      }
      return res;
    },

    judgeSource: null,
    setJudgeSource: (tag) => set({ judgeSource: tag }),
    setShortcutModalOpen: (open) => set({ isShortcutModalOpen: open }),
    setDevModalOpen: (open) => set({ isDevModalOpen: open }),
  };
});
