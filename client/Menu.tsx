// The one button in the corner (☰, Settings.tsx `Corner`) and the slip it opens: your settings at the top, under their
// own head, and across the bottom what there is to do, a button each (its name a tooltip), a line for each kind: the
// table's actions; Play offline or online, at a table or at none, which has its name on it (which are there, open or
// not, and what each does, is actions.ts); and under them sound on or off, for an
// admin how much the game is played (Usage.tsx), which opens in the same place, where feedback has no button of its own
// the way to it, likewise (and to the score sheet, while a round is on), and at the far end leaving the table.
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isLive } from '../shared/engine';
import { DRAW_STEPS, SPEEDS, speedText, STOCK_CARD_MS } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { answer, press, useAsked, type ActionId, type TableAction } from './actions';
import { aid, speedOf, testing, useSight, type Aid } from './aids';
import { post } from './net';
import { useEscape } from './dismiss';
import { store } from './store';
import { Again, BotOut, Bug, Chair, Chart, DealAgain, Door, Flag, Freeze, Globe, GlobeOff, PauseIcon, Play, Redeal, ScorePad, SeeBots, Slower, Speaker } from './icons';

/** What the corner has open: the menu (your settings in it), or feedback, the score sheet of a table with a round on, or how much the game is played, which it leads to. */
export type Panel = 'menu' | 'feedback' | 'scores' | 'usage';

/** The one slip the corner has open, or none: the ☰ opens the menu, and so does the score sheet's gear. */
const corner = store<Panel | null>(null);
export const openCorner = corner.set;
export const useCorner = corner.use;

/** Whether the table has its score sheet or seats sheet up (Table.tsx sets it): with it, or a slip, open, what is just said does not pass over the table. */
export const sheetUp = store(false);

/** A slip of the corner's, or a sheet, covers the table. */
export function useCovered(): boolean {
  const slip = useCorner();
  const sheet = sheetUp.use();
  return slip !== null || sheet;
}

/** Each action's icon, before its name. */
/** The ones whose name is on the button, beside the icon: where you play is not a thing a picture says. */
const SAID: ReadonlySet<ActionId> = new Set(['offline', 'online']);

export const ICONS: Record<ActionId, () => React.JSX.Element> = { pause: PauseIcon, resume: Play, vote: Flag, redeal: Redeal, reset: Again, stand: Chair, offline: GlobeOff, online: Globe, leave: Door };

/** Back to the menu, at the head of a slip it led to. (No tip: the chevron says it, and a tip would box it.) */
export function Back({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="back" aria-label="Back" onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M15 5C12.9 7.4 10.5 9.8 8 12c2.5 2.2 5 4.6 7.3 7.2" />
      </svg>
    </button>
  );
}

/**
 * Your settings (`children`) over the lines of what to do. Muting and the vote leave the slip up (what they did is on
 * it); anything else puts it away (`onDone`) or opens feedback (`onFeedback`) or the score sheet (`onScores`), or for an admin how much the game is
 * played (`onUsage`, none for anyone else). One that cannot be undone puts it away and asks (`Sure`).
 */
export function Menu({ room, actions, muted, onMute, onScores, onFeedback, onUsage, onDone, children }: { room: RoomView | null | undefined; actions: TableAction[]; muted: boolean; onMute: () => void; onScores?: () => void; onFeedback?: () => void; onUsage?: () => void; onDone: () => void; children: ReactNode }) {
  const act = (a: TableAction) => {
    const Icon = ICONS[a.id];
    return (
      <button
        key={a.id}
        type="button"
        className={`icon${a.on ? ' on' : ''}${SAID.has(a.id) ? ' worded' : ''}`}
        aria-pressed={a.on}
        aria-disabled={a.coming}
        aria-label={a.tally ? `${a.label} ${a.tally}` : a.label}
        data-tip={a.why ?? (SAID.has(a.id) ? undefined : a.label)}
        onClick={(e) => {
          e.currentTarget.blur(); // keep Space for the cards
          if (a.coming) return; // (not yet: it stays, and so does the menu; its name is still its tip)
          press(a.id, room ?? null);
          if (a.id !== 'vote') onDone(); // (the vote stays up: its tally is the answer)
        }}
      >
        <Icon />
        {SAID.has(a.id) && a.label}
        {a.tally && <small>{a.tally}</small>}
      </button>
    );
  };
  /** The table's own, and on a line to itself where you play: its words want the room. */
  const table = actions.filter((a) => a.id !== 'leave' && !SAID.has(a.id));
  const where = actions.filter((a) => SAID.has(a.id));
  const leave = actions.find((a) => a.id === 'leave');
  return (
    <section className="slip menu" id="menu" aria-label="Menu">
      {children}
      <div className="acts">
        {table.length > 0 && <div className="line">{table.map(act)}</div>}
        {where.length > 0 && <div className="line">{where.map(act)}</div>}
        <div className="line">
          <button type="button" className="icon" aria-pressed={muted} aria-label={muted ? 'Unmute' : 'Mute'} data-tip={muted ? 'Unmute' : 'Mute'} onClick={(e) => (e.currentTarget.blur(), onMute())}>
            <Speaker off={muted} />
          </button>
          {onScores && (
            <button type="button" className="icon" aria-label="Score sheet" data-tip="Score sheet" onClick={onScores}>
              <ScorePad />
            </button>
          )}
          {onUsage && (
            <button type="button" className="icon" aria-label="Played" data-tip="Played" onClick={onUsage}>
              <Chart />
            </button>
          )}
          <span className="end">
            {onFeedback && (
              <button type="button" className="icon" aria-label="Feedback" data-tip="Feedback" onClick={onFeedback}>
                <Bug />
              </button>
            )}
            {leave && act(leave)}
          </span>
        </div>
      </div>
      {room && testing(room) && <Aids room={room} onDone={onDone} />}
    </section>
  );
}

/**
 * For trying things out, where the server has its aids on (`testing`): the keys' aids as buttons, for a phone, at the
 * foot of the menu, each with its word under it (a phone shows no tooltips). What a button has on says so: the table
 * frozen, how fast its time runs, what the bots see shown. The snail opens two sliders under the row, each stopped at
 * all there is to choose: the speed of the table's time (protocol.ts SPEEDS: the same `pace` the keys send), and how far
 * apart the cards of a draw come off the stock (DRAW_STEPS). The menu stays up while they are used; the rest put the menu away, to see what
 * they did. A bot goes out only from a round in play with a bot in it, and the time is frozen or paced only once a round
 * has dealt (before, no clock says the pace back).
 */
function Aids({ room, onDone }: { room: RoomView; onDone: () => void }) {
  const sight = useSight();
  const [sliding, setSliding] = useState(false);
  const frozen = room.clock?.pace === 0;
  const speed = speedOf(room);
  const playing = !!room.game && isLive(room.game) && room.players.some((p) => p.bot && p.seat !== null && room.game!.players.some((g) => g.seat === p.seat));
  const buttons: { which: Aid | 'speed'; Icon: () => React.JSX.Element; word: string; tip: string; on?: boolean; off?: boolean }[] = [
    { which: 'freeze', Icon: Freeze, word: frozen ? 'Frozen' : 'Freeze', tip: frozen ? 'Let time go (Shift+F)' : 'Freeze time (Shift+F)', on: frozen, off: !room.clock },
    { which: 'speed', Icon: Slower, word: speed === 1 ? 'Speed' : speedText(speed), tip: 'Speed (Shift+S: slower)', on: sliding || speed !== 1 || room.drawStep !== undefined, off: !room.clock },
    { which: 'sight', Icon: SeeBots, word: 'Bot eyes', tip: 'What the bots see (Shift+B)', on: sight },
    { which: 'botOut', Icon: BotOut, word: 'Bot out', tip: 'A bot goes out now (Shift+N)', off: !playing },
    { which: 'replay', Icon: DealAgain, word: 'Replay deal', tip: 'Replay the deal, here only (Shift+D)', off: !room.game },
  ];
  return (
    <div className="aids" role="group" aria-label="Testing">
      {buttons.map(({ which, Icon, word, tip, on, off }) => (
        <button
          key={which}
          type="button"
          className={`icon${on ? ' on' : ''}`}
          aria-pressed={which === 'speed' ? undefined : on}
          aria-expanded={which === 'speed' ? sliding : undefined}
          aria-disabled={off}
          aria-label={tip}
          data-tip={tip}
          onClick={(e) => {
            e.currentTarget.blur(); // keep Space for the cards
            if (off) return;
            if (which === 'speed') return setSliding(!sliding);
            aid(which, room, post);
            onDone();
          }}
        >
          <Icon />
          <small>{word}</small>
        </button>
      ))}
      {sliding && (
        <>
          <Slider name="Table speed" stops={SPEEDS} at={speed} text={speedText} pick={(speed) => post({ t: 'pace', speed })} />
          <Slider name="Draw, ms per card" stops={DRAW_STEPS} at={room.drawStep ?? STOCK_CARD_MS} text={String} pick={(ms) => post({ t: 'drawStep', ms })} />
        </>
      )}
    </div>
  );
}

/** A slider of the testing row's, with each of its stops written under it. */
function Slider<T extends number>({ name, stops, at, text, pick }: { name: string; stops: readonly T[]; at: T; text: (stop: T) => string; pick: (stop: T) => void }) {
  return (
    <label className="speed">
      <small>{name}</small>
      <input type="range" min={0} max={stops.length - 1} step={1} value={stops.indexOf(at)} aria-label={name} aria-valuetext={text(at)} onChange={(e) => pick(stops[Number(e.currentTarget.value)]!)} />
      <span className="stops" aria-hidden="true">
        {stops.map((s) => (
          <b key={s} className={s === at ? 'at' : undefined}>
            {text(s)}
          </b>
        ))}
      </span>
    </label>
  );
}

/** The question an action that cannot be undone asks (actions.ts `press`), over everything; Esc or a tap beside it is no. */
export function Sure({ room }: { room: RoomView }) {
  const a = useAsked(room);
  if (!a?.sure) return null;
  const Icon = ICONS[a.id];
  return <Asked label={a.label} icon={<Icon />} yes={() => answer(true, room)} no={() => answer(false, room)} />;
}

/**
 * Asked once more, over everything (`question`, by default are you sure), of what the one button on it says (in red for
 * `danger`, and waiting while `busy`: the yes is on its way): Esc or a tap beside it is no. Put straight into the page, so that a slip or a turned name it is asked from does not hold it, and a
 * press or a key on it reaches nothing under it (Space there is not a draw, nor Esc the slip's).
 */
export function Asked({ question, label, icon, danger, busy, yes, no }: { question?: string; label: string; icon?: ReactNode; danger?: boolean; busy?: boolean; yes: () => void; no: () => void }) {
  useEscape(no);
  return createPortal(
    <div className="asked" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => (e.stopPropagation(), e.key === 'Escape' && no())} onClick={(e) => (e.stopPropagation(), e.target === e.currentTarget && no())}>
      <div className="paper-card" role="alertdialog" aria-label={question ?? `${label}: are you sure?`}>
        <h2>{question ?? 'Are you sure?'}</h2>
        <button type="button" className={`go${danger ? ' danger' : ''}`} disabled={busy} onClick={yes}>
          {icon}
          {label}
        </button>
        <button type="button" className="quiet" autoFocus onClick={no}>
          Cancel
        </button>
      </div>
    </div>,
    document.body,
  );
}
