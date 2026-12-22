import { describe, it, expect } from 'vitest';
import { mapIngestResult, mapIngestSummary } from '../data/api';

const screening = (n: number, verdicts: Record<string, number>) => ({ n_screened: n, n_insufficient_data: 0, verdicts, warning: null });

describe('Ingest response mapping', () => {
  it('keeps every lot of a multi-lot file', () => {
    const r = mapIngestResult({
      lot_id: 'a', lot_number: 'L1',
      validation: { ok: true, n_lots_in_file: 2, lots: [
        { lot: 'L1', parts_accepted: 30, rows_rejected: 1, insufficient_data_parts: 0 },
        { lot: 'L2', parts_accepted: 20, rows_rejected: 0, insufficient_data_parts: 2 },
      ] },
      screening: screening(50, { ACCEPT: 45, REVIEW: 5 }),
      lots: [
        { lot_id: 'a', lot_number: 'L1', parts_accepted: 30, screening: screening(30, { ACCEPT: 28, REVIEW: 2 }) },
        { lot_id: 'b', lot_number: 'L2', parts_accepted: 20, screening: screening(20, { ACCEPT: 17, REVIEW: 3 }) },
      ],
    });
    expect(r.validation.lots.map(l => [l.name, l.partsAccepted, l.rowsRejected])).toEqual([['L1', 30, 1], ['L2', 20, 0]]);
    expect(r.lots.map(l => [l.lotId, l.lotNumber, l.screening.verdicts.REVIEW])).toEqual([['a', 'L1', 2], ['b', 'L2', 3]]);
    expect(r.screening?.nScreened).toBe(50);
  });

  it('a single-lot file has no lot list', () => {
    expect(mapIngestSummary({ ok: true, n_lots_in_file: 1 }).lots).toEqual([]);
  });
});
