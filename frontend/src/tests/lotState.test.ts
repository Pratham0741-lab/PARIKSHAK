import { describe, expect, it } from 'vitest';
import { mapLotState, mapPart } from '../data/api';
import { canLead } from '../data/auth';
import { lotHeadline } from '../components/ui/LotDecisionPanel';
import { severity } from '../lib/exportCsv';
import { Prediction } from '../data/types';

const state = (extra: object = {}, decision: object | null = null) => mapLotState({
  decision, state: { n_parts: 100, checked: 90, failed: 3, failed_after_pass: 2, rejected: 4, rejected_percent: 4, limit_percent: 5, blockers: [], can_accept: true, final_failures: [], ...extra },
});

describe('lot decision', () => {
  it('says where the lot stands', () => {
    expect(lotHeadline(state())).toBe('This lot can be accepted.');
    const b = { code: 'UNDECIDED', count: 2, text: '2 parts' };
    expect(lotHeadline(state({ can_accept: false, blockers: [b] }))).toMatch(/^One thing/);
    expect(lotHeadline(state({ can_accept: false, blockers: [b, b, b] }))).toMatch(/^3 things/);
    expect(lotHeadline(state({}, { outcome: 'REJECTED', decided_by: 'X', verified: true, notes: 'n', decided_at: 't' }))).toBe('This lot is rejected.');
  });

  it('keeps the verdict of a part whose release has one signature', () => {
    const dto = (s: string) => ({
      id: '1', serial_number: 'P1', lot_id: 'L', readings: [], prediction: { verdict: 'REJECT', verdict_reason: 'RULE_MODULE_A: x', created_at: 't' },
      latest_decision: { disposition: 'ACCEPTED', state: s, inspector_id: 'QA-1', verified: true, inspector_notes: 'fine', reviewed_at: 't' },
    });
    const waiting = mapPart(dto('PENDING')).part;
    expect([waiting.status, waiting.statusSource, waiting.firstSignature, waiting.isFlagged]).toEqual(['Reject', 'model', 'QA-1', true]);
    const done = mapPart(dto('FINAL')).part;
    expect([done.status, done.statusSource, done.firstSignature]).toEqual(['Accept', 'inspector', undefined]);
  });

  it('lets only a lead decide once accounts exist', () => {
    const who = (role: 'inspector' | 'lead') => ({ required: true, locked: false, inspector: { badge_id: 'Q', name: 'Q', role } });
    expect([canLead(who('lead')), canLead(who('inspector')), canLead({ required: false, locked: false, inspector: null }), canLead({ required: true, locked: false, inspector: null })])
      .toEqual([true, false, true, false]);
  });

  it('puts a limit breach before any score', () => {
    const p = (verdictReason: string, score: number) => ({ verdictReason, moduleA: { score, threshold: 1 }, moduleB: null }) as unknown as Prediction;
    expect(severity(p('RULE_STATIC_LIMIT: x', 0.1))!).toBeGreaterThan(severity(p('RULE_MODULE_A: x', 90))!);
  });
});
