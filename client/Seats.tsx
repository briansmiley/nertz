// What the lobby's sheet and the score sheet both offer of the table's places: names, bots, standing up, those
// watching, and the foot's tools.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { plays } from '../shared/engine';
import { signedIn, useAccount } from './account';
import { cleanName, freeSeats, hasSeat, levelsFor, MAX_NAME_LENGTH, MAX_MEMBERS, MIN_PLAYERS } from '../shared/protocol';
import type { BotLevel, PlayerView, RoomView } from '../shared/types';
import { openAction, press, type ActionId } from './actions';
import { layOver } from './address';
import { useDismiss, useModalFocus } from './dismiss';
import { Dropdown, Pop } from './Dropdown';
import { AskKick, AskStandUp, handsOn, NewHost } from './Host';
import { Chair, Door, Eye, PageOf, RobotPlus, Sit } from './icons';
import { Back, ICONS, useCovered } from './Menu';
import { Pad } from './Pad';
import { addBot, nameBot, removeBot, sit, useReach } from './net';
import { Follow, GuestMark, Theirs } from './Profile';

/**
 * A name, where there is something to do about them: their page, where you are told it (someone else's, they and you
 * signed in: `PlayerView.handle`, or the line of someone who has left), and in a round, for whoever deals, `hosts` (who
 * the name is). Pressed, a row of icons by it: following them, their page, and for whoever deals the eye and the ×, each
 * asked once more (the eye stands them up: not someone already up from them for good). The row is put straight into the
 * page (into the score sheet over a round, to be inside its keyboard trap), under the name where there is room and over
 * it where not, and put there again as the screen turns: a long name is cut short by its line, and would cut the row
 * short too. It goes with their page (a private or deleted account). Their page is laid over the table (`PageOver`).
 */
export function Named({ handle, name, hosts, children = name }: { handle: string | undefined; name: string; hosts?: PlayerView; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  /** Which of the two is being asked about. */
  const [asking, setAsking] = useState<'up' | 'away' | null>(null);
  const [page, setPage] = useState(false);
  const on = open && (!!handle || !!hosts);
  const by = useRef<HTMLSpanElement>(null);
  const row = useRef<HTMLSpanElement>(null);
  const shut = () => (setOpen(false), setAsking(null));
  // What there is to do about them changed (the deal passed on, their page gone): what was open goes for good, not to
  // come back with it (their page public again).
  const deeds = `${handle} ${!!hosts}`;
  const [had, setHad] = useState(deeds);
  if (had !== deeds) {
    setHad(deeds);
    shut();
    setPage(false);
  }
  useDismiss(row, on, shut);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const put = () => {
      const r = by.current!.getBoundingClientRect();
      const below = innerHeight - r.bottom;
      const up = below < el.offsetHeight + 8 && r.top > below;
      el.style.top = `${up ? r.top - 3 - el.offsetHeight : r.bottom + 3}px`;
      el.style.left = `${Math.max(4, Math.min(r.left - 6, innerWidth - 4 - el.offsetWidth))}px`;
    };
    put();
    // (and as it widens: the bell comes with following)
    const grown = new ResizeObserver(put);
    grown.observe(el);
    addEventListener('resize', put);
    return () => (grown.disconnect(), removeEventListener('resize', put));
  }, [on]);
  if (!handle && !hosts) return children;
  const turn = () => (open ? shut() : setOpen(true));
  return (
    <>
      <span
        ref={by}
        className="named"
        role="button"
        tabIndex={0}
        aria-expanded={on}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={turn}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), turn())}
      >
        {children}
      </span>
      {on &&
        createPortal(
          <span ref={row} className="namerow" role="group" aria-label={name} onPointerDown={(e) => e.stopPropagation()}>
            {handle && <Follow handle={handle} name={name} small />}
            {handle && (
              <button type="button" className="pageof" aria-label={`${name}’s page`} data-tip={`${name}’s page`} onClick={() => (shut(), setPage(true))}>
                <PageOf />
              </button>
            )}
            {hosts && plays(hosts) && (
              <button type="button" className="standup" aria-label={`Stand ${name} up`} data-tip={`Stand ${name} up`} onClick={() => setAsking('up')}>
                <Chair />
              </button>
            )}
            {hosts && (
              <button type="button" className="unseat" aria-label={`Kick ${name}`} data-tip={`Kick ${name}`} onClick={() => setAsking('away')}>
                <Door />
              </button>
            )}
          </span>,
          by.current!.closest('[aria-modal]') ?? document.body,
        )}
      {on && hosts && asking === 'up' && <AskStandUp who={hosts} done={shut} no={() => setAsking(null)} />}
      {on && hosts && asking === 'away' && <AskKick who={hosts} done={shut} no={() => setAsking(null)} />}
      {page && handle && <PageOver handle={handle} name={name} by={by} onClose={() => setPage(false)} />}
    </>
  );
}

/**
 * Someone's page (`Theirs`), laid over the table on a sheet, the table going on under it: its address stays the table's,
 * and nothing on it leads off. Put away by Back, Escape, a press beside it or the browser's back (address.ts `layOver`),
 * back to where it was opened from: put into the score sheet, if from there, to be inside its keyboard trap. Keys pressed
 * on it are its own, not the game's under it (Space does not draw), but for Escape and Tab.
 */
function PageOver({ handle, name, by, onClose }: { handle: string; name: string; by: RefObject<HTMLElement | null>; onClose: () => void }) {
  const root = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [into] = useState(() => by.current?.closest('[aria-modal]') ?? document.body);
  useEffect(() => layOver(() => close.current()), []);
  useDismiss(root, true, onClose);
  useModalFocus(root, true, { returnTo: by });
  return createPortal(
    <main
      ref={root}
      className="solo over pageover"
      role="dialog"
      aria-modal="true"
      aria-label={`${name}’s page`}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.key !== 'Escape' && e.key !== 'Tab' && e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <Pad>
        <Theirs handle={handle} head={<Back onClick={onClose} />} />
      </Pad>
    </main>,
    into,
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
  const [level, setLevel] = useState<BotLevel>('medium');
  const levels = levelsFor(!!signedIn(useAccount())?.admin);
  // A full table has no slip to open: the robot is there, faded, and says why.
  if (freeSeats(room.seats) === 0 || room.players.length >= MAX_MEMBERS) {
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
        <Dropdown value={level} options={levels} choose={setLevel} label="Bot speed" />
        <button type="button" className="plain" onClick={() => addBot(level)}>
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
  const handing = mine && handsOn(room);
  const [step, setStep] = useState<'ask' | 'pick' | null>(null);
  const [asking, setAsking] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(root, !!step, () => setStep(null));
  const up = () => (sit(false, mine ? undefined : who.id), setStep(null), setAsking(false));
  if (!may) return null;
  return (
    <span className="pop-at" ref={root}>
      <button type="button" className="standup" aria-label={says} data-tip={says} onClick={() => (handing ? setStep(step ? null : 'ask') : mine ? up() : setAsking(true))}>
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
            <NewHost room={room} then={up} />
          )}
        </div>
      )}
    </span>
  );
}

export const SEAT_STATUS = { sitting: 'Sitting next round', next: 'Next in line', waiting: 'In the queue', away: 'Away', watching: 'Spectating' };
type Status = keyof typeof SEAT_STATUS;
interface Place {
  status: Status;
  action: 'seat' | 'queue' | 'watch' | null;
  full?: boolean;
}

/** The room lists the queue first asked first. Someone away keeps their place but takes no seat, and is not offered one, until they are back. */
export function seatless(room: Pick<RoomView, 'players' | 'seats'>, who: PlayerView): Place {
  if (!who.connected) return { status: 'away', action: null };
  const free = freeSeats(room.seats);
  const waiting = room.players.filter((p) => p.queued && p.connected);
  if (!who.queued) {
    const full = waiting.length >= free;
    return { status: 'watching', action: full ? 'queue' : 'seat', full };
  }
  const ahead = waiting.findIndex((p) => p.id === who.id);
  return { status: ahead < free ? 'sitting' : ahead === free ? 'next' : 'waiting', action: 'watch', full: ahead >= free };
}

type Watcher = { who: PlayerView; place: Place };

/** A seat for yourself, or for someone else by the host's word. At a full table the host chooses one name
 * from the whole list. Only you can change your mind about waiting. */
export function SitControl(props: { place: Place; other?: PlayerView; strip?: boolean } | { watchers: Watcher[]; me: number }) {
  if ('watchers' in props) {
    const choices = props.watchers.filter(({ who, place }) => who.id !== props.me && place.action === 'queue');
    if (!choices.length) return null;
    return (
      <Dropdown
        className="queue"
        value={null}
        options={choices.map(({ who }) => String(who.id))}
        choose={(id) => sit(true, Number(id))}
        label="Add to queue"
        said={(id) => choices.find(({ who }) => String(who.id) === id)!.who.name}
      />
    );
  }
  const { place: { action }, other, strip } = props;
  if (!action || (other && action !== 'seat')) return null;
  const seat = action === 'seat';
  const label = other ? `Seat ${other.name}` : seat ? 'Take a seat' : action === 'queue' ? 'Join the queue' : 'Just watch';
  const art = seat && !strip;
  return (
    <button type="button" className={art ? 'sit seat-art' : 'sit'} aria-label={art ? label : undefined} data-tip={art ? label : undefined} onClick={() => sit(action !== 'watch', other?.id)}>
      {seat && <Sit />}
      {!art && label}
    </button>
  );
}

/** Along the foot of the felt. In the lobby the same words and button go by your name. */
export function Spectating({ room }: { room: RoomView }) {
  const me = room.players.find((p) => p.id === room.me);
  if (useCovered() || !me || room.phase === 'lobby') return null;
  let place: Place;
  if (!hasSeat(me)) place = seatless(room, me);
  else if (!plays(me)) place = { status: 'watching', action: null };
  else if (room.phase === 'playing' && !room.game?.players.some((p) => p.seat === me.seat)) place = { status: 'sitting', action: null };
  else return null;
  return (
    <p className="spectating">
      {place.status === 'sitting' ? <Sit /> : <Eye />}
      <b>{SEAT_STATUS[place.status]}</b>
      {place.full && <span className="note">Table full</span>}
      <SitControl place={place} strip />
    </p>
  );
}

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
  const groups: Record<Status, Watcher[]> = { sitting: [], next: [], waiting: [], away: [], watching: [] };
  for (const who of room.players) {
    if (hasSeat(who) || (butYou && who.id === room.me)) continue;
    const place = seatless(room, who);
    groups[place.status].push({ who, place });
  }
  return Object.values(groups).map((group) => {
    if (!group.length) return null;
    const label = SEAT_STATUS[group[0]!.place.status];
    return (
      <div className="watching" key={label}>
        <small>{label}</small>
        {host && <SitControl watchers={group} me={room.me} />}
        {group.map(({ who, place }) => (
          <span key={who.id} className={who.id === room.me ? 'you' : ''}>
            <Named handle={who.handle} name={who.name} />
            {!who.connected && <AwayMark />}
            <GuestMark who={who} you={who.id === room.me} />
            {(who.id === room.me || host) && <SitControl place={place} other={who.id === room.me ? undefined : who} />}
            {host && who.id !== room.me && <Unseat who={who} />}
          </span>
        ))}
      </div>
    );
  });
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
