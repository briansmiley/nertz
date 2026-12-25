// The way in, where the home pad turns to it: two equal buttons, Google or email. Email opens in its own place into an
// address and Send code, then the code sent to it typed back; or, for whoever has set one, the address and their
// password. Signed in, the pad is your page (client/Profile.tsx).
import { animate, m, useMotionValue } from 'motion/react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { EMAIL_CODE_LENGTH, EMAIL_CODE_RANKS } from '../shared/protocol';
import type { Suit, Way } from '../shared/types';
import { byPassword, enterCode, enterPassword, sendCode, signIn, type AskedEmail, type Entered, type Opened } from './account';
import { backOf, Face, LABEL } from './cards/Face';
import { useYourColour } from './colours';
import { calm, usePrefs } from './prefs';

/** What went wrong, said shortly. */
export const SAID: Partial<Record<AskedEmail | Entered, string>> = { bad: 'That isn’t an email address', busy: 'Too many tries: wait a minute', enough: 'Enough codes for this address today', unsent: 'Couldn’t send the code: try again', failed: 'Couldn’t reach the server', wrong: 'Wrong code', spent: 'That code is used up: send another', lapsed: 'That took too long: start again' };
/** The same for a password, where it differs. */
const SAID_PASSWORD: Partial<Record<Opened, string>> = { ...SAID, wrong: 'Wrong email or password', enough: 'Too many tries for this address today' };

const SUITS: Suit[] = ['S', 'H', 'D', 'C'];
/** Each half of a card's turn (s), to edge-on or down from it, at an even rate: as the home page's fan turns (client/Spread.tsx). */
const HALF = 0.2;
/** How long a code that is not the one stays to be looked at, or put right, before its cards turn back over (ms). */
const WRONG_MS = 2000;

/** A place in a code: a card, face-down (`rank` null) until its character is typed. Whenever `rank` changes it turns to edge-on as it was, and down again as it is now. */
function Place({ suit, rank, next }: { suit: Suit; rank: number | null; next: boolean }) {
  const { night, fourColour } = usePrefs();
  const colour = useYourColour();
  /** The side that is up: a rank's face, or the back (null). */
  const [shown, setShown] = useState(rank);
  /** How far it is turned: 0 lying flat, 90 or -90 edge-on. */
  const angle = useMotionValue(0);
  useEffect(() => {
    if (calm()) return (setShown(rank), angle.set(0));
    const from = angle.get();
    const edge = from < 0 ? -90 : 90; // (typed over while still coming down, it goes back up the way it came)
    const to = shown === rank ? 0 : edge;
    const move = animate(angle, to, { duration: (HALF * Math.abs(to - from)) / 90, ease: 'linear', onComplete: () => shown !== rank && (angle.set(-edge), setShown(rank)) });
    return () => move.stop();
  }, [rank, shown, angle]);
  return (
    <span className={`place${next ? ' next' : ''}`} aria-hidden="true">
      <m.span className="turn" style={{ rotateY: angle }}>
        {shown === null ? (
          <span {...backOf(colour, 'plain', false)} />
        ) : (
          <span className="front">
            <Face suit={suit} rank={shown} mini={false} deck="big" night={night} four={fourColour} />
          </span>
        )}
      </m.span>
    </span>
  );
}

/** The code sent to `to`, typed back (a new one for each sent, to start again empty), each character a card in Big print: entered once its last card is down. If it is not the one (`enter` says) it stays a moment, to be put right or typed over, and is wiped. Over it where it went, or what went wrong (`trouble`), and under it what else there is to do about it. */
export function Code({ to, busy, word, trouble, enter, typing, children }: { to: string; busy: boolean; word: string; trouble: string | null; enter: (code: string) => Promise<boolean>; typing: () => void; children: ReactNode }) {
  /** What the field has, in small letters or capitals as typed: put in capitals there, a phone's keyboard may type it twice. */
  const [typed, setTyped] = useState('');
  const code = typed.toUpperCase();
  /** Each place's suit, by lot: its card keeps it as the others are typed. */
  const [suits] = useState(() => Array.from({ length: EMAIL_CODE_LENGTH }, () => SUITS[Math.floor(Math.random() * SUITS.length)]!));
  /** What is typed was tried, and is not the one. */
  const [wrong, setWrong] = useState(false);
  useEffect(() => {
    if (!wrong) return;
    const wipe = setTimeout(() => {
      setTyped('');
      setWrong(false);
      if (latest.current.trouble === SAID.wrong) typing(); // (said long enough; any other trouble is still so)
    }, WRONG_MS);
    return () => clearTimeout(wipe);
  }, [wrong]);
  const next = Math.min(code.length, EMAIL_CODE_LENGTH - 1);
  const at = to.lastIndexOf('@');
  const go = async (): Promise<void> => {
    clearTimeout(entering.current);
    if (code.length !== EMAIL_CODE_LENGTH || busy) return;
    setWrong(false);
    if (!(await enter(code))) setWrong(true);
  };
  const entering = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ go, trouble });
  latest.current = { go, trouble };
  useEffect(() => {
    if (code.length !== EMAIL_CODE_LENGTH) return;
    entering.current = setTimeout(() => void latest.current.go(), calm() ? 0 : 2 * HALF * 1000);
    return () => clearTimeout(entering.current);
  }, [code]);
  return (
    <form onSubmit={(e) => (e.preventDefault(), void go())}>
      <p className="to">
        {trouble ? (
          <span className="trouble" role="alert">
            {trouble}
          </span>
        ) : (
          <>
            {/* (An address too long for its line breaks before its "@" if it can.) */}
            Code sent to {to.slice(0, at)}
            <wbr />
            {to.slice(at)}
          </>
        )}
      </p>
      <div className="code">
        {suits.map((suit, i) => (
          <Place key={i} suit={suit} rank={code[i] ? LABEL.indexOf(code[i]!) : null} next={i === next} />
        ))}
        {/* One field, unseen over all the cards, so the phone's own filling in of codes, a paste and a screen reader find what they look for. */}
        <input
          aria-label={`The code sent to ${to}`}
          value={typed}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          onSelect={({ currentTarget: field }) => {
            // (Its caret cannot be seen, so it stays at the end, where the next card goes, wherever the cards are pressed.)
            const end = field.value.length;
            if (field.selectionStart === field.selectionEnd && field.selectionEnd !== end) field.setSelectionRange(end, end);
          }}
          onChange={(e) => {
            if (busy) return; // (one is being tried)
            const all = [...e.target.value].filter((c) => EMAIL_CODE_RANKS.includes(c.toUpperCase())).join('');
            // After one that is not the one, what is typed starts another; after one not yet tried, it is let go.
            const kept = (wrong && all.length > EMAIL_CODE_LENGTH && all.startsWith(typed) ? all.slice(EMAIL_CODE_LENGTH) : all).slice(0, EMAIL_CODE_LENGTH);
            if (kept === typed) return; // (nothing a code may have, or no room for it)
            setTyped(kept);
            setWrong(false);
            typing();
          }}
        />
      </div>
      <button type="submit" className="go" disabled={busy || code.length !== EMAIL_CODE_LENGTH}>
        {busy ? '…' : word}
      </button>
      <p className="sent">
        {children}
      </p>
    </form>
  );
}

/** Google's "G", in its four colours, as its sign-in branding asks. */
function GoogleG() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** An envelope, drawn in the button's ink. */
function Envelope() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <rect x="3" y="5.5" width="18" height="13" rx="2" />
      <path d="m3.8 6.6 8.2 6.4 8.2-6.4" />
    </svg>
  );
}

export function SignIn({ ways, head }: { ways: Way[]; head: ReactNode }) {
  const codes = ways.includes('email');
  const passwords = ways.includes('password');
  /** Email chosen: the address is open under the buttons (at once, for whoever last used a password here). */
  const [open, setOpen] = useState(() => passwords && byPassword());
  /** What goes with the address: a password, or a code sent to it. */
  const [withPassword, setWithPassword] = useState(() => !codes || (passwords && byPassword()));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  /** The address a code went to, once one has. */
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sends, setSends] = useState(0);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);

  const ask = async (to: string): Promise<void> => {
    setBusy(true);
    const got = await sendCode(to);
    setBusy(false);
    setTrouble(SAID[got] ?? null);
    if (got === 'sent') (setSentTo(to), setSends((n) => n + 1));
  };
  const enter = async (to: string, code: string): Promise<boolean> => {
    setBusy(true);
    const got = await enterCode(to, code);
    setBusy(false); // (signed in, this page is gone)
    if (got !== 'in') setTrouble(SAID[got] ?? null);
    return got === 'in';
  };
  const enterWith = async (to: string): Promise<void> => {
    setBusy(true);
    const got = await enterPassword(to, password);
    setBusy(false);
    if (got !== 'in') setTrouble(SAID_PASSWORD[got] ?? null);
  };

  const submitEmail = (e: FormEvent) => {
    e.preventDefault();
    const to = email.trim();
    if (!to || busy) return;
    if (!withPassword) void ask(to);
    else if (password) void enterWith(to);
  };

  return (
    <div className="profile signin">
      <div className="you">
        {head}
        <h2>Sign in</h2>
      </div>
      {/* The ways in, as their marks side by side (what each is, in its tip). The email one, pressed, stays pressed and
          opens the address on the lines under them; pressed again, puts it away. */}
      <div className="bys">
        {ways.includes('google') && (
          <button type="button" className="by" aria-label="Sign in with Google" data-tip="Sign in with Google" onClick={() => void signIn()}>
            <GoogleG />
          </button>
        )}
        {(codes || passwords) && (
          <button type="button" className="by" aria-label="Sign in with email" aria-pressed={open} data-tip="Sign in with email" onClick={() => (setOpen(!open), setSentTo(null), setTrouble(null))}>
            <Envelope />
          </button>
        )}
      </div>
      {open && (
        <div className="mail">
          {!sentTo ? (
            <form key={String(withPassword)} /* (turned to the other way, the field to fill next is the one to type in) */ className={withPassword ? 'withpassword' : undefined} onSubmit={submitEmail}>
              <input type="email" aria-label="Email" placeholder="Email" value={email} onChange={(e) => (setEmail(e.target.value), setTrouble(null))} autoComplete={withPassword ? 'username' : 'email'} autoCapitalize="off" spellCheck={false} autoFocus required />
              {withPassword && <input type="password" aria-label="Password" placeholder="Password" value={password} onChange={(e) => (setPassword(e.target.value), setTrouble(null))} autoComplete="current-password" autoFocus={!!email} required />}
              <button type="submit" className="go" disabled={busy || !email.trim() || (withPassword && !password)}>
                {busy ? '…' : withPassword ? 'Sign in' : 'Send code'}
              </button>
              {codes && passwords && (
                <p className="sent">
                  <button type="button" disabled={busy} onClick={() => (setWithPassword(!withPassword), setPassword(''), setTrouble(null))}>
                    {withPassword ? 'Send a code instead' : 'Use a password'}
                  </button>
                </p>
              )}
            </form>
          ) : (
            <Code key={sends} to={sentTo} busy={busy} word="Sign in" trouble={trouble} enter={(code) => enter(sentTo, code)} typing={() => setTrouble(null)}>
              <button type="button" disabled={busy} onClick={() => void ask(sentTo)}>
                Send again
              </button>
              <button type="button" disabled={busy} onClick={() => (setSentTo(null), setTrouble(null))}>
                Change
              </button>
            </Code>
          )}
        </div>
      )}
      {trouble && !(open && sentTo) && (
        <p className="error" role="alert">
          {trouble}
        </p>
      )}
    </div>
  );
}
