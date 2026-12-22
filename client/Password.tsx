// Your password, on your page: set or changed there at any time. Never needed: a code always does. Whoever has just signed
// in with a code and has none finds it marked, every time they do.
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

/** Your password: a word that opens into the field for a new one, in its place. Just in with a code, and with none, it is asked aloud, under the marker. */
export function YourPassword({ account }: { account: Account }) {
  const [at, setAt] = useState<'closed' | 'open' | 'set'>('closed');
  const email = useCodedBy(account);
  const marked = at === 'closed' && !account.password && !!email;
  useEffect(() => {
    if (at !== 'set') return;
    const t = setTimeout(() => setAt('closed'), SET_MS);
    return () => clearTimeout(t);
  }, [at]);
  return (
    <div className={`yourpassword${marked ? ' marked' : at === 'open' ? ' open' : ''}`}>
      {at === 'open' ? (
        <NewPassword email={email ?? undefined} changing={!!account.password} done={() => setAt('set')} away={() => setAt('closed')} />
      ) : (
        <button type="button" aria-live="polite" onClick={() => setAt('open')}>
          {marked && 'Skip the code next time? '}
          <span>{at === 'set' ? 'Password set' : account.password ? 'Change password' : 'Set a password'}</span>
        </button>
      )}
    </div>
  );
}
