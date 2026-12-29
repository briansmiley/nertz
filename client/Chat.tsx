// Chat and voice, in the top-left corner of every screen of a table. Nothing here is a panel over the table: what is
// said is written on the cloth under the buttons, and "Chat" only adds a line to type in above it. The headset opens a
// small slip for voice: who is there, and Join; once in, mute yourself and Leave.
import { Fragment, useEffect, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent, useLayoutEffect } from 'react';
import { CHAT_MAX_LENGTH, type Named } from '../shared/chat';
import { signed } from '../shared/numbers';
import type { PlayerView, RoomView } from '../shared/types';
import { hasSeat } from '../shared/protocol';
import { nameColour } from './cards/Face';
import { useColourOf } from './colours';
import { useDismiss } from './dismiss';
import { SaidWord, useHotkey } from './hotkey';
import { hotkeyName, setPrefs, usePrefs } from './prefs';
import { Eye, RobotBroken, Speaker } from './icons';
import { AskKick } from './Host';
import { FollowBack } from './Profile';
import { AwayMark, seatless, SitControl, SEAT_STATUS } from './Seats';
import { MicLevels } from './MicLevels';
import { fitting, LINE, type LinesAt } from './fittings';
import { useCovered } from './Menu';
import { shapeOf } from './layout';
import { useNet } from './net';
import { mayVoice, PASSING_MS, readLine, readPassing, say, setOpen, tooFast, useSocial, type Heard, type Open, type SocialState } from './social';
import { useWindow } from './viewport';
import { joinVoice, leaveVoice, toggleMuted, useVoice } from './voice';

/** How long "Slow down" stays in the line you type in, when a line is too fast to send (the stylesheet's `slow` runs as long). */
const SLOW_MS = 2000;

/** The colour a name is written in: that of the seat its player has now. Someone watching (or gone) has no seat and no colour: the colour of the words. */
type Colour = (who: number) => string | undefined;

/** One line: a name in its colour and what was said; or who came or went, or follows you now; or how a round went. */
function Line({ line, colour }: { line: Heard; colour: Colour }) {
  const named = (n: Named) => <b style={{ color: colour(n.who) }}>{n.name}</b>;
  /** "A", "A and B", "A, B and C". */
  const all = (them: readonly Named[]) =>
    them.map((n, i) => (
      <Fragment key={n.who}>
        {i === 0 ? '' : i === them.length - 1 ? ' and ' : ', '}
        {named(n)}
      </Fragment>
    ));
  if (line.k === 'said') {
    return (
      <>
        {named(line.by)} {line.text}
      </>
    );
  }
  if (line.k === 'coming') {
    return (
      <em className="notice">
        {all(line.by)} {line.on ? 'joined' : 'left'} {line.to === 'voice' ? 'voice' : 'the table'}
      </em>
    );
  }
  if (line.k === 'followed') {
    return (
      <>
        <em className="notice">
          <b style={{ color: line.who === undefined ? undefined : colour(line.who) }}>{line.name}</b> follows you
        </em>
        {line.handle && <FollowBack handle={line.handle} following={line.following} />}
      </>
    );
  }
  // Everyone who got Nertz is named first; then whoever scored most in the round wins it (as the table says at its
  // end), by name unless they are the very same people.
  const { end, best } = line;
  const out = typeof end === 'string' ? [] : end;
  const same = out.length === best.length && out.every((o) => best.some((b) => b.who === o.who));
  const wins = <>{best.length > 1 ? 'win' : 'wins'} ({signed(best[0]?.points ?? 0)})</>;
  return (
    <em className="notice">
      Round {line.round} over
      {out.length > 0 ? (
        <>
          : {all(out)} got Nertz{best.length > 0 && (same ? <> and {wins}</> : <>, {all(best)} {wins}</>)}
        </>
      ) : (
        <>
          {best.length > 0 && <>: {all(best)} {wins}</>}
          {end === 'jam' ? ', the table jammed' : ', ended by agreement'}
        </>
      )}
    </em>
  );
}

/** The room the chat has (`LinesAt`), for the stylesheet; its own measure where no table is shown. */
const within = (at: LinesAt['still'] | undefined): CSSProperties | undefined => at && ({ '--w': `${at.w}px`, '--h': `${at.h}px`, '--rows': at.h < LINE.two ? 1 : 2 } as CSSProperties);

/**
 * What has just been said, under the buttons while you are not typing: plain words over the table, gone again after a
 * while. The newest that fit the room they have, each cut short after two rows (or one, where there is no room for more). Only the words take the pointer: a tap
 * on one reads them all and sends them away, and on one cut short opens the chat, where it is whole (a button on one does only what it says). `covered`: a slip
 * or a sheet is over the table, and the lines are hidden under it, not taken away, so each fades on its own clock.
 */
function Passing({ lines, colour, space, covered }: { lines: SocialState['passing']; colour: Colour; space: LinesAt | null; covered: boolean }) {
  const [, tick] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  /** How many of the first lines do not fit: still in the list, out of sight, for their height. */
  const [out, setOut] = useState(0);
  const now = Date.now();
  const shown = lines.filter((p) => now - p.at < PASSING_MS);
  const next = shown[0] ? shown[0].at + PASSING_MS - now : null;
  const { w, h } = space?.passing ?? {};
  useLayoutEffect(() => {
    if (!list.current) return;
    const max = parseFloat(getComputedStyle(list.current).maxHeight);
    const heights = [...list.current.children].map((li) => (li as HTMLElement).offsetHeight + 3);
    let [used, fits] = [0, 0];
    while (fits < heights.length && (used += heights[heights.length - 1 - fits]!) <= max + 3) fits++;
    setOut(heights.length - fits);
  }, [lines, shown.length, w, h]);
  useEffect(() => {
    if (next === null) return;
    const t = setTimeout(() => tick((n) => n + 1), next + 20);
    return () => clearTimeout(t);
  }, [next, lines]);
  if (!shown.length) return null;
  const tap = (e: MouseEvent<HTMLElement>, id: number) => {
    if ((e.target as HTMLElement).closest('button')) return readLine(id);
    if ([e.currentTarget, ...e.currentTarget.children].some((el) => el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0)) setOpen('chat');
    else readPassing();
  };
  return (
    <ol className={covered ? 'passing covered' : 'passing'} aria-live="polite" ref={list}>
      {shown.map(({ line }, i) => (
        <li key={line.id} className={i < out ? 'out' : undefined} onClick={(e) => tap(e, line.id)}>
          <Line line={line} colour={colour} />
        </li>
      ))}
    </ol>
  );
}

/** Every line this window has, whole, under the line you type in: the newest in sight, and the rest a scroll away (by key too, so it takes the focus). */
function Still({ lines, unread, colour, space }: { lines: readonly Heard[]; unread: readonly number[]; colour: Colour; space: LinesAt | null }) {
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lines, space]);
  return (
    <ol className="passing still" tabIndex={0} aria-label="Messages" aria-live="polite" ref={list}>
      {lines.map((l) => (
        <li key={l.id} className={unread.includes(l.id) ? 'new' : undefined}>
          <Line line={l} colour={colour} />
        </li>
      ))}
    </ol>
  );
}

/** `lost`: the line is down and its card put away (App.tsx): the broken robot is in the bar, says what the card did (`words`), and brings it back (`show`). */
export function Chat({ room, lost }: { room: RoomView; lost?: { words: string; show: () => void } }) {
  const colourOf = useColourOf();
  const social = useSocial();
  const prefs = usePrefs();
  const voice = useVoice();
  const online = useNet().status === 'online';
  const [draft, setDraft] = useState('');
  /** Which line refused as too fast is being answered "Slow down" (each anew), or none. */
  const [slow, setSlow] = useState<number | null>(null);
  useEffect(() => {
    if (slow === null) return;
    const t = setTimeout(() => setSlow(null), SLOW_MS);
    return () => clearTimeout(t);
  }, [slow]);
  /** The watcher whoever hosts is asked about sending away. */
  const [sending, setSending] = useState<PlayerView | null>(null);
  const { open } = social;
  const toggle = (what: Open) => setOpen(open === what ? null : what);
  const hosting = !!room.players.find((p) => p.id === room.me)?.isHost;
  const root = useRef<HTMLElement>(null);
  const name = (who: number) => room.players.find((p) => p.id === who)?.name ?? 'Someone';
  /** Their colour, if they have a seat: it is the person's, not the seat's (client/colours.ts). */
  const seated = (who: number) => {
    const p = room.players.find((q) => q.id === who);
    return p && hasSeat(p) ? colourOf(p) : undefined;
  };
  const colour: Colour = (who) => {
    const c = seated(who);
    return c && nameColour(c);
  };
  // With a card in hand everything here lets the pointer through, so it can never take a drop or a click meant for the table.
  const holding = room.phase === 'playing' && !!room.game?.players.find((p) => p.seat === room.seat)?.holding;
  const { inVoice } = voice;
  /** Everyone in voice, those whose connection dropped a moment ago among them: their place is held for them. */
  const voices = [...social.inVoice, ...social.voiceHeld.map((m) => ({ ...m, away: true }))];
  /** Those without a seat (waiting for one, or just watching), and whether you are one: the host may keep them out of the chat, or of voice. */
  const watchers = room.players.filter((p) => p.seat === null);
  const watching = room.seat === null;
  const mayText = social.text && (!watching || social.watchText);
  const voiceOpen = mayVoice(room, social);
  /** Whoever may not type can still read: the chat opens for them once there is something in it. */
  const mayRead = mayText || (social.text && social.lines.length > 0);
  const reading = open === 'chat' && mayRead;
  /** The buttons stand where the stylesheet puts them, each as wide as what is on it; the table measures the row (fittings.ts) and keeps clear of it. */
  const { W, H, pad } = useWindow();
  const shape = shapeOf(W, H - pad.b);
  /** On a phone on its side the eye stands top right on its own: there the chat's row would reach over the felt. */
  const eyeAlone = shape === 'low';
  const covered = useCovered();
  /** The room the lines have as they are shown now. */
  const under = reading ? social.space?.still : social.space?.passing;
  const voiceSlip = open === 'voice' && voiceOpen;
  // A press anywhere else puts a slip away.
  const slip = voiceSlip || open === 'watchers';
  useDismiss(root, slip, () => setOpen(null));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!social.text || !draft.trim()) return;
    if (say(draft)) setDraft('');
    else if (tooFast()) setSlow((n) => (n ?? 0) + 1); // (kept in the field, to send again in a moment)
  };

  const headset = <img className="art" src="/icons/headset.png" alt="" aria-hidden="true" />;
  /** A microphone; struck through in red for one that is muted. */
  const mic = (off: boolean) => <img className="art" src={off ? '/icons/mic-off.png' : '/icons/mic.png'} alt="" aria-hidden="true" />;
  /** The key that mutes you, to name on the button: none on a phone. */
  const key = hotkeyName(prefs.voiceKey);
  /** The key that turns the game's sound off and on. */
  const soundKey = hotkeyName(prefs.soundKey);

  // The key that mutes your microphone, from anywhere but a text field, while you are in voice; it says so on the button.
  const said = useHotkey(
    prefs.voiceKey,
    inVoice ? () => (toggleMuted() ? 'Muted' : 'Unmuted') : null,
  );

  /** Mute yourself: in the bar, a microphone (yellow, with a line through it, while muted). */
  const mute = inVoice && (
    <button type="button" className={`mic mute${voice.muted ? ' on' : ''}`} aria-pressed={voice.muted} aria-label={voice.muted ? 'Unmute yourself' : 'Mute yourself'} data-tip={`${voice.muted ? 'You are muted: unmute yourself' : 'Mute yourself'}${key ? ` (${key})` : ''}`} onClick={() => toggleMuted()}>
      {mic(voice.muted)}
      <SaidWord said={said} />
    </button>
  );

  /** Who is watching (no seat): an eye and how many; their names on hover, and in the lobby and on the score sheet. */
  const eye = watchers.length > 0 && (
    <button type="button" className={`mic eye${open === 'watchers' ? ' open' : ''}`} aria-expanded={open === 'watchers'} aria-label={`${SEAT_STATUS.watching}: ${watchers.length}. Who`} data-tip={`${SEAT_STATUS.watching}: ${watchers.map((p) => p.name).join(', ')}`} onClick={() => toggle('watchers')}>
      <Eye />
      {watchers.length}
    </button>
  );
  /** Who is watching: a slip like the voice one, under the eye. Whoever hosts can send one of them away. */
  const places = open === 'watchers' && watchers.map((who) => ({ who, place: seatless(room, who) }));
  const whoWatches = places && (
    <section className="voice-slip watchers" aria-label={SEAT_STATUS.watching}>
      <header>
        <h3>{SEAT_STATUS.watching}</h3>
        {hosting && <SitControl watchers={places} me={room.me} />}
      </header>
      <ul>
        {places.map(({ who: p, place }) => {
          const mine = p.id === room.me;
          return (
            <li key={p.id} className={mine ? 'you' : ''}>
              <span data-tip={p.name}>{p.name}</span>
              {place.status === 'away' ? <AwayMark /> : place.status !== 'watching' && <small>{SEAT_STATUS[place.status]}</small>}
              {(mine || hosting) && <SitControl place={place} other={mine ? undefined : p} />}
              {hosting && !mine && (
                <button type="button" className="mic-at" aria-label={`Kick ${p.name}`} data-tip={`Kick ${p.name}`} onClick={() => setSending(p)}>
                  ×
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {sending && <AskKick who={sending} done={() => setSending(null)} />}
    </section>
  );

  return (
    <aside
      ref={root}
      className={`chat${holding ? ' aside' : ''}${shape === 'tall' ? ' top' : ''}`}
      aria-label="Chat"
      // Keys typed here are not game hotkeys (Space draws off the stock), and a button clicked here with the pointer must not keep the focus for the same reason (one pressed by key keeps it: that is the keyboard's place).
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') setOpen(null);
      }}
      onClick={(e) => e.detail > 0 && (e.target as HTMLElement).closest<HTMLElement>('button')?.blur()}
    >
      <div className="chat-bar" ref={fitting('chat')}>
        {mayRead && (
          <button type="button" className={`chat-toggle${reading ? ' on' : ''}`} aria-expanded={reading} aria-label="Chat" data-tip="Chat" onClick={() => toggle('chat')}>
            <img className="art" src="/icons/chat.png" alt="" aria-hidden="true" />
            {!reading && social.unread.length > 0 && <i className="dot" aria-label={`${social.unread.length} unread`} />}
          </button>
        )}
        {/* The headset opens the voice slip. Out of voice it beckons while anyone is in it: yellow, with how many. */}
        {voiceOpen && (
          <button
            type="button"
            className={`mic${inVoice ? '' : ' join'}${!inVoice && voices.length ? ' calling' : ''}${inVoice && voice.speaking.includes(room.me) && !voice.muted ? ' speaking' : ''}${voiceSlip ? ' open' : ''}`}
            aria-expanded={voiceSlip}
            aria-label={inVoice ? `In voice: ${voices.length}. Who is there, mute yourself, leave` : `Open voice${voices.length ? `: ${voices.length} in it` : ''}`}
            data-tip={voices.length ? `${inVoice ? 'In voice' : 'Open voice'}: ${voices.map((m) => name(m.id)).join(', ')}` : 'Open voice'}
            onClick={() => toggle('voice')}
          >
            {headset}
            {voices.length > 0 && voices.length}
          </button>
        )}
        {mute}
        {/* The game's sound is off (from the corner's menu, or the key): a small badge that turns it back on. */}
        {prefs.muted && (
          <button type="button" className="sound-off" aria-label="Sound is off. Unmute" data-tip={soundKey ? `Sound is off: unmute (${soundKey})` : 'Sound is off: unmute'} onClick={() => setPrefs({ muted: false })}>
            <Speaker off />
          </button>
        )}
        {lost && (
          <button type="button" className="lost" aria-label={`${lost.words} Show`} data-tip={lost.words} onClick={lost.show}>
            <RobotBroken />
          </button>
        )}
        {!eyeAlone && eye}
      </div>
      {!eyeAlone && whoWatches}

      {/* On a phone on its side the eye is top right, on its own, and its slip opens under it. */}
      {eyeAlone && eye && (
        <div className="eye-at">
          <div className="chat-bar" ref={fitting('eye')}>
            {eye}
          </div>
          {whoWatches}
        </div>
      )}

      {/* Join where Leave will be; leaving keeps the slip open, Join back in its place. */}
      {voiceSlip && (
        <section className="voice-slip" aria-label="Voice">
          <header>
            <h3>Voice</h3>
            {inVoice ? (
              <button type="button" className="go leave" onClick={() => leaveVoice()}>
                Leave
              </button>
            ) : (
              <button type="button" className="go join" disabled={!online} onClick={() => void joinVoice()}>
                Join
              </button>
            )}
          </header>
          {!inVoice && voice.error && <small className="mic-error">{voice.error}</small>}
          {voices.length > 0 && (
            <ul>
              {voices.map((m) => {
                const me = m.id === room.me;
                const off = me ? voice.muted : m.muted;
                return (
                  <li key={m.id} className={`${voice.speaking.includes(m.id) && !off ? 'speaking' : ''}${me ? ' you' : ''}`}>
                    <i style={{ background: seated(m.id) }} />
                    {name(m.id)}
                    {/* Beside your own name the microphone is a button: it mutes you. Beside another's it only says that they are muted. */}
                    {me ? (
                      <button type="button" className={`mic-at${off ? ' on' : ''}`} aria-pressed={off} aria-label={off ? 'Unmute yourself' : 'Mute yourself'} data-tip={`${off ? 'Unmute yourself' : 'Mute yourself'}${key ? ` (${key})` : ''}`} onClick={() => toggleMuted()}>
                        {mic(off)}
                      </button>
                    ) : (
                      off && (
                        <span className="mic-at" role="img" aria-label="muted" data-tip="Muted">
                          {mic(true)}
                        </span>
                      )
                    )}
                    {'away' in m && <AwayMark />}
                    {!me && voice.links[m.id] === 'failed' && <small className="bad" data-tip="Your two networks cannot reach each other directly">can't connect</small>}
                    {!me && voice.links[m.id] === 'connecting' && <small>connecting…</small>}
                  </li>
                );
              })}
            </ul>
          )}
          <MicLevels prefs={prefs} />
        </section>
      )}

      {/* Under the buttons, on the cloth: the line to type in (once Chat is pressed), and what is being said. */}
      {social.text && !slip && (
        <div className={`chat-under${under && under.w < LINE.beside && under.h >= LINE.two ? ' narrow' : ''}`} style={within(under)}>
          {reading && mayText && (
            <form onSubmit={submit} className={social.space?.field ? 'in-row' : undefined} style={social.space?.field ?? undefined}>
              <input autoFocus value={draft} maxLength={CHAT_MAX_LENGTH} onChange={(e) => setDraft(e.target.value)} placeholder="Say something" aria-label="Message" autoComplete="off" enterKeyHint="send" />
              {slow !== null && (
                <em key={slow} className="slow" role="status">
                  Slow down
                </em>
              )}
            </form>
          )}
          {reading
            ? social.lines.length > 0 && <Still lines={social.lines} unread={social.unread} colour={colour} space={social.space} />
            : prefs.chatOver && <Passing lines={social.passing} colour={colour} space={social.space} covered={covered} />}
        </div>
      )}
    </aside>
  );
}
