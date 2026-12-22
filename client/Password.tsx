// Your password, where you edit your page: set or changed there at any time, once you are vouched for (Vouch.tsx). Never needed: a code always does. Whoever has
// just signed in with a code and has none is offered one on the page itself (`Offer`), every time they do.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MIN_PASSWORD_LENGTH } from '../shared/protocol';
import type { Account } from '../shared/types';
import { sendVouch, setPassword, useCodedBy } from './account';
import { useSettle, type Settles } from './settle';
import { SAID } from './SignIn';
import { Trouble, Vouch } from './Vouch';

/** A new password, in place of any you had: Set once it is long enough; taken, `done`; not, Failed on the button, or `lapsed` if you have to be vouched for first. `email`, where it is known, is for the browser to keep the password by. It signs you out everywhere else, and says so. Done with the edits, it is set too, and one too short is left there. */
function NewPassword({ email, password, type, done, lapsed, away, settles }: { email?: string; password: string; type: (typed: string) => void; done: () => void; lapsed: () => Promise<void>; away: (left: boolean) => void; settles: Settles }) {
  const field = useRef<HTMLInputElement>(null);
  const [went, setWent] = useState<'typing' | 'asking' | 'failed'>('typing');
  const short = password.length < MIN_PASSWORD_LENGTH;
  const set = async (): Promise<boolean> => {
    if (!password) return true;
    if (went === 'asking' || short) return (field.current?.focus(), false);
    setWent('asking');
    const got = await setPassword(password);
    if (got === 'set') return (done(), true);
    if (got === 'lapsed') await lapsed();
    setWent('failed');
    return false;
  };
  useSettle(settles, 'password', set);
  return (
    <form className="newpassword" onSubmit={(e: FormEvent) => (e.preventDefault(), void set())} onKeyDown={(e) => e.key === 'Escape' && (away(false), e.stopPropagation())} onBlur={(e) => !password && !e.currentTarget.contains(e.relatedTarget) && away(true)}>
      {email && <input type="email" value={email} autoComplete="username" readOnly hidden />}
      <input ref={field} type="password" readOnly={went === 'asking'} aria-label={`New password, ${MIN_PASSWORD_LENGTH} characters or more`} placeholder={`New password (${MIN_PASSWORD_LENGTH}+)`} value={password} autoComplete="new-password" autoFocus onChange={(e) => (type(e.target.value), setWent('typing'))} />
      <button type="submit" className="go" disabled={went === 'asking' || short}>
        {went === 'asking' ? '…' : went === 'failed' ? 'Failed' : 'Set'}
      </button>
      <small>Signs out your other devices</small>
    </form>
  );
}

/** You vouched for with a new password typed already: Done with the edits waits for it, as it does for one too short. */
function Vouching({ typed, settles, ...vouch }: { typed: boolean; settles: Settles } & Parameters<typeof Vouch>[0]) {
  useSettle(settles, 'password', async () => !typed);
  return <Vouch {...vouch} />;
}

/** How long a password just set is said to be. */
const SET_MS = 2500;

/** Just in with a code, and with no password: one offered, gone over with a marker. Pressed, `take`. */
export function Offer({ account, take }: { account: Account; take: () => void }) {
  const email = useCodedBy(account);
  if (account.password || !email) return null;
  return (
    <button type="button" className="offer" onClick={take}>
      Skip the code next time? <span>Set a password</span>
    </button>
  );
}

/** Your password, and Set or Change: in their place you are vouched for, if you have one, and then the field for a new one; a first one's is there at once (and from the start if `asked`), and you are vouched for only if the server asks it. */
export function YourPassword({ account, asked, settles }: { account: Account; asked: boolean; settles: Settles }) {
  const [at, setAt] = useState<'closed' | 'vouching' | 'open' | 'set'>(asked ? 'open' : 'closed');
  /** The new one, kept while you are vouched for. */
  const [typed, setTyped] = useState('');
  /** Come back from the field by its own keys, not by going to another: the way to it is where the keyboard is. */
  const [back, setBack] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  useEffect(() => {
    if (at !== 'set') return;
    const t = setTimeout(() => setAt('closed'), SET_MS);
    return () => clearTimeout(t);
  }, [at]);
  const close = (to: 'closed' | 'set', back: boolean): void => (setTyped(''), setBack(back), setTrouble(null), setAt(to));
  /** Not vouched for (or too long ago): by the password they have, or else a code, sent at once. */
  const lapsed = async (): Promise<void> => {
    const got = account.password ? 'sent' : await sendVouch('password');
    if (got === 'sent') setAt('vouching');
    setTrouble(got === 'sent' ? null : (SAID[got] ?? null));
  };
  if (at === 'vouching') return <Vouching account={account} change="password" typed={!!typed} settles={settles} vouched={() => setAt('open')} cancel={() => close('closed', true)} />;
  if (at === 'open')
    return (
      <>
        <NewPassword email={account.email} settles={settles} password={typed} type={(typed) => (setTyped(typed), setTrouble(null))} done={() => close('set', true)} lapsed={lapsed} away={(left) => close('closed', !left)} />
        <Trouble said={trouble} />
      </>
    );
  return (
    <>
      <span>Password</span>
      <span className="value" role="status">
        {at === 'set' ? 'Set' : account.password ? '••••••••' : 'None'}
      </span>
      <button type="button" className="set" autoFocus={back} aria-label={account.password ? 'Change password' : 'Set a password'} onClick={() => setAt(account.password ? 'vouching' : 'open')}>
        {account.password ? 'Change' : 'Set'}
      </button>
    </>
  );
}
