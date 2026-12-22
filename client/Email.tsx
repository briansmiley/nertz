// The address you sign in with, where you edit your page: changed by a code sent to the new one, as signing in with one is.
import { useState, type FormEvent } from 'react';
import type { Account } from '../shared/types';
import { askEmail, takeEmail } from './account';
import { Code, SAID } from './SignIn';

/** Your address, and Change: in their place the new one is asked for, then the code sent to it; put away by Cancel, Escape, or leaving it empty. */
export function YourEmail({ account }: { account: Account }) {
  const [at, setAt] = useState<'closed' | 'typing' | 'sent'>('closed');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const email = typed.trim();
  const close = (): void => (setAt('closed'), setTyped(''), setTrouble(null));
  const send = async (): Promise<void> => {
    if (!email || busy) return;
    setBusy(true);
    const got = await askEmail(email);
    setBusy(false);
    setTrouble(SAID[got] ?? null);
    if (got === 'sent') setAt('sent');
  };
  /** Whether the code was the one. */
  const take = async (code: string): Promise<boolean> => {
    setBusy(true);
    const got = await takeEmail(email, code);
    setBusy(false);
    if (got !== 'in') return (setTrouble(SAID[got] ?? null), false);
    close();
    return true;
  };
  if (at === 'closed')
    return (
      <>
        <span>Email</span>
        <span className="value">{account.email}</span>
        <button type="button" className="set" aria-label="Change email" onClick={() => setAt('typing')}>
          Change
        </button>
      </>
    );
  return (
    <div className="mail" onKeyDown={(e) => e.key === 'Escape' && (close(), e.stopPropagation())}>
      {at === 'typing' ? (
        <form onSubmit={(e: FormEvent) => (e.preventDefault(), void send())} onBlur={(e) => !typed && !e.currentTarget.contains(e.relatedTarget) && close()}>
          <input type="email" aria-label="New email" placeholder="New email" value={typed} onChange={(e) => (setTyped(e.target.value), setTrouble(null))} autoComplete="email" autoCapitalize="off" spellCheck={false} autoFocus required />
          <button type="submit" className="go" disabled={busy || !email || email.toLowerCase() === account.email}>
            {busy ? '…' : 'Send code'}
          </button>
        </form>
      ) : (
        <Code to={email} busy={busy} word="Change" enter={take} typing={() => setTrouble(null)}>
          <button type="button" disabled={busy} onClick={() => void send()}>
            Send again
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </Code>
      )}
      {trouble && (
        <p className="error" role="alert">
          {trouble}
        </p>
      )}
    </div>
  );
}
