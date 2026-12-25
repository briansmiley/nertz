// The address you sign in with, where you edit your page. Changed once you are vouched for (Vouch.tsx), since whoever has
// the address has the account, by a code sent to the new one, as signing in with one is.
import { useState, type FormEvent } from 'react';
import type { Account } from '../shared/types';
import { askEmail, sendVouch, takeEmail } from './account';
import { Code, SAID } from './SignIn';
import { Trouble, useAsking, Vouch } from './Vouch';

/** Your address, and Change: in their place you are vouched for, then the new one is asked for, then the code sent to that; put away by Cancel, or Escape. */
export function YourEmail({ account }: { account: Account }) {
  const [at, setAt] = useState<'closed' | 'vouching' | 'typing' | 'sent'>('closed');
  const [typed, setTyped] = useState('');
  const email = typed.trim();
  const { busy, trouble, setTrouble, ask, leave } = useAsking();
  /** Steps there have been: a code sent again starts empty. */
  const [steps, setSteps] = useState(0);
  const go = (to: typeof at): void => (leave(), setSteps((n) => n + 1), setAt(to));
  const close = (): void => (go('closed'), setTyped(''));
  /** With no password to say, the code that vouches for you is sent at once. */
  const open = async (): Promise<void> => {
    if (busy) return;
    if (account.password) return go('vouching');
    const got = await ask(() => sendVouch('email'));
    if (got === 'sent') go('vouching');
    else if (got) setTrouble(SAID[got] ?? null);
  };
  const send = async (): Promise<void> => {
    if (busy) return;
    const got = await ask(() => askEmail(email));
    if (got === 'sent') return go('sent');
    if (got === 'lapsed') close();
    if (got) setTrouble(SAID[got] ?? null);
  };
  const take = async (code: string): Promise<boolean> => {
    const got = await ask(() => takeEmail(email, code));
    if (got === 'in') close();
    else if (got) setTrouble(SAID[got] ?? null);
    return got === 'in';
  };
  const cancel = (
    <button type="button" onClick={close}>
      Cancel
    </button>
  );
  if (at === 'vouching') return <Vouch account={account} change="email" vouched={() => go('typing')} cancel={close} />;
  return (
    <>
      {at === 'closed' ? (
        <>
          <span>Email</span>
          <span className="value">{account.email}</span>
          <button type="button" className="set" autoFocus={steps > 0} /* (back from changing it) */ aria-label="Change email" disabled={busy} onClick={() => void open()}>
            {busy ? '…' : 'Change'}
          </button>
        </>
      ) : (
        <div className="mail" onKeyDown={(e) => e.key === 'Escape' && (close(), e.stopPropagation())}>
          {at === 'typing' ? (
            <form onSubmit={(e: FormEvent) => (e.preventDefault(), email && void send())}>
              <input type="email" aria-label="New email" placeholder="New email" value={typed} readOnly={busy} onChange={(e) => (setTyped(e.target.value), setTrouble(null))} autoComplete="email" autoCapitalize="off" spellCheck={false} autoFocus required />
              <button type="submit" className="go" disabled={busy || !email || email.toLowerCase() === account.email}>
                {busy ? '…' : 'Send code'}
              </button>
              <p className="sent">{cancel}</p>
            </form>
          ) : (
            <Code key={steps} to={email} busy={busy} word="Save" trouble={trouble} enter={take} typing={() => setTrouble(null)}>
              <button type="button" disabled={busy} onClick={() => void send()}>
                Send again
              </button>
              <button type="button" onClick={() => go('typing')}>
                Change
              </button>
              {cancel}
            </Code>
          )}
        </div>
      )}
      {at !== 'sent' && <Trouble said={trouble} />}
    </>
  );
}
