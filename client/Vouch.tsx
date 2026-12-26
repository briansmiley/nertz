// That it is you, before how you sign in is changed (Email.tsx, Password.tsx): the password you have, or, for whoever has
// none or does not know it, a code sent to the address you have.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Account, Change } from '../shared/types';
import { sendVouch, vouchByCode, vouchByPassword } from './account';
import { Code, SAID } from './SignIn';

/** Asking the server one thing at a time, and what went wrong with it. An answer that comes once what asked has been left (`leave`, or gone from the page) is not heard: null. */
export function useAsking() {
  const turn = useRef(0);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  useEffect(() => () => void turn.current++, []);
  const ask = async <T extends string>(asking: () => Promise<T>): Promise<T | null> => {
    const mine = turn.current;
    setBusy(true);
    const got = await asking();
    if (turn.current !== mine) return null;
    setBusy(false);
    return got;
  };
  const leave = (): void => (turn.current++, setBusy(false), setTrouble(null));
  return { busy, trouble, setTrouble, ask, leave };
}

/** What went wrong, under what it was. */
export function Trouble({ said }: { said: string | null }) {
  return (
    said && (
      <p className="error" role="alert">
        {said}
      </p>
    )
  );
}

/** Your password asked for, before `change`; or, for a code instead (or with no password, one having been sent), that. Said, `vouched`; put away by Cancel, or Escape. */
export function Vouch({ account, change, vouched, cancel }: { account: Account; change: Change; vouched: () => void; cancel: () => void }) {
  const [by, setBy] = useState<'password' | 'code'>(account.password ? 'password' : 'code');
  const [password, setPassword] = useState('');
  /** Codes sent: a new one starts empty. */
  const [sends, setSends] = useState(0);
  const { busy, trouble, setTrouble, ask, leave } = useAsking();
  const send = async (): Promise<void> => {
    if (busy) return;
    const got = await ask(() => sendVouch(change));
    if (got === 'sent') (leave(), setPassword(''), setBy('code'), setSends((n) => n + 1));
    else if (got) setTrouble(SAID[got] ?? null);
  };
  const say = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || !password) return;
    const got = await ask(() => vouchByPassword(change, password));
    if (got === 'in') vouched();
    else if (got) setTrouble(got === 'wrong' ? 'Wrong password' : got === 'enough' ? 'Too many tries today: use a code' : (SAID[got] ?? null));
  };
  const enter = async (code: string): Promise<boolean> => {
    const got = await ask(() => vouchByCode(code));
    if (got === 'in') vouched();
    else if (got) setTrouble(SAID[got] ?? null);
    return got === 'in';
  };
  const away = (
    <button type="button" onClick={cancel}>
      Cancel
    </button>
  );
  return (
    <>
      <div className="mail" onKeyDown={(e) => e.key === 'Escape' && (cancel(), e.stopPropagation())}>
        {by === 'password' ? (
          <form onSubmit={(e) => void say(e)}>
            <input type="email" value={account.email ?? ''} autoComplete="username" readOnly hidden />
            <input type="password" aria-label="Current password" placeholder="Current password" value={password} readOnly={busy} onChange={(e) => (setPassword(e.target.value), setTrouble(null))} autoComplete="current-password" autoFocus required />
            <button type="submit" className="go" disabled={busy || !password}>
              {busy ? '…' : 'Next'}
            </button>
            <p className="sent">
              <button type="button" disabled={busy} onClick={() => void send()}>
                Send a code instead
              </button>
              {away}
            </p>
          </form>
        ) : (
          <Code key={sends} to={account.email ?? ''} busy={busy} word="Next" trouble={trouble} enter={enter} typing={() => setTrouble(null)}>
            <button type="button" disabled={busy} onClick={() => void send()}>
              Send again
            </button>
            {account.password && (
              <button type="button" disabled={busy} onClick={() => (leave(), setBy('password'))}>
                Use your password
              </button>
            )}
            {away}
          </Code>
        )}
      </div>
      {by === 'password' && <Trouble said={trouble} />}
    </>
  );
}
