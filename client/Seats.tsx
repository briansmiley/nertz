// What the lobby's sheet and the score sheet both offer of the table's places: names, bots, standing up, those
// watching, and the foot's tools.
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { BOT_LEVELS, cleanName, freeSeats, hasSeat, LLM_LEVEL, MAX_NAME_LENGTH, MIN_PLAYERS } from '../shared/protocol';
import type { PlayerView, RoomView } from '../shared/types';
import { openAction, press, type ActionId } from './actions';
import { useDismiss } from './dismiss';
import { Dropdown, Pop } from './Dropdown';
import { AskKick, AskStandUp } from './Host';
import { Chair, Door, RobotPlus, Sit } from './icons';
import { ICONS } from './Menu';
import { addBot, nameBot, passHost, removeBot, sit, useReach } from './net';
import { FollowOrGuest } from './Profile';

/**
 * A name at the table, as a link to their page where you are told it (someone else's, they and you signed in: `PlayerView.handle`).
 * It opens in a tab of its own, so this one stays at the table.
 */
export function Named({ who, children }: { who: PlayerView | undefined; children: ReactNode }) {
  if (!who?.handle) return children;
  return (
    <a className="page" href={`/u/${who.handle}`} target="_blank" rel="noopener">
      {children}
    </a>
  );
}

/** On the button that deals, while there is nobody to deal to but you: whom it is waiting for; or, where nobody else can come, what to do about it. */
export function Short() {
  return useReach().others ? 'Waiting for a second player' : 'Add a bot to deal';
}

/** The server deals only to players who are connected, and needs two of them. */
export const enoughToDeal = (room: RoomView): boolean => room.players.filter((p) => p.connected && hasSeat(p)).length >= MIN_PLAYERS;

/** For whoever deals, between rounds and before their Start: a robot's head and a plus, bare, a button that opens a slip for seating a bot. */
export function AddBot({ room }: { room: RoomView }) {
  // What plays it: a built-in bot of a level, or a language model the server offers (its code, which has a colon; a level has none).
  const [kind, setKind] = useState<string>('medium');
  const kinds = [...BOT_LEVELS, ...(room.models ?? [])];
  const level = BOT_LEVELS.find((l) => l === kind);
  const said = (k: string): string => (k.includes(':') ? `LLM: ${k}` : k);
  // A full table has no slip to open: the robot is there, faded, and says why.
  if (freeSeats(room.seats) === 0) {
    return (
      <span className="pop-at">
        <button type="button" className="icon bare" aria-disabled="true" aria-label="Add a bot: the table is full" data-tip="The table is full">
          <RobotPlus />
        </button>
      </span>
    );
  }
  return (
    <Pop icon={<RobotPlus />} label="Add a bot" bare>
      <h3>Add a bot</h3>
      <div className="bots">
        <Dropdown value={kinds.includes(kind) ? kind : 'medium'} options={kinds} choose={setKind} label={room.models ? 'Bot' : 'Bot speed'} said={said} show={(k) => <span className="kind">{said(k)}</span>} />
        <button type="button" className="plain" onClick={() => (level || !room.models?.includes(kind) ? addBot(level ?? 'medium') : addBot(LLM_LEVEL, kind))}>
          Add
        </button>
      </div>
    </Pop>
  );
}

/** A small × beside a name, for whoever deals: a bot is sent away; a person, once whoever deals is sure, is put out of the table, as if they had left. */
export function Unseat({ who }: { who: PlayerView }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="unseat" aria-label={who.bot ? `Remove ${who.name}` : `Kick ${who.name}`} data-tip={who.bot ? `Remove ${who.name}` : `Kick ${who.name}`} onClick={() => (who.bot ? who.seat !== null && removeBot(who.seat) : setAsking(true))}>
        ×
      </button>
      {asking && <AskKick who={who} done={() => setAsking(false)} />}
    </>
  );
}

/** A bot's name, for whoever deals: written over where it stands, and taken when the field is left or Enter is pressed. */
export function BotName({ name, seat }: { name: string; seat: number }) {
  const justIn = useRef(false);
  return (
    <input
      key={name}
      className="botname"
      aria-label={`Rename ${name}`}
      data-tip="Rename this bot"
      defaultValue={name}
      maxLength={MAX_NAME_LENGTH}
      size={Math.max(4, name.length)}
      spellCheck={false}
      // Pressed, the whole name is chosen, so typing writes a new one. (The click's own mouseup would put a caret in it: the
      // first one after coming in is let go.)
      onFocus={(e) => ((justIn.current = true), e.currentTarget.select())}
      onMouseUp={(e) => justIn.current && ((justIn.current = false), e.preventDefault())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') (e.currentTarget.value = name), e.currentTarget.blur();
      }}
      onBlur={(e) => {
        const next = cleanName(e.currentTarget.value);
        if (next && next !== name) nameBot(seat, next);
        else e.currentTarget.value = name;
      }}
    />
  );
}

/**
 * Up from the table to watch: your own row, or (whoever deals) someone else's, once they are sure. An eye; the × beside
 * it sends away altogether. Whoever hosts the table is asked first whether to hand it on, and to whom: some go on dealing
 * from the side.
 */
export function StandUp({ room, who }: { room: RoomView; who: PlayerView }) {
  const may = useReach().others;
  const mine = who.id === room.me;
  const says = mine ? 'Stand up (spectate)' : `Stand ${who.name} up (spectate)`;
  const heirs = mine && who.isHost ? room.players.filter((p) => hasSeat(p) && !p.bot && p.id !== who.id) : [];
  const [step, setStep] = useState<'ask' | 'pick' | null>(null);
  const [asking, setAsking] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(root, !!step, () => setStep(null));
  const up = () => (sit(false, mine ? undefined : who.id), setStep(null), setAsking(false));
  if (!may) return null;
  return (
    <span className="pop-at" ref={root}>
      <button type="button" className="standup" aria-label={says} data-tip={says} onClick={() => (heirs.length ? setStep(step ? null : 'ask') : mine ? up() : setAsking(true))}>
        <Chair />
      </button>
      {asking && <AskStandUp who={who} done={() => setAsking(false)} />}
      {step && (
        <div className="pop handon" role="dialog" aria-label="Transfer host role">
          {step === 'ask' ? (
            <>
              <h3>You're the room host. Transfer host role?</h3>
              <div>
                <button type="button" className="plain" onClick={() => setStep('pick')}>
                  Yes
                </button>
                <button type="button" className="plain" onClick={up}>
                  No
                </button>
              </div>
            </>
          ) : (
            <>
              <h3>New host</h3>
              <div>
                {heirs.map((p) => (
                  <button key={p.id} type="button" className="plain" onClick={() => (passHost(p.id), up())}>
                    {p.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}

/** On the score sheet and the watchers' lists, for someone with no seat: not here, away (asking for one or not: the server seats nobody away); here, waiting for one, or spectating. */
export const seatless = (p: PlayerView): string => (!p.connected ? 'Away' : p.queued ? 'Waiting for a seat' : 'Spectating');

/** Someone away, by the name: the door out, faint, with the word on hover. */
export const AwayMark = () => (
  <span className="gone" data-tip="Away">
    <Door />
  </span>
);

/** Those without a seat: who has asked for one (in the order they will be seated), who is away, and who is just watching. A seat is had by asking: oneself, or whoever deals for someone; whoever deals can also send one away. */
/** `butYou`: leave you out, where you have a place of your own (the lobby's top line). */
export function Watching({ room, butYou }: { room: RoomView; butYou?: boolean }) {
  const host = room.players.find((p) => p.id === room.me)?.isHost;
  const list = (label: string, them: PlayerView[]) =>
    them.length > 0 && (
      <p className="watching">
        <small>{label}</small>
        {them.map((p) => (
          <span key={p.id} className={p.id === room.me ? 'you' : ''}>
            <Named who={p}>{p.name}</Named>
            {!p.connected && <AwayMark />}
            <FollowOrGuest who={p} />
            {!p.queued && (p.id === room.me || host) && (
              <button type="button" className="sit seat-art" aria-label={p.id === room.me ? 'Take a seat' : `Seat ${p.name}`} data-tip={p.id === room.me ? 'Take a seat' : `Seat ${p.name}`} onClick={() => sit(true, p.id === room.me ? undefined : p.id)}>
                <Sit />
              </button>
            )}
            {p.queued && p.id === room.me && (
              <button type="button" className="sit" onClick={() => sit(false)}>
                Just watch
              </button>
            )}
            {host && p.id !== room.me && <Unseat who={p} />}
          </span>
        ))}
      </p>
    );
  return (
    <>
      {['Waiting for a seat', 'Away', 'Spectating'].map((label) => (
        <Fragment key={label}>{list(label, room.players.filter((p) => p.seat === null && seatless(p) === label && !(butYou && p.id === room.me)))}</Fragment>
      ))}
    </>
  );
}

/** One of the table's actions (actions.ts) as an icon among the sheet's tools, while it is open to you. */
export function Act({ id, room }: { id: ActionId; room: RoomView }) {
  const a = openAction(room, id);
  if (!a) return null;
  const Icon = ICONS[id];
  return (
    <button type="button" className="icon" aria-label={a.label} data-tip={a.label} onClick={() => press(id, room)}>
      <Icon />
    </button>
  );
}
