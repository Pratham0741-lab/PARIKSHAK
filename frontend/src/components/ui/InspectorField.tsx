import React, { useState } from 'react';
import { useStore } from '../../store/useStore';
import { Button } from './primitives';

/** Who is deciding: a typed badge ID, or a sign-in once the server has inspector accounts. */
export const InspectorField: React.FC = () => {
  const { auth, inspector, setInspector, signIn, signOut } = useStore();
  const [badge, setBadge] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!auth.required) {
    return (
      <label className="block font-semibold">Inspector ID
        <input value={inspector} onChange={e => setInspector(e.target.value)} placeholder="Your badge ID" className="field mt-1.5 block w-full font-normal" />
      </label>
    );
  }
  if (auth.inspector) {
    return (
      <div className="flex items-baseline justify-between gap-4" data-testid="signed-in">
        <span><strong>{auth.inspector.name}</strong> <span className="text-muted">{auth.inspector.badge_id}{auth.inspector.role === 'lead' ? ', lead' : ''}</span></span>
        <button type="button" className="link shrink-0 font-semibold" onClick={() => signOut()}>Sign out</button>
      </div>
    );
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(badge, pin);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPin('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" data-testid="sign-in">
      <label className="block font-semibold">Badge ID
        <input value={badge} onChange={e => setBadge(e.target.value)} autoComplete="username" className="field mt-1.5 block w-full font-normal" />
      </label>
      <label className="block font-semibold">PIN
        <input type="password" value={pin} onChange={e => setPin(e.target.value)} autoComplete="current-password" className="field mt-1.5 block w-full font-normal" />
      </label>
      {error && <div className="text-reject" role="alert">{error}</div>}
      <Button type="submit" className="self-start" disabled={busy || badge.trim().length < 2 || !pin}>{busy ? 'Signing in…' : 'Sign in'}</Button>
    </form>
  );
};
