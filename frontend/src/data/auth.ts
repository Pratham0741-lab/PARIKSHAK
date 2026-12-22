/**
 * Inspector sign-in (backend/app/core/auth.py). Sign-in is needed once an inspector account exists on the server;
 * until then the inspector ID is only typed. The session token lives in this tab and ends with it.
 */
import { DEFAULT_API_URL } from './config';

export interface Inspector { badge_id: string; name: string }
export interface AuthState { required: boolean; inspector: Inspector | null }
export const OPEN: AuthState = { required: false, inspector: null };

const TOKEN_KEY = 'parikshak.session';
let token: string | null = null;
try { token = globalThis.sessionStorage?.getItem(TOKEN_KEY) ?? null; } catch { /* storage blocked: this page only */ }

function setToken(t: string | null) {
  token = t;
  try {
    if (t) globalThis.sessionStorage?.setItem(TOKEN_KEY, t);
    else globalThis.sessionStorage?.removeItem(TOKEN_KEY);
  } catch { /* ignore */ }
}

/** Sent with every request that writes. */
export const authHeader = (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

export async function getAuthState(): Promise<AuthState> {
  const res = await fetch(`${DEFAULT_API_URL}/auth/status`, { headers: authHeader() });
  if (!res.ok) throw new Error(`GET /auth/status failed with HTTP ${res.status}`);
  const s = await res.json();
  if (!s.inspector) setToken(null); // expired or ended on the server
  return { required: s.sign_in_required, inspector: s.inspector };
}

export async function signIn(badge: string, pin: string): Promise<AuthState> {
  const res = await fetch(`${DEFAULT_API_URL}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ badge_id: badge.trim(), pin }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const words = typeof body.detail === 'string' ? body.detail : 'enter your badge ID and your PIN';
    throw new Error(`${words[0].toUpperCase()}${words.slice(1)}.`);
  }
  setToken(body.token);
  return { required: true, inspector: body.inspector };
}

export async function signOut(): Promise<void> {
  const headers = authHeader();
  setToken(null);
  await fetch(`${DEFAULT_API_URL}/auth/logout`, { method: 'POST', headers });
}
