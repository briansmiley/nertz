// The table's sheet before the round: the lobby, and the same sheet over the felt between the deal and Start.
import { useRef, useState, type CSSProperties } from 'react';
import { whereabouts } from '../shared/engine';
import { freeSeats, hasSeat, MAX_PLAYERS, shownBack, type Look } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { linkTo } from './address';
import { backColour, backOf, BACKS, Face } from './cards/Face';
import { BackPicker, YourBackPicker } from './BackPicker';
import { lookOf, usePrefs } from './prefs';
import { FollowOrGuest } from './Profile';
import { useDismiss, useEscape } from './dismiss';
import { Name } from './Host';
import { botBack, pickSeat, sit, start, useReach } from './net';
import { TableRules } from './Settings';
import { Check, LinkIcon, Robot, Sit } from './icons';
import { Pad } from './Pad';
import { Act, AddBot, BotName, enoughToDeal, Named, Short, StandUp, Unseat, Watching } from './Seats';

/** A small card, used as decoration and as each player's colour swatch. */
function Mini({ seat, suit, rank, style, look }: { seat?: number; suit?: 'S' | 'H' | 'D' | 'C'; rank?: number; style?: CSSProperties; look?: Look }) {
  const { deck, night, fourColour } = usePrefs(); // a card shown for its own sake is one of yours
  return (
    <span className="mini" style={style}>
      {suit && rank ? (
        <span className="front">
          <Face suit={suit} rank={rank} mini={false} deck={deck} night={night} four={fourColour} />
        </span>
      ) : (
        <span {...backOf(backColour(seat ?? 0), look ? shownBack(look.backs) : 'plain', !!look?.bare, true)} />
      )}
    </span>
  );
}

/** In the lobby, before the first deal: a dot of your colour; pressed, the colours nobody has, to take one. */
function Colour({ room, seat }: { room: RoomView; seat: number }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(root, open, () => setOpen(false));
  /** Yours (ticked), and every colour nobody has. */
  const free = BACKS.map((c, i) => ({ c, i })).filter(({ i }) => i === seat || !room.players.some((p) => p.seat === i));
  return (
    <span className="colour" ref={root}>
      <button type="button" className="dot" style={{ background: backColour(seat) }} aria-expanded={open} aria-label="Change your colour" data-tip={free.length > 1 ? 'Change your colour' : 'Every other colour is taken'} disabled={free.length < 2} onClick={() => setOpen(!open)} />
      {open && (
        <span className="free" role="radiogroup" aria-label="Your colour, and those nobody has">
          {free.map(({ c, i }) => (
            <button key={c} type="button" role="radio" aria-checked={i === seat} aria-label={i === seat ? `Colour ${i + 1}: yours` : `Colour ${i + 1}`} className={i === seat ? 'mine' : ''} style={{ background: c }} onClick={() => (i === seat || pickSeat(i), setOpen(false))} />
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * The table's sheet: its head (the code, the link, and the tools), everyone at it and watching (`Sitters`), and a foot.
 * In the lobby the foot deals (`Lobby`); after the deal, until Start, whoever deals has it over the felt with Done
 * (`TableSheet`). One sheet, so what is done to the table before Start is done where it was done before the deal.
 */
export function Lobby({ room }: { room: RoomView }) {
  const me = room.players.find((p) => p.id === room.me);
  const host = room.players.find((p) => p.isHost);
  const ready = enoughToDeal(room);
  return (
    <main className="solo">
      <Pad className="lobby">
        <TableHead room={room} />
        <Sitters room={room} />
        <TableRules room={room} />
        {me?.isHost ? (
          <button className="go" disabled={!ready} onClick={start} aria-label={ready ? 'Deal the first round' : undefined}>
            {ready ? <><span className="full">Deal the first round</span><span className="brief">Deal</span></> : <Short />}
          </button>
        ) : (
          <p className="wait">Waiting for {host?.name ?? 'the host'} to deal.</p>
        )}
      </Pad>
    </main>
  );
}

/**
 * The lobby's sheet over the felt, for whoever deals, between the deal and their Start (opened from the names under
 * Start: Opening.tsx). The same head and seats; not the table's rules, which the round was dealt by (the server takes no
 * change to them in a round). Done, a press beside the sheet, or Escape puts it away.
 */
export function TableSheet({ room, onClose }: { room: RoomView; onClose: () => void }) {
  useEscape(onClose);
  return (
    <main className="solo over lobby" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <Pad className="lobby">
        <TableHead room={room} />
        <Sitters room={room} />
        <button className="go" autoFocus onClick={onClose}>
          Done
        </button>
      </Pad>
    </main>
  );
}

/** Copies `text` to the clipboard, and says so for a moment. Where the clipboard is blocked, nothing: what it would copy is there to read. */
function useCopy(text: string): [copied: boolean, copy: () => Promise<void>] {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard blocked
    }
  };
  return [copied, copy];
}

/** The head of the table's sheet: the tools (a bot, for whoever deals; leaving), and the table's code and its link to copy. */
function TableHead({ room }: { room: RoomView }) {
  const me = room.players.find((p) => p.id === room.me);
  const [codeCopied, copyCode] = useCopy(room.code);
  const [copied, copy] = useCopy(linkTo(room.code));
  const { others } = useReach();

  return (
    <>
        <div className="tools top">
          {me?.isHost && <AddBot room={room} />}
          <Act id="leave" room={room} />
        </div>
        {/* A table nobody else can come to has no code to give anyone: where it would be, that says so. */}
        {!others ? <h2>Table <span className="code">Offline</span></h2> : <h2>
          Table{' '}
          {/* The code itself is a button: pressed, it is copied (just the code, for saying or typing; the chain after it copies the link). */}
          <button type="button" className="code copy" aria-label={`Table code ${room.code}: copy it`} data-tip="Copy the code" onClick={copyCode}>
            {room.code}
            {codeCopied && <small>Copied</small>}
          </button>
          <button type="button" className="invite" onClick={copy} aria-label="Copy the link to this table" data-tip={copied ? 'Copied' : 'Copy the link'}>
            {copied ? <Check /> : <LinkIcon />}
          </button>
        </h2>}
    </>
  );
}

/** Everyone at the table and watching: you under the head, the others' places, then who watches; and the backs being chosen. */
function Sitters({ room }: { room: RoomView }) {
  const me = room.players.find((p) => p.id === room.me);
  const prefs = usePrefs();
  /** Whose backs are being chosen, if the sheet of backs is open: yours (seated or watching), or a bot's (by its seat). */
  const [picking, setPicking] = useState<'you' | number | null>(null);
  const picked = room.players.filter(hasSeat).find((p) => p.seat === picking && me?.isHost && p.bot);
  /** The back a bot whose backs are being chosen has now: plain, for a lot not drawn yet. */
  const botHas = (picked && shownBack(picked.look.backs)) ?? 'plain';
  const seated = room.players.filter(hasSeat);
  /** Everyone else at the table, in the order they sat down (their seat is their colour, not their place in the list). */
  const rest = seated.filter((p) => p.id !== room.me).sort((a, b) => (a.sat ?? 0) - (b.sat ?? 0));
  /** One player's place on the sheet: their back, their name, a note, and what you may do to them. */
  const place = (p: (typeof seated)[number]) => (
    <li key={p.id} className={`${p.connected ? '' : 'away'}${p.id === room.me ? ' you' : ''}`}>
      {/* The card beside a name is that player's back. A bot's, if you deal, opens the backs to choose another. */}
      {me?.isHost && p.bot ? (
        <button type="button" className="swatch" aria-label={`Change ${p.name}'s card backs`} data-tip={`Change ${p.name}'s card backs`} onClick={() => setPicking(p.seat)}>
          <Mini seat={p.seat} look={p.look} />
        </button>
      ) : (
        <Mini seat={p.seat} look={p.look} />
      )}
      {/* The name, with the dealer's button. On a phone the note and what you may do go on a small line under it. */}
      <span className="person" data-tip={p.name}>
        {p.picture && <img className="face" src={p.picture} alt="" />}
        <Name host={p.isHost} className="name">
          {me?.isHost && p.bot ? <BotName name={p.name} seat={p.seat} /> : <Named who={p}>{p.name}</Named>}
        </Name>
      </span>
      <span className="note">
        {[p.id === room.me && 'you', whereabouts(p)].filter(Boolean).join(', ')}
        {/* A bot: the robot, and how quick it is; or, played by a language model, which (its name, short of the provider's). */}
        {p.bot && (
          <span className="botnote" data-tip={p.model ? `LLM bot: ${p.model}` : `${p.bot} bot`} aria-label={p.model ? `LLM bot: ${p.model}` : `${p.bot} bot`}>
            <Robot />
            {p.model ? <span className="model">{p.model.slice(p.model.indexOf(':') + 1)}</span> : p.bot === 'medium' ? 'med' : p.bot}
          </span>
        )}
      </span>
      <span className="deeds">
        <FollowOrGuest who={p} />
        {!p.bot && (p.id === room.me || me?.isHost) && <StandUp room={room} who={p} />}
        {me?.isHost && p.id !== room.me && <Unseat who={p} />}
      </span>
    </li>
  );

  return (
    <>
        {/* Under the title: you. Your colour, your backs (the card, which changes them) and your name; or, watching, the same in grey,
            with a tag that says so. You keep this place whether you sit or watch. */}
        {me && (
          <div className={`top${me.connected ? '' : ' away'}${hasSeat(me) ? '' : ' watcher'}`}>
            {/* Your colour is your seat. Until the first deal it can be changed for any that nobody has: a dot of it, and behind
                the dot the ones still free. Watching, you have none: the dot is grey and still. Not once dealt: your seat is your hand. */}
            {room.phase === 'lobby' && room.round === 0 &&
              (hasSeat(me) ? (
                <Colour room={room} seat={me.seat} />
              ) : (
                <span className="colour">
                  <button type="button" className="dot" disabled aria-label="No colour while watching" />
                </span>
              ))}
            {/* One button: the card, and tucked under its bottom edge a small yellow tag saying what pressing it does. Watching, in grey. */}
            <button type="button" className="change" aria-label="Change your card back" data-tip={prefs.random ? 'Your card backs: drawn by lot when the round is dealt. Change them' : 'Change your card backs'} onClick={() => setPicking('you')}>
              <Mini seat={hasSeat(me) ? me.seat : 0} look={lookOf(prefs)} />
              <span>Change</span>
            </button>
            <span className="who">
              <span className="person" data-tip={me.name}>
                <Name host={me.isHost} className="name">
                  {me.name}
                </Name>
                {!hasSeat(me) && <span className="badge">{me.queued ? 'Waiting' : 'Spectating'}</span>}
              </span>
              <span className="note">
                you
                {hasSeat(me) && <StandUp room={room} who={me} />}
                {/* Spectating (you stood up, or came in to a full table): a seat is yours for the asking, the chair tucked in where
                    standing up's was; at a full table, words, since a chair cannot say you will wait for one. */}
                {!hasSeat(me) && !me.queued && freeSeats(room.seats) > 0 && (
                  <button type="button" className="standup seat-art" aria-label="Take a seat" data-tip="Take a seat" onClick={() => sit(true)}>
                    <Sit />
                  </button>
                )}
                {!hasSeat(me) && !me.queued && freeSeats(room.seats) === 0 && (
                  <button type="button" className="sit" onClick={() => sit(true)}>
                    Join the queue
                  </button>
                )}
                {me.queued && (
                  <button type="button" className="sit" onClick={() => sit(false)}>
                    Just watch
                  </button>
                )}
              </span>
            </span>
          </div>
        )}
        {/* Every other place a table can ever have, so the sheet is one size however many sit down (or seats there are):
            who sits, then the table's empty seats, then bare lines. Three by three. */}
        <ul className="seats">
          {rest.map(place)}
          {Array.from({ length: Math.max(0, MAX_PLAYERS - 1 - rest.length) }, (_, i) => (
            <li key={`place-${i}`} className={i < room.seats.of - seated.length ? 'open' : 'bare'} aria-hidden="true">
              <span className="mini" />
            </li>
          ))}
        </ul>
        <Watching room={room} butYou />
        {picking === 'you' && me && <YourBackPicker colour={backColour(hasSeat(me) ? me.seat : 0)} onClose={() => setPicking(null)} />}
        {picked && (
          <BackPicker
            title="Card backs"
            whose={picked.name}
            colour={backColour(picked.seat)}
            bare={false}
            back={botHas}
            random={picked.look.backs.k === 'lot' ? picked.look.backs.lot : null}
            onPick={(back) => botBack(picked.seat, { k: 'own', back })}
            onRandom={(lot) => botBack(picked.seat, lot ? { k: 'lot', lot, drawn: null } : { k: 'own', back: botHas })}
            onClose={() => setPicking(null)}
          />
        )}
    </>
  );
}
