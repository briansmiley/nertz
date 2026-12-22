// The address you sign in with, where you edit your page. Changed by a code sent to the one it is, since whoever has the
// address has the account, and then one sent to the new one, as signing in with one is.
import { useState, type FormEvent } from 'react';
import type { Account } from '../shared/types';
import { askEmail, takeEmail, vouch, type Entered } from './account';
import { Code, SAID } from './SignIn';

/** Your address, and Change: in their place the code sent to it is asked for, then the new one, then the code sent to that; put away by Cancel, or Escape. */
export function YourEmail({ account }: { account: Account }) {
  const [at, setAt] = useState<'closed' | 'vouching' | 'typing' | 'sent'>('closed');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const email = typed.trim();
  const close = (): void => (setAt('closed'), setTyped(''), setTrouble(null));
  /** A code sent to the address you have, or to the new one (`to`). */
  const send = async (to?: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const got = await askEmail(to);
    setBusy(false);
    if (got === 'lapsed') close();
    setTrouble(SAID[got] ?? null);
    if (got === 'sent') setAt(to === undefined ? 'vouching' : 'sent');
  };
  /** A code said, and what is next if it was the one: whether it was. */
  const say = async (saying: Promise<Entered>, next: () => void): Promise<boolean> => {
    setBusy(true);
    const got = await saying;
    setBusy(false);
    if (got !== 'in') return (setTrouble(SAID[got] ?? null), false);
    next();
    return true;
  };
  const cancel = (
    <button type="button" onClick={close}>
      Cancel
    </button>
  );
  const again = (to?: string): React.JSX.Element => (
    <button type="button" disabled={busy} onClick={() => void send(to)}>
      Send again
    </button>
  );
  return (
    <>
      {at === 'closed' ? (
        <>
          <span>Email</span>
          <span className="value">{account.email}</span>
          <button type="button" className="set" aria-label="Change email" disabled={busy} onClick={() => void send()}>
            {busy ? '…' : 'Change'}
          </button>
        </>
      ) : (
        <div className="mail" onKeyDown={(e) => e.key === 'Escape' && (close(), e.stopPropagation())}>
          {at === 'vouching' ? (
            <Code key="vouching" to={account.email ?? ''} busy={busy} word="Next" enter={(code) => say(vouch(code), () => setAt('typing'))} typing={() => setTrouble(null)}>
              {again()}
              {cancel}
            </Code>
          ) : at === 'typing' ? (
            <form onSubmit={(e: FormEvent) => (e.preventDefault(), email && void send(email))}>
              <input type="email" aria-label="New email" placeholder="New email" value={typed} onChange={(e) => (setTyped(e.target.value), setTrouble(null))} autoComplete="email" autoCapitalize="off" spellCheck={false} autoFocus required />
              <button type="submit" className="go" disabled={busy || !email || email.toLowerCase() === account.email}>
                {busy ? '…' : 'Send code'}
              </button>
              <p className="sent">{cancel}</p>
            </form>
          ) : (
            <Code key="sent" to={email} busy={busy} word="Save" enter={(code) => say(takeEmail(email, code), close)} typing={() => setTrouble(null)}>
              {again(email)}
              <button type="button" onClick={() => (setAt('typing'), setTrouble(null))}>
                Change
              </button>
              {cancel}
            </Code>
          )}
        </div>
      )}
      {trouble && (
        <p className="error" role="alert">
          {trouble}
        </p>
      )}
    </>
  );
}
