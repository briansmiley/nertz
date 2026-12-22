// Your password, where you edit your page: set or changed there at any time. Never needed: a code always does. Whoever has
// just signed in with a code and has none is offered one on the page itself (`Offer`), every time they do.
import { useEffect, useState, type FormEvent } from 'react';
import { MIN_PASSWORD_LENGTH } from '../shared/protocol';
import type { Account } from '../shared/types';
import { setPassword, useCodedBy } from './account';

/** A new password, in place of any you had: Set once it is long enough; taken, `done`; not, Failed on the button. `email`, where it is known, is for the browser to keep the password by. `changing` one signs you out everywhere else, and says so. */
function NewPassword({ email, changing, done, away }: { email?: string; changing: boolean; done?: () => void; away?: () => void }) {
  const [password, setTyped] = useState('');
  const [went, setWent] = useState<'typing' | 'asking' | 'failed'>('typing');
  const short = password.length < MIN_PASSWORD_LENGTH;
  const set = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (went === 'asking' || short) return;
    setWent('asking');
    if (await setPassword(password)) done?.();
    else setWent('failed');
  };
  return (
    <form className="newpassword" onSubmit={(e) => void set(e)} onKeyDown={(e) => away && e.key === 'Escape' && (away(), e.stopPropagation())} onBlur={(e) => !password && !e.currentTarget.contains(e.relatedTarget) && away?.()}>
      {email && <input type="email" value={email} autoComplete="username" readOnly hidden />}
      <input type="password" aria-label={`New password, ${MIN_PASSWORD_LENGTH} characters or more`} placeholder={`New password (${MIN_PASSWORD_LENGTH}+)`} value={password} autoComplete="new-password" autoFocus onChange={(e) => (setTyped(e.target.value), setWent('typing'))} />
      <button type="submit" className="go" disabled={went === 'asking' || short}>
        {went === 'asking' ? '…' : went === 'failed' ? 'Failed' : 'Set'}
      </button>
      {changing && <small>Signs out your other devices</small>}
    </form>
  );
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

/** Your password, and Set or Change: in their place the field for a new one, there at once if `asked`. */
export function YourPassword({ account, asked }: { account: Account; asked: boolean }) {
  const [at, setAt] = useState<'closed' | 'open' | 'set'>(asked ? 'open' : 'closed');
  const email = useCodedBy(account) ?? account.email;
  useEffect(() => {
    if (at !== 'set') return;
    const t = setTimeout(() => setAt('closed'), SET_MS);
    return () => clearTimeout(t);
  }, [at]);
  if (at === 'open') return <NewPassword email={email} changing={!!account.password} done={() => setAt('set')} away={() => setAt('closed')} />;
  return (
    <>
      <span>Password</span>
      <span className="value" role="status">
        {at === 'set' ? 'Set' : account.password ? '••••••••' : 'None'}
      </span>
      <button type="button" className="set" aria-label={account.password ? 'Change password' : 'Set a password'} onClick={() => setAt('open')}>
        {account.password ? 'Change' : 'Set'}
      </button>
    </>
  );
}
