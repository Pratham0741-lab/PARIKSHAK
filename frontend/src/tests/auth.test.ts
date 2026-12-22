import { afterEach, describe, expect, it, vi } from 'vitest';
import { authHeader, getAuthState, signIn, signOut } from '../data/auth';
import { HttpApi } from '../data/api';

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

describe('inspector sign-in', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the session with every write after sign-in, and not after sign-out', async () => {
    vi.stubGlobal('fetch', async () => reply(200, { token: 't0k', inspector: { badge_id: 'QA-7', name: 'Q. Seven', role: 'lead' } }));
    expect(await signIn(' QA-7 ', 'secret-pin')).toEqual({ badge_id: 'QA-7', name: 'Q. Seven', role: 'lead' });

    const seen: RequestInit[] = [];
    const api = new HttpApi('http://backend/api/v1', (async (_: string, init: RequestInit) => { seen.push(init); return reply(201, {}); }) as unknown as typeof fetch);
    await api.submitDecision({ partId: 'p', lotId: 'l', newStatus: 'Reject', comment: 'leaks', inspector: 'QA-7' });
    expect((seen[0].headers as Record<string, string>).Authorization).toBe('Bearer t0k');

    await signOut();
    expect(authHeader()).toEqual({});
  });

  it('shows the server\'s reason for a refused sign-in and drops an ended session', async () => {
    vi.stubGlobal('fetch', async () => reply(401, { detail: 'the badge or the PIN is wrong' }));
    await expect(signIn('QA-7', 'nope')).rejects.toThrow('The badge or the PIN is wrong.');

    vi.stubGlobal('fetch', async () => reply(200, { token: 'old', inspector: { badge_id: 'QA-7', name: 'Q' } }));
    await signIn('QA-7', 'secret-pin');
    vi.stubGlobal('fetch', async () => reply(200, { sign_in_required: true, inspector: null }));
    expect(await getAuthState()).toEqual({ required: true, locked: false, inspector: null });
    expect(authHeader()).toEqual({});
  });
});
