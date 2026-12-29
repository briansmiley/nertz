// The home page: its pad's form to sit down at a table, and the other sides it turns over to.
import { rename, sitter as sitterOf, signedIn as signedInAs, signIn, signOut, useAccount, waysIn } from './account';
import { addressIn, goBack, roomIn, roomInUrl, showPage, showWayIn } from './address';
import { SignIn } from './SignIn';
import { PeopleList, Profile, Theirs } from './Profile';
import { RealHistory, RealSide } from './Real';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { cleanName, isRoomCode, MAX_NAME_LENGTH, ROOM_CODE_LENGTH } from '../shared/protocol';
import type { TableSummary } from '../shared/types';
import { OwnBacks } from './BackPicker';
import { usePicture } from './picture';
import { Back } from './Menu';
import { create, join, type Reach } from './net';
import { GlobeOff, SignInDoor } from './icons';
import { press } from './actions';
import { touchOnly } from './prefs';
import { Pad } from './Pad';
import { Spread } from './Spread';
import { useGone, useTables } from './tables';
import { keepTyped, lastName, rememberedName, rememberName, satDownAs } from './name';
import { useRemembered, useUnfinished } from './who';
import type { HomeView, Side } from './view';

/**
 * Sit down at table `room`, or with null ask the server to open a new one (it picks the code). A guest's name is
 * remembered by the browser (`remember`); an account's is the account's, and so may the one sat down under offline be
 * (`lastName`), where nobody is signed in to say.
 */
function enter(room: string | null, name: string, remember: boolean): void {
  if (remember) rememberName(name);
  satDownAs(name);
  if (room) join(room, name);
  else create(name);
}

/** How long the form waits for the server to say who is signed in before a guest can sit down anyway. */
const GUEST_AFTER_MS = 1000;

/** What a table is doing, as its line of the list says it. */
const roundOf = (t: TableSummary): string => (t.idle ? 'idle' : t.playing ? `round ${t.round}` : t.round > 0 ? `after round ${t.round}` : 'not started');

/** The tables someone is at just now (server/index.ts `/tables`), how many beside the word; pressed, the list; a line of it, that table. */
function Tables({ onPick }: { onPick: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const known = useTables(open);
  return (
    <div className="tables">
      <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
        Tables{known && ` (${known.open})`}
      </button>
      {open &&
        known &&
        (known.tables.length ? (
          <ul>
            {known.tables.map((t) => (
              <li key={t.code}>
                {/* (a name's spaces do not break: no bot's 🤖 is left at the end of a line without its name) */}
                <button
                  type="button"
                  className={t.idle ? 'idle' : undefined}
                  data-tip={[t.names.map((name) => name.replaceAll(' ', '\u00a0')).join(', '), t.watching && `${t.watching} watching`].filter(Boolean).join(' · ')}
                  onClick={() => onPick(t.code)}
                >
                  <b>{t.code}</b>
                  <span className="names">{t.names.join(', ')}</span>
                  <span>
                    {t.names.length}/{t.seats}
                  </span>
                  <span>{roundOf(t)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">No tables yet</p>
        ))}
    </div>
  );
}

/** Your picture, or where there is none (or it will not load) the first letter of your name; for no name yet (a guest's, or an account's), the figure of nobody in particular. */
function Avatar({ picture: src, name }: { picture: string | null; name: string | null }) {
  const picture = usePicture(src);
  if (picture.src) return <img src={picture.src} alt="" onError={picture.onError} />;
  if (!name)
    return (
      <i className="nobody" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="8.5" r="4.6" />
          <path d="M2.5 25c0-6.2 4.3-10.2 9.5-10.2s9.5 4 9.5 10.2z" />
        </svg>
      </i>
    );
  return <i aria-hidden="true">{[...name][0]!.toUpperCase()}</i>;
}

/**
 * The home page, its pad turned over to the side that is up (`at`: client/view.ts): the form; your page, or on it who
 * you follow, a real game or all of them; someone else's; the way in; or loading, until it is known which of those a page is.
 */
export function Home({ error, busy, at, reach }: { error: string | null; busy: boolean; at: HomeView; reach: Reach }) {
  /** The table the address named as this page came up: kept, though a join it refuses takes it out of the address. Offered whatever the settings say; offline, it waits for Play online. */
  const [invited] = useState(roomInUrl);
  /** That the table an invite link named is gone (`useGone`), until you sit down somewhere. */
  const [gone, setGone] = useState<string | null>(null);
  /** The name written in the field: a guest's own (the browser remembers it), or the first for an account with none yet. Never an account's name. With no server to say who is signed in: the one you last sat down under. */
  const [name, setName] = useState(reach.server ? rememberedName : lastName);
  const account = useAccount();
  const signedIn = signedInAs(account);
  const ways = waysIn(account);
  /** This browser has sat down as a guest before (it remembers the name). */
  const [before] = useState(() => !!rememberedName());
  /** A second gone by on this page: the server not having said who is signed in by then, a guest sits down as if from `before`, rather than nobody at all. */
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), GUEST_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  /** Offline, whoever was signed in here last (client/who.ts): still you, with no page to open, until you sign out. */
  const remembered = useRemembered();
  const unfinished = useUnfinished();
  const offlineYou = !reach.server && remembered?.name ? remembered : null;
  /** Whose real game it is: while the server has not said who is signed in, that of whoever was last, at the page that is up. */
  const page = addressIn(location.pathname);
  const writer = signedIn ?? (account === 'unknown' && remembered && page ? { id: remembered.id, handle: page.handle } : null);
  const sits = offlineYou ? 'you' : sitterOf(account, before || waited);
  const clean = cleanName(name);
  /** The name you sit down under: your account's, or the one written in the field. */
  const sitAs = sits === 'you' ? (signedIn ?? offlineYou)!.name! : sits === 'wait' ? '' : clean;
  /** Sits down. Signed in with no name yet, the one written becomes the name you go by. */
  const go = (room: string | null): void => {
    setGone(null);
    if (signedIn && sits === 'name') void rename(sitAs);
    enter(room, sitAs, !signedIn && reach.server);
  };
  const side = at.side;
  /** The side the pad shows, which is `side` once it has turned over to it: on a page (yours, who you follow, or someone else's), the page is laid out for it. */
  const [up, setUp] = useState<Side>(side);
  /**
   * Sign in: the ways in, on the pad; or straight to Google, where it is the only way. Signing in from the pad turns it
   * to your page (at someone's page, it stays there: client/address.ts `cameIn`); signing out of your page turns it back
   * to the form (client/account.ts), never through the way in.
   */
  const signInNow = () => (ways?.length === 1 && ways[0] === 'google' ? void signIn() : showWayIn());
  const [code, setCode] = useState(invited);
  // The table an invite link named is gone: said at once, as joining it would, and its code taken out of the field.
  useGone(reach.others ? invited : '', () => {
    setGone(`Table ${invited} not found.`);
    setCode((c) => (c === invited ? '' : c));
  });
  const nameField = useRef<HTMLInputElement>(null);
  const typed = code.trim().toUpperCase();
  const ready = !!sitAs && !busy;
  /** That the table an invite link named has been set aside ("Start or join another table"): the form as it always is. */
  const [aside, setAside] = useState(false);
  /**
   * Come by an invite link (online, its table not gone): its Join is the form's one big button, New Table, the code and
   * the tables set aside. Whatever the name, so the form does not change under you as you write or wipe one: with none,
   * Join waits for it. With a name already there, Join has the focus, so Enter (or a tap) sits you down; never the link
   * on its own. On a phone it has none: there is no Enter to press, and the focus would only draw its ring round Join.
   */
  const joinFirst = !!invited && isRoomCode(invited) && reach.others && code === invited && !aside;
  /** A table picked off the list: as if its code were typed and Join pressed; without a name yet, the code waits in its field for one. */
  const pick = (room: string) => {
    if (busy) return;
    setCode(room);
    if (ready) go(room);
    else nameField.current?.focus();
  };
  const field = (
    <input
      ref={nameField}
      autoFocus={!(joinFirst && ready)}
      aria-label="Name"
      placeholder="Name"
      value={name}
      maxLength={MAX_NAME_LENGTH}
      onChange={(e) => (setName(e.target.value), signedIn || keepTyped(e.target.value, !reach.server))}
      autoComplete="nickname"
    />
  );

  // Enter in the form does the obvious thing: join if a code is filled in, otherwise start a table.
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    if (!typed) go(null);
    else if (isRoomCode(typed) && reach.others) go(typed); // (offline, Join waits for Play online)
  };

  return (
    <main className={`home${up === 'page' || up === 'following' || up === 'followers' || up === 'real' || up === 'games' || up === 'theirs' ? ' ownpage' : ''}${up === 'real' ? ' realpage' : ''}`}>
      <div className="hero">
        <Spread />
        <h1>Nertz!</h1>
      </div>

      <Pad side={side} up={up} onUp={setUp}>
        {(side === 'following' || side === 'followers') && signedIn ? (
          <PeopleList list={side} head={<Back onClick={() => goBack(signedIn.handle)} />} onTable={pick} />
        ) : at.side === 'real' && writer ? (
          <RealSide key={writer.id} account={writer} game={at.game} back={() => goBack(writer.handle)} />
        ) : side === 'games' && signedIn ? (
          <RealHistory key={signedIn.id} account={signedIn} back={() => goBack(signedIn.handle)} />
        ) : side === 'page' && signedIn ? (
          <Profile key={signedIn.id} account={signedIn} head={<Back onClick={() => goBack()} />} />
        ) : at.side === 'theirs' ? (
          <Theirs handle={at.handle} head={<Back onClick={() => goBack()} />} />
        ) : side === 'in' && ways ? (
          <SignIn ways={ways} head={<Back onClick={() => goBack()} />} />
        ) : side === 'wait' ? (
          <h2>Loading…</h2>
        ) : (
          <form onSubmit={submit}>
            {/* The form has two text fields, so without a submit button Enter submits nothing. */}
            <button type="submit" hidden />
            <h2>Pull up a chair</h2>
            {sits === 'you' && signedIn ? (
              <div className="named">
                <button type="button" className="you" onClick={() => showPage(signedIn.handle)}>
                  <Avatar picture={signedIn.picture} name={signedIn.name} />
                  <span>{signedIn.name}</span>
                </button>
                <OwnBacks compact />
              </div>
            ) : sits === 'you' && offlineYou ? (
              <div className="named">
                <span className="guest">
                  <span className="you">
                    <Avatar picture={offlineYou.picture} name={offlineYou.name} />
                    <span>{offlineYou.name}</span>
                  </span>
                  <button type="button" className="out" onClick={() => void signOut()}>
                    Sign out
                  </button>
                </span>
                <OwnBacks compact />
              </div>
            ) : sits === 'guest' ? (
              <>
                <div className="named">
                  <span className="guest">
                    <span className="you">
                      <Avatar picture={null} name={null} />
                      <span>Guest</span>
                    </span>
                    {ways && (
                      <button type="button" className="signin-now" onClick={signInNow}>
                        <SignInDoor />
                        Sign in
                      </button>
                    )}
                  </span>
                  <OwnBacks compact />
                </div>
                <div className="plays">{field}</div>
              </>
            ) : sits === 'name' ? (
              <div className="named">
                <span className="own">
                  {signedIn && (
                    <button type="button" className="you" aria-label="Your page" data-tip="Your page" onClick={() => showPage(signedIn.handle)}>
                      <Avatar picture={signedIn.picture} name={null} />
                    </button>
                  )}
                  {field}
                </span>
                <OwnBacks compact />
              </div>
            ) : (
              <div className="named" />
            )}
            {(error ?? gone) && (
              <p className="error" role="alert">
                {error ?? gone}
              </p>
            )}
            {unfinished && (
              <p className="error" role="alert">
                Not signed out yet. Keep this page open.
              </p>
            )}
            {joinFirst ? (
              // (its own key: when the table turns out gone, the focus goes with Join, not over to New Table. And a new one
              // once who sits down is known: signed in, the account is only known after the page is up, and Join takes the focus then.)
              <div className="ways" key={sits === 'wait' ? 'invited-waiting' : 'invited'}>
                <button type="button" className="go" autoFocus={ready && !touchOnly()} disabled={!ready} onClick={() => go(invited)}>
                  {busy ? 'Connecting…' : `Join table ${invited}`}
                </button>
              </div>
            ) : (
              <div className="ways">
                <button type="button" className="go" disabled={!ready} onClick={() => go(null)}>
                  {busy && !typed ? 'Connecting…' : 'New Table'}
                </button>
                {(reach.others || invited) && <div className="way">
                  <label htmlFor="code">Join existing table</label>
                  <div className="pair">
                    <input
                      id="code"
                      className="code"
                      value={code}
                      maxLength={ROOM_CODE_LENGTH}
                      onChange={(e) => setCode(e.target.value.toUpperCase())}
                      onPaste={(e) => {
                        // A whole invite link pasted here is its table's code, not the link's first four letters. A link
                        // copied as a link alone may come as a URL with no plain text.
                        const linked = roomIn(e.clipboardData.getData('text') || e.clipboardData.getData('text/uri-list'));
                        if (!linked) return;
                        e.preventDefault();
                        setCode(linked);
                      }}
                      placeholder="ABCD"
                      autoCapitalize="characters"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button type="button" className="go" disabled={!ready || !isRoomCode(typed) || !reach.others} onClick={() => go(typed)}>
                      {busy && typed ? '…' : 'Join'}
                    </button>
                    {!reach.others && (
                      <button type="button" className="reach" aria-label="Offline mode: play online" data-tip="Offline mode" onClick={() => press('online', null)}>
                        <GlobeOff />
                      </button>
                    )}
                  </div>
                </div>}
              </div>
            )}
            {joinFirst ? (
              <button type="button" className="quiet" onClick={() => setAside(true)}>
                Start or join another table
              </button>
            ) : (
              reach.others && <Tables onPick={pick} />
            )}
          </form>
        )}
      </Pad>
    </main>
  );
}
