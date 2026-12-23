// Settings. Two kinds, kept apart:
// - `Corner`: on every screen, bottom left, one button (☰) and the menu it opens
//   (Menu.tsx): your settings at the top (`YourSettings`: sound, motion, keys),
//   and under them sound on or off (also a key of your choosing, M at first),
//   what can be done to the table during a round (actions.ts), and on a phone
//   the way to feedback (elsewhere it has a button of its own, bottom right) and,
//   while a round is on, to the score sheet.
//   While the sound is off, a small badge in the chat bar (Chat.tsx)
//   says so, and turns it back on. The score sheet's gear opens the same menu.
//   Signed in, your Beacon too (server/beacon.ts): who is pinged when you sit down,
//   and whether the pings of those you follow come to this browser.
//   Whoever hosts finds the table's own settings at the bottom of theirs: chat
//   and voice, whether the table is listed, and between rounds the seats.
// - `TableRules`: the seats and whether the table is private, as art on the lobby sheet, for everyone to read.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { percent } from '../shared/numbers';
import { DECKS, fewestSeats, MAX_PLAYERS } from '../shared/protocol';
import { BEACONS, PING_GAPS, type Account, type Beacon, type PingGap, type RoomView } from '../shared/types';
import { setSeats, setUnlisted, useConnected, useReach } from './net';
import { actionsAt } from './actions';
import { Menu, openCorner, useCorner } from './Menu';
import { BellIcon, Bug, Gear, Incognito, MenuIcon, TimerIcon, Turn, WholeScreenIcon, warmMenuIcons } from './icons';
import { OwnBacks } from './BackPicker';
import { useDismiss } from './dismiss';
import { FeedbackSlip } from './Feedback';
import { Results } from './Sheet';
import { Dropdown } from './Dropdown';
import { UsageSlip } from './Usage';
import { setBeacon, setGap, signedIn, useAccount } from './account';
import { useChoice } from './choice';
import { install, useInstallable } from './install';
import { usePush } from './push';
import { useRemembered } from './who';
import { fitting } from './fittings';
import { useWindow } from './viewport';
import { shapeOf } from './layout';
import { SaidWord, useHotkey } from './hotkey';
import { CHANNELS, FACES, facesOf, getPrefs, HOTKEYS, keyName, setLevel, setPrefs, takeKey, touchOnly, usePrefs, type Faces, type Hotkey, type Levels, type Prefs } from './prefs';
import { MicLevels } from './MicLevels';
import { setSocial, useSocial } from './social';
import { store } from './store';

/** Each hotkey as the settings list it. */
const HOTKEY_LABELS: Record<Hotkey, string> = { soundKey: 'Mute sound', voiceKey: 'Mute mic', pauseKey: 'Pause' };

/** Each choice of whose faces you see on the cards in the middle, as the settings list it, and as its (i) says it. */
const FACES_SAID: Record<Faces, [string, string]> = {
  owner: ["Owner's", 'each in the style its owner chose'],
  mine: ['Mine', 'all in your style (consistent)'],
  big: [DECKS.big, `all in ${DECKS.big} (legible)`],
};

/**
 * A small (i) beside a setting: its explanation shows on hover, on keyboard focus, or on a tap (which focuses it; a
 * tap anywhere else puts it away). Inside a checkbox's label, so a click on it must not tick the box. Its empty
 * `data-tip` keeps the tip of anything it sits in from showing over its own. As it shows, its tip
 * is lifted out of the menu's scrolling settings so they don't cut it off. A scroll puts a tapped tip away.
 * A tip pointed at or tabbed to goes along with its row.
 */
function Info({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const info = ref.current!;
    const scroll = () => {
      if (info.matches(':focus:not(:focus-visible)')) info.blur();
      if (info.matches(':focus, :hover')) lift(info);
    };
    addEventListener('scroll', scroll, true);
    return () => removeEventListener('scroll', scroll, true);
  }, []);
  return (
    <span
      ref={ref}
      className="info"
      data-tip=""
      role="button"
      tabIndex={0}
      aria-label="More about this"
      onFocus={(e) => lift(e.currentTarget)}
      onMouseEnter={(e) => lift(e.currentTarget)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.focus();
      }}
    >
      i<span className="tip" role="tooltip">{children}</span>
    </span>
  );
}

/** Fix the tip under its row, outside any scrolling box that would cut it off. */
function lift(info: HTMLElement) {
  const tip = info.querySelector<HTMLElement>('.tip')!;
  tip.style.cssText = 'display: block';
  const want = tip.getBoundingClientRect();
  tip.style.cssText = `position: fixed; left: 0; top: 0; width: ${getComputedStyle(tip).width}`;
  // (Twice: the slip it is in is turned a little, so one step leaves it a few pixels off.)
  for (let i = 0; i < 2; i++) {
    const at = tip.getBoundingClientRect();
    tip.style.left = `${parseFloat(tip.style.left) + want.left - at.left}px`;
    tip.style.top = `${parseFloat(tip.style.top) + want.top - at.top}px`;
  }
}

/** Each choice of who your Beacon pings, as the settings list it. */
const BEACON_SAID: Record<Beacon, string> = { followers: 'All followers', mutuals: 'Mutuals', off: 'Off' };
/** And who that is. */
const BEACON_TIP: Record<Beacon, string> = { followers: 'Anyone who follows you', mutuals: 'People you follow back', off: 'Notify no one' };

/** Each choice of how far apart the notifications you get are, as the settings list it. */
const GAP_SAID: Record<PingGap, string> = { 0: 'Off', 15: '15 min', 60: '1 hr', 180: '3 hr' };

/** Sending is an account choice. The heading's bell is just for this device. Turning it off leaves each person's bell alone. */
function YourBeacon({ you }: { you: Account }) {
  const [pushes, setPush, sends] = usePush(you.id);
  const [audience, sendTo] = useChoice(you.beacon, setBeacon);
  const [gap, apart] = useChoice(you.gap, setGap);
  const [how, setHow] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  if (!sends) return null;
  const receiving = pushes === 'on' || pushes === 'stuck';
  const home = pushes === 'home';
  const label = home ? 'How to receive notifications on this device' : 'Receive notifications on this device';
  const toggle = () => {
    if (!home) return void setPush(!receiving);
    setHow(!how);
    if (!how) requestAnimationFrame(() => section.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  };
  return (
    <div className="beacon" ref={section}>
      <div className="beacon-head">
        <h3>Notifications</h3>
        {receiving && (
          <Dropdown
            className={`timer${gap ? ' set' : ''}`}
            trigger={
              <>
                {gap > 0 && <span>{GAP_SAID[gap]}</span>}
                <TimerIcon />
              </>
            }
            label="Minimum time between notifications"
            value={`${gap}`}
            options={PING_GAPS.map((g) => `${g}` as const)}
            said={(g) => GAP_SAID[g]}
            choose={(g) => apart(Number(g) as PingGap)}
          />
        )}
        {pushes !== 'none' && (
          <button
            type="button"
            className="bell"
            aria-label={label}
            data-tip={home ? 'How to turn on notifications' : `Turn ${receiving ? 'off' : 'on'} notifications`}
            aria-pressed={home ? undefined : receiving}
            aria-expanded={home ? how : undefined}
            disabled={pushes === 'blocked'}
            onClick={toggle}
          >
            <BellIcon />
          </button>
        )}
      </div>
      {home && how && <small>To receive notifications, tap Share, then Add to Home Screen. Open Nertz from there.</small>}
      {pushes === 'blocked' && <small>Notifications blocked in browser settings</small>}
      {pushes === 'failed' && <small role="alert">Couldn't turn notifications on. Try again.</small>}
      {pushes === 'stuck' && <small role="alert">Couldn't turn notifications off yet. Try again.</small>}
      <span>Send to:</span>
      <div className="faces">
        <span role="radiogroup" aria-label="Send notifications to">
          {BEACONS.map((b) => (
            <button key={b} type="button" role="radio" aria-checked={audience === b} data-tip={BEACON_TIP[b]} disabled={you.private} className={audience === b ? 'on' : ''} onClick={(e) => (sendTo(b), e.currentTarget.blur())}>
              {BEACON_SAID[b]}
            </button>
          ))}
        </span>
        {you.private && <small>Your page is private</small>}
      </div>
    </div>
  );
}

/** A pair of glasses: those who are only watching. */
function Glasses() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="6.5" cy="13.5" r="3.6" />
      <circle cx="17.5" cy="13.5" r="3.6" />
      <path d="M10.1 13a2 2 0 0 1 3.8 0M2.9 13 4.6 7.2M21.1 13l-1.7-5.8" />
    </svg>
  );
}

/** The switch for those only watching: a pair of glasses, lit (yellow) while they are let in, faint while not. (`what`: the thing switched, for a screen reader, which is told on or off by `aria-pressed`.) */
function Specs({ on, disabled, what, onChange }: { on: boolean; disabled: boolean; what: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" className={`specs${on ? ' on' : ''}`} aria-pressed={on} aria-label={`${what} for spectators`} data-tip={`${on ? 'Enabled' : 'Disabled'} for spectators`} disabled={disabled} onClick={(e) => (onChange(!on), e.currentTarget.blur())}>
      <Glasses />
    </button>
  );
}

/** Each level as the row under Sound names it, and in full: Volume (everything), then each channel. */
const LEVEL_NAMES: Record<keyof Levels, [short: string, full: string]> = { master: ['Volume', 'Volume'], mine: ['Yours', 'Your cards'], others: ['Others', "Other players' cards"], voice: ['Voice', 'Voice chat'] };

/** Volume and the channels' levels in one row, and under it the one slider, for whichever is pressed (Volume at first). */
/** `voice`: there is voice chat to have a level for. */
function Volume({ prefs, voice }: { prefs: Prefs; voice: boolean }) {
  const [at, setAt] = useState<keyof Levels>('master');
  const slider = useRef<HTMLInputElement>(null);
  const { levels } = prefs;
  const quiet = (k: keyof Levels) => prefs.muted && k !== 'voice' && k !== 'master';
  return (
    <div className="volume">
      <div className={`mix${voice ? '' : ' few'}`}>
        {(['master', ...CHANNELS] as const)
          .filter((k) => voice || k !== 'voice')
          .map((k) => (
            <button key={k} type="button" className={`${at === k ? 'on' : ''}${quiet(k) ? ' quiet' : ''}`} aria-pressed={at === k} aria-controls="mix-level" data-tip={k === 'master' ? undefined : LEVEL_NAMES[k][1]} onClick={() => (setAt(k), slider.current?.focus())}>
              {LEVEL_NAMES[k][0]}
              <output>{percent(levels[k])}</output>
            </button>
          ))}
      </div>
      <input id="mix-level" ref={slider} type="range" min="0" max="1" step="0.05" aria-label={LEVEL_NAMES[at][1]} value={levels[at]} disabled={quiet(at)} onChange={(e) => setLevel(at, Number(e.target.value))} />
    </div>
  );
}

/** Which way the screen is held (`screen.orientation.lock`), if it is. Kept out here: the menu comes and goes while it is held. */
type Way = 'portrait' | 'landscape';
const held = store<Way | null>(null);

/** The browser lets go of the screen once the game leaves full screen, installed or not. */
function letGo(): void {
  if (document.fullscreenElement) return;
  document.removeEventListener('fullscreenchange', letGo);
  held.set(null);
}

/**
 * Holds the screen one way, or lets go if it is held that way already. Android holds it only while the game has the whole screen, so that is
 * taken first where it hasn't it yet (a tab, or an installed game shown with the browser's bars). Shown held as soon as it is asked for: with the
 * phone's own turning off, Chrome turns the screen but may never settle the promise, which left the button offering what had already happened.
 */
async function lockTo(way: Way): Promise<void> {
  document.removeEventListener('fullscreenchange', letGo);
  if (held.get() === way) {
    screen.orientation.unlock();
    return held.set(null);
  }
  if (!document.fullscreenElement && !window.matchMedia('(display-mode: fullscreen)').matches) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  document.addEventListener('fullscreenchange', letGo);
  const was = held.get();
  held.set(way);
  await screen.orientation.lock(way).catch((e: unknown) => {
    if (held.get() === way) held.set(was);
    throw e;
  });
}

/**
 * On a phone, how to be rid of the browser's bars. Where the browser can take the whole screen when asked (Android),
 * a drawn button does it (four corners, arrows out; in, to leave), unlabelled but for its tooltip. Elsewhere (an iPhone) it cannot be asked: there the game has to be put on the home screen and opened from
 * it, said in one line after the label.
 * Beside it, where the screen can be held one way (Android, which allows it only while the game has the whole screen), two drawn buttons (a phone, an arrow turning it) hold it
 * upright or on its side, taking the whole screen first if need be; the one lit is let go of when pressed again. For a phone whose own turning is
 * switched off, or that turns when it shouldn't.
 * Neither is shown with a mouse, nor full screen once the game already has the screen to itself.
 * Last in the row, wherever the browser offers it (install.ts), phone or not: Install.
 */
function WholeScreen() {
  const installable = useInstallable();
  const [full, setFull] = useState(() => !!document.fullscreenElement);
  const way = held.use();
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const alone = window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true;
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (!touch && !installable) return null;
  const able = document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === 'function';
  const lockable = touch && typeof screen.orientation?.lock === 'function' && (able || alone);
  const ask = touch && able && (full || !alone);
  if (!ask && !lockable && !installable)
    return alone ? null : (
      <div className="whole note">
        <b>Full screen</b>
        <small>add page to Home Screen</small>
      </div>
    );
  return (
    <div className="whole">
      {ask && (
        <button
          type="button"
          className="icon"
          aria-label={full ? 'Leave full screen' : 'Use the whole screen'}
          data-tip={full ? 'Leave full screen' : 'Use the whole screen'}
          onClick={() => (full ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' })).catch(() => {})}
        >
          <WholeScreenIcon full={full} />
        </button>
      )}
      {lockable &&
        (['portrait', 'landscape'] as const).map((w) => {
          const label = `${way === w ? 'Unlock' : 'Lock'} ${w}`;
          return (
            <button key={w} type="button" className={`icon${way === w ? ' on' : ''}`} aria-pressed={way === w} aria-label={label} data-tip={label} onClick={() => lockTo(w).catch(() => {})}>
              <Turn way={w} on={way === w} />
            </button>
          );
        })}
      {installable && <Install />}
    </div>
  );
}

/** Installs the game: the very icon it will have (the page's own, with the wrench anywhere but production), and the word. */
function Install() {
  const [icon] = useState(() => document.querySelector<HTMLLinkElement>('#touch-icon')?.href);
  return (
    <button type="button" className="install" onClick={() => void install()}>
      <img src={icon} alt="" />
      Install
    </button>
  );
}

/** The corner controls. Rendered once, by App, over whatever screen is up. */
export function Corner({ room }: { room?: RoomView | null }) {
  const prefs = usePrefs();
  /** The slip that is open: the menu, or feedback or how much the game is played (which it leads to). One at a time. */
  const open = useCorner();
  const admin = !!signedIn(useAccount())?.admin;
  useEffect(() => () => openCorner(null), []); // (a slip does not follow you from one screen's corner to the next)
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setTimeout(warmMenuIcons, 1500); // (once the screen is up, before the menu is first opened)
    return () => clearTimeout(id);
  }, []);

  // The sound key mutes from anywhere (except while typing a name), and says so on the button.
  const said = useHotkey(prefs.soundKey, () => {
    const muted = !getPrefs().muted;
    setPrefs({ muted });
    return muted ? 'Muted' : 'Unmuted';
  });
  /** What can be done to the table now (actions.ts). */
  const actions = actionsAt(room ?? null, useReach(), useConnected());
  useDismiss(root, !!open, () => openCorner(null));

  /** The buttons stand where the stylesheet puts them (settings.css); the table measures them there (fittings.ts) and keeps clear. */
  const { W, H, pad } = useWindow();
  const shape = shapeOf(W, H - pad.b);
  /** Feedback has a button of its own, bottom right; where there is no room for it (a phone), the menu leads to it. */
  const own = shape === 'wide';
  const menu = useRef<HTMLButtonElement>(null);
  const knob = useCallback((button: HTMLButtonElement | null) => {
    menu.current = button;
    fitting('knobs')(button);
  }, []);
  /** The score sheet can be opened: there are rounds on it, and one is on (between rounds it is up, or on its way). */
  const scores = !!room && room.phase === 'playing' && room.rounds.length > 0;
  useEffect(() => {
    if (open === 'scores' && !scores) openCorner(null); // (the round it was opened over is scored, and its end plays out)
  }, [open, scores]);
  /** The menu, or a slip it led to, is up: the menu's button is lit, and pressed puts it away. */
  const menuUp = !!open && !(own && open === 'feedback');
  const feedback = open === 'feedback' && <FeedbackSlip room={room} back={own ? undefined : () => openCorner('menu')} close={() => openCorner(null)} />;
  return (
    // (One root for both: a press on either is inside, and leaves the other's slip to it.)
    <div className="corners" ref={root}>
      <div className={`corner${shape === 'tall' ? ' top' : ''}`}>
        <button
          type="button"
          ref={knob}
          className={`knob${menuUp ? ' on' : ''}`}
          aria-expanded={menuUp}
          aria-controls="menu"
          aria-label="Menu"
          data-tip="Menu"
          onClick={(e) => {
            openCorner(menuUp ? null : 'menu');
            e.currentTarget.blur(); // keep Space for drawing
          }}
        >
          <MenuIcon />
          <SaidWord said={said} />
        </button>
        {open === 'menu' && (
          <Menu room={room} actions={actions} muted={prefs.muted} onMute={() => setPrefs({ muted: !prefs.muted })} onScores={scores ? () => openCorner('scores') : undefined} onFeedback={own ? undefined : () => openCorner('feedback')} onUsage={admin ? () => openCorner('usage') : undefined} onDone={() => openCorner(null)}>
            <YourSettings room={room} prefs={prefs} />
          </Menu>
        )}
        {!own && feedback}
        {open === 'usage' && admin && <UsageSlip back={() => openCorner('menu')} />}
      </div>
      {own && (
        <div className="corner right" ref={fitting('feedback')}>
          <button
            type="button"
            className={`icon${open === 'feedback' ? ' on' : ''}`}
            aria-expanded={open === 'feedback'}
            aria-label="Feedback"
            data-tip="Feedback"
            onClick={(e) => {
              openCorner(open === 'feedback' ? null : 'feedback');
              e.currentTarget.blur(); // keep Space for drawing
            }}
          >
            <Bug />
          </button>
          {feedback}
        </div>
      )}
      {open === 'scores' && scores && <Results room={room} returnTo={menu} onClose={() => openCorner(null)} />}
    </div>
  );
}

/** Your settings, at the top of the corner's menu under a gear; whoever hosts finds the table's at the bottom of them. */
function YourSettings({ room, prefs }: { room?: RoomView | null; prefs: Prefs }) {
  const social = useSocial();
  /** Whether anyone else can come to the table (client/net.ts `Reach`): if not, nothing here of chat, of voice, or of the line to the server. Without the server, and with someone signed in here last (client/record.ts), whether rounds played count once it is back. */
  const { others, server } = useReach();
  const remembered = useRemembered();
  const you = signedIn(useAccount());
  const hosting = !!room?.players.find((p) => p.id === room.me)?.isHost;
  /** The hotkey being chosen: the next key pressed is it (Escape leaves it as it was, Backspace takes it away). Closing the menu drops it. */
  const [keying, setKeying] = useState<Hotkey | null>(null);
  useEffect(() => {
    if (!keying) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation(); // (not a game key, nor a hotkey itself, while one is being chosen)
      const taken = takeKey(getPrefs(), keying, e.code);
      if (e.code === 'Backspace' || e.code === 'Delete') setPrefs({ [keying]: null });
      else if (taken) setPrefs(taken); // (a hotkey of yours that had this key is left with none)
      else if (e.code !== 'Escape') return; // a key the game uses: wait for another
      setKeying(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [keying]);
  /** Whether more of them is below than shows, in whatever scrolls them (their part of the slip; on a phone on its side,
   *  the whole slip): its foot fades out (menu.css). */
  const yours = useRef<HTMLElement>(null);
  const [more, setMore] = useState(false);
  const below = (): void => {
    const el = yours.current;
    const box = el && getComputedStyle(el).overflowY === 'visible' ? el.parentElement : el;
    if (box) setMore(box.scrollHeight - box.scrollTop - box.clientHeight > 1);
  };
  /** Whether the host's part is at the foot of them: come or gone, it is one part more or fewer to watch. */
  const host = !!room && hosting && others;
  useEffect(() => {
    const el = yours.current;
    const slip = el?.parentElement;
    if (!el || !slip) return;
    const seen = new ResizeObserver(below); // (the slip, them, and each part of them: Sound opened or closed, a row come or gone)
    for (const part of [slip, el, ...el.children]) seen.observe(part);
    slip.addEventListener('scroll', below);
    return () => {
      seen.disconnect();
      slip.removeEventListener('scroll', below);
    };
  }, [host]);

  return (
    <section className={`yours${more ? ' more' : ''}`} ref={yours} onScroll={below} aria-labelledby="your-settings">
      <h3 id="your-settings">
        <Gear />
        Settings
      </h3>
      {/* Sound, closed until its heading is pressed: what you hear (Output), the bots' call of Nertz, and your microphone as voice chat sends it (Input). Offline there is no voice to send, and so no Output to tell from it. */}
      <details className="sound">
        <summary>
          <h3>Sound</h3>
        </summary>
        <div className="sound-body">
          {others && <h4>Output</h4>}
          <Volume prefs={prefs} voice={others} />
          <label className="check">
            <input type="checkbox" checked={prefs.botVoice} disabled={prefs.muted} onChange={(e) => setPrefs({ botVoice: e.target.checked })} />
            <span>Bots say "Nertz"</span>
          </label>
          {others && (
            <>
              <h4 className="input">Input</h4>
              <MicLevels prefs={prefs} />
            </>
          )}
        </div>
      </details>
      {/* The switches, two to a line, in columns. */}
      <div className="checks">
        <label className="check">
          <input type="checkbox" checked={prefs.fourColour} onChange={(e) => setPrefs({ fourColour: e.target.checked })} />
          <span>Four-colour suits</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={prefs.tapToMove} onChange={(e) => setPrefs({ tapToMove: e.target.checked })} />
          <span>
            Tap to play <Info>Allows tapping a card then its destination, without dragging</Info>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={prefs.nertzLeft} onChange={(e) => setPrefs({ nertzLeft: e.target.checked })} />
          <span>Nertz on left</span>
        </label>
        {others && (
          <label className="check">
            <input type="checkbox" checked={prefs.ping} onChange={(e) => setPrefs({ ping: e.target.checked })} />
            <span>Show ping</span>
          </label>
        )}
        {others && (
          <label className="check">
            <input type="checkbox" checked={prefs.chatOver} onChange={(e) => setPrefs({ chatOver: e.target.checked })} />
            <span>Show chat over the table</span>
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={prefs.fastFinale} onChange={(e) => setPrefs({ fastFinale: e.target.checked })} />
          <span>Fast end of round</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={prefs.fps} onChange={(e) => setPrefs({ fps: e.target.checked })} />
          <span>Show FPS</span>
        </label>
        {!server && remembered && (
          <label className="check">
            <input type="checkbox" checked={prefs.saveStats} onChange={(e) => setPrefs({ saveStats: e.target.checked })} />
            <span>
              Save stats <Info>Games will count towards your record against bots when you go back online</Info>
            </span>
          </label>
        )}
      </div>
      {/* Your cards: whose faces the middle's have, and beside that your back, and the dot that chooses its colour without leaving the menu. Any time, a round or not: the faces change the cards for nobody but you; everyone sees your cards in a new back at once. */}
      <div className="deck">
        <OwnBacks table={!!room} />
        <div className="faces">
          <span id="faces-label">
            Middle card faces{' '}
            <Info>
              How the cards in the middle display:
              {FACES.map((f) => (
                <span key={f} className="line">
                  {FACES_SAID[f][0]}: {FACES_SAID[f][1]}
                </span>
              ))}
              <span className="line">Hands and card backs don't change.</span>
            </Info>
          </span>
          <span role="radiogroup" aria-labelledby="faces-label">
            {FACES.map((f) => (
              <button key={f} type="button" role="radio" aria-checked={facesOf(prefs.middleFaces) === f} className={facesOf(prefs.middleFaces) === f ? 'on' : ''} onClick={(e) => (setPrefs({ middleFaces: f }), e.currentTarget.blur())}>
                {FACES_SAID[f][0]}
              </button>
            ))}
          </span>
        </div>
      </div>
      {/* Keys: only where there is a keyboard. */}
      {!touchOnly() && (
        <div className="hotkeys">
          <h3>Hotkeys</h3>
          {HOTKEYS.filter((k) => others || k !== 'voiceKey').map((k) => {
            const code = prefs[k];
            return (
              <p key={k}>
                {HOTKEY_LABELS[k]}
                <button type="button" className={keying === k ? 'on' : ''} data-tip="Press, then press the key you want. Backspace: no key." onClick={(e) => (setKeying(keying === k ? null : k), e.currentTarget.blur())}>
                  {keying === k ? 'Press a key…' : code ? keyName(code) : 'none'}
                </button>
              </p>
            );
          })}
        </div>
      )}
      {server && you && <YourBeacon you={you} />}
      {/* Whoever hosts: whether this table has text chat and voice at all, whether it is listed, and between rounds its seats. */}
      {/* (Where nobody else can come, none of it.) */}
      {room && hosting && others && (
        <div className="end-vote">
          <h3>Host</h3>
          {/* Each row: the switch for the table, and at its end the same for those only watching (the glasses). */}
          <div className="allow">
            <label className="check">
              <input type="checkbox" checked={social.text} onChange={(e) => setSocial({ text: e.target.checked })} />
              <span>Allow text chat</span>
            </label>
            <Specs on={social.text && social.watchText} disabled={!social.text} what="Text chat" onChange={(watchText) => setSocial({ watchText })} />
          </div>
          <div className="allow">
            <label className="check">
              <input type="checkbox" checked={social.voice} onChange={(e) => setSocial({ voice: e.target.checked })} />
              <span>Allow voice chat</span>
            </label>
            <Specs on={social.voice && social.watchVoice} disabled={!social.voice} what="Voice chat" onChange={(watchVoice) => setSocial({ watchVoice })} />
          </div>
          {/* (Between rounds it is under the seats; mid-round, when they are hidden, here on its own.) */}
          {room.phase === 'playing' && <Private room={room} />}
          {room.phase !== 'playing' && (
            <>
              <SeatCount room={room} />
              <div className="rules">
                <Private room={room} />
              </div>
            </>
          )}
        </div>
      )}
      <WholeScreen />
    </section>
  );
}

/**
 * How many may sit at the table, in the host's menu: a number between a minus and a plus. Each tap is one seat more or
 * fewer; the server keeps it within its bounds. Not a house rule, so it sits above them.
 */
function SeatCount({ room }: { room: RoomView }) {
  const n = room.seats.of;
  // (Where nobody else can come, the seats are for bots alone, and are as many as you seat.)
  if (!useReach().others) return null;
  return (
    <div className="stepper">
      <span id="seats-label">Seats</span>
      <span role="group" aria-labelledby="seats-label">
        <button type="button" aria-label="Fewer seats" disabled={n <= fewestSeats(room.seats)} onClick={() => setSeats(-1)}>
          −
        </button>
        <output aria-live="polite">{n}</output>
        <button type="button" aria-label="More seats" disabled={n >= MAX_PLAYERS} onClick={() => setSeats(1)}>
          +
        </button>
      </span>
    </div>
  );
}

const PRIVATE = 'Left off the open tables list. Anyone with the code can still join.';

/** Whether the table is left off the open tables list, in the host's menu. Unlike the seats it can be switched mid-round too. */
function Private({ room }: { room: RoomView }) {
  // (A table nobody else can come to is on no list, and has no code.)
  if (!useReach().others) return null;
  return (
    <label className="check">
      <input type="checkbox" checked={room.unlisted} onChange={(e) => setUnlisted(e.target.checked)} />
      <span>
        Private table <Info>{PRIVATE}</Info>
      </span>
    </label>
  );
}

/**
 * The seats and whether the table is private, as art at the far side of your row on the lobby sheet: a chair and how
 * many, and the agent's hat and glasses, faded and struck through while the table is public. Whoever hosts has a quiet
 * up arrow over the number and a down arrow under it, always there, and taps the agent to switch it; for everyone
 * else they are there to read.
 */
export function TableRules({ room }: { room: RoomView }) {
  const mine = room.players.find((p) => p.isHost)?.id === room.me;
  /** Where nobody else can come there is nothing here: the seats are as many as you seat, and the table is on no list. */
  if (!useReach().others) return null;
  const n = room.seats.of;
  const seats = `${n} seats`;
  const kind = room.unlisted ? `Private table. ${PRIVATE}` : 'Public table: on the open tables list.';
  const chair = <img className="art" src="/icons/chair.png" alt="" aria-hidden="true" />;
  if (!mine)
    return (
      <div className="table-rules locked" data-tip="Only the room host can set these.">
        <span className="seat-count" role="img" aria-label={seats}>
          {chair}
          <output aria-live="polite">{n}</output>
        </span>
        <span className={`private${room.unlisted ? ' on' : ''}`} role="img" aria-label={kind}>
          <Incognito off={!room.unlisted} />
          <small aria-hidden="true">{room.unlisted ? 'Private' : 'Public'}</small>
        </span>
      </div>
    );
  return (
    <div className="table-rules">
      <span className="seat-count" role="group" aria-label="Seats" data-tip="Seats">
        {chair}
        <span className="seat-n">
          <button type="button" className="step up" aria-label="One more seat" disabled={n >= MAX_PLAYERS} onClick={() => setSeats(1)}>
            <Notch />
          </button>
          <output aria-live="polite" aria-label={seats}>
            {n}
          </output>
          <button type="button" className="step down" aria-label="One fewer seat" disabled={n <= fewestSeats(room.seats)} onClick={() => setSeats(-1)}>
            <Notch />
          </button>
        </span>
      </span>
      <button type="button" className={`private${room.unlisted ? ' on' : ''}`} aria-pressed={room.unlisted} aria-label="Private table" data-tip={kind} onClick={() => setUnlisted(!room.unlisted)}>
        <Incognito off={!room.unlisted} />
        <small aria-hidden="true">{room.unlisted ? 'Private' : 'Public'}</small>
      </button>
    </div>
  );
}

/** A small triangle pointing up (turned over by CSS for down). */
function Notch() {
  return (
    <svg viewBox="0 0 10 6" aria-hidden="true">
      <path d="M5 0 10 6H0Z" />
    </svg>
  );
}
