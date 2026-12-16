// What the lobby's sheet and the score sheet both offer of the table's places: names, bots, standing up, those
// watching, and the foot's tools.
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { signedIn, useAccount } from './account';
import { cleanName, freeSeats, hasSeat, isModelCode, levelsFor, LLM_LEVEL, MAX_NAME_LENGTH, MIN_PLAYERS } from '../shared/protocol';
import type { BotLevel, PlayerView, RoomView } from '../shared/types';
import { openAction, press, type ActionId } from './actions';
import { useDismiss } from './dismiss';
import { Dropdown, Pop } from './Dropdown';
import { AskKick, AskStandUp } from './Host';
import { Chair, Door, RobotPlus, Sit } from './icons';
import { ICONS } from './Menu';
import { addBot, nameBot, passHost, removeBot, sit, useReach } from './net';
import { ProviderLogo } from './logos';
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

/** The models you seated bots of lately, the latest first (localStorage): the slip offers them again. */
const RECENT_KEY = 'nertz.models.recent';
const recentModels = (): string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter(isModelCode).slice(0, 6) : [];
  } catch {
    return [];
  }
};
const rememberModel = (code: string): void => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([code, ...recentModels().filter((c) => c !== code)].slice(0, 6)));
  } catch {
    // storage unavailable: the model just is not offered again
  }
};
/** A provider as its company calls itself (said where its mark is shown: `ProviderLogo`). */
const PROVIDER_NAMES: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', typesafe: 'TypeSafe AI', groq: 'Groq', cerebras: 'Cerebras', stub: 'Stand-in' };
/** A code's provider and its model's name (`openai:gpt-x` is `openai`, `gpt-x`). */
const providerOf = (code: string): string => code.slice(0, code.indexOf(':'));
const nameOf = (code: string): string => code.slice(code.indexOf(':') + 1);

/**
 * For whoever deals, between rounds and before their Start: a robot's head and a plus, bare, a button that opens a slip
 * for seating a bot. A built-in one, of a speed; or, for an admin where the server has a provider's key
 * (`RoomView.models`), one played by a language model: its provider, and any model of theirs, typed in or picked from
 * those suggested and those seated lately.
 */
export function AddBot({ room }: { room: RoomView }) {
  const offer = room.models;
  const [recent] = useState(recentModels);
  // (The model last seated, where its provider is still to be had here; else the first suggested.)
  const start = recent.find((c) => offer?.providers.includes(providerOf(c))) ?? offer?.suggested[0]?.code ?? `${offer?.providers[0] ?? ''}:`;
  const [byModel, setByModel] = useState(offer !== undefined && recent.length > 0);
  const [level, setLevel] = useState<BotLevel>('medium');
  const levels = levelsFor(!!signedIn(useAccount())?.admin);
  const [provider, setProvider] = useState(providerOf(start));
  const [model, setModel] = useState(nameOf(start));
  const code = `${provider}:${model.trim()}`;
  const ready = isModelCode(code) && !!offer?.providers.includes(provider);
  // What to pick from, for the provider chosen: those seated lately first, then the suggested.
  const picks = [
    ...recent.filter((c) => providerOf(c) === provider && !offer?.suggested.some((s) => s.code === c)).map((c) => ({ code: c, note: 'used lately' })),
    ...(offer?.suggested.filter((s) => providerOf(s.code) === provider) ?? []),
  ];
  const add = (): void => {
    if (!byModel || !offer) return addBot(level);
    if (!ready) return;
    rememberModel(code);
    addBot(LLM_LEVEL, code);
  };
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
      {offer && (
        <span className="bot-by" role="radiogroup" aria-label="Played by">
          {[false, true].map((m) => (
            <button key={String(m)} type="button" role="radio" aria-checked={byModel === m} className={byModel === m ? 'on' : ''} onClick={() => setByModel(m)}>
              {m ? 'Language model' : 'Built-in'}
            </button>
          ))}
        </span>
      )}
      {!byModel || !offer ? (
        <div className="bots">
          <Dropdown value={level} options={levels} choose={setLevel} label="Bot speed" />
          <button type="button" className="plain" onClick={add}>
            Add
          </button>
        </div>
      ) : (
        <form className="bots by-model" onSubmit={(e) => (e.preventDefault(), add())}>
          <div className="code">
            <Dropdown
              value={provider}
              options={offer.providers}
              label="Provider"
              said={(p) => PROVIDER_NAMES[p] ?? p}
              show={(p) => <ProviderLogo provider={p} />}
              choose={(p) => {
                setProvider(p);
                const first = recent.find((c) => providerOf(c) === p) ?? offer.suggested.find((s) => providerOf(s.code) === p)?.code;
                setModel(first ? nameOf(first) : '');
              }}
            />
            <input aria-label="Model" placeholder="model name" value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} autoCapitalize="none" autoCorrect="off" autoComplete="off" />
            <button type="submit" className="plain" disabled={!ready}>
              Add
            </button>
          </div>
          {picks.length > 0 && (
            <ul className="picks" aria-label="Models to pick from">
              {picks.map((s) => (
                <li key={s.code}>
                  <button type="button" className={s.code === code ? 'on' : ''} aria-pressed={s.code === code} onClick={() => setModel(nameOf(s.code))}>
                    <span className="name">{nameOf(s.code)}</span>
                    <span className="note">{s.note}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </form>
      )}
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
