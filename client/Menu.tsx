// The one button in the corner (☰, Settings.tsx `Corner`) and the slip it opens: your settings at the top, under their
// own head, and across the bottom what there is to do, a button each (its name a tooltip), a line for each kind: the
// table's actions; Play offline or online, at a table or at none, which has its name on it (which are there, open or
// not, and what each does, is actions.ts); and under them for an
// admin how much the game is played (Usage.tsx), which opens in the same place, where feedback has no button of its own
// the way to it, likewise (and to the score sheet, while a round is on), and at the far end leaving the table, or at none closing the installed game. Install
// (install.ts) is at the left of where you play, which is then at the right, a rule between; with no such line, it is first in the last.
// Sound on or off is beside its heading in the settings (Settings.tsx).
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isLive } from '../shared/engine';
import { SPEEDS, speedText } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { answer, press, useAsked, type ActionId, type TableAction } from './actions';
import { aid, speedOf, testing, useSight, type Aid } from './aids';
import { post } from './net';
import { useEscape } from './dismiss';
import { howTo, install, stayed, useInstallable } from './install';
import { store } from './store';
import { useAboveKeyboard } from './viewport';
import { Again, BotOut, Bug, Chair, Chart, DealAgain, Door, Flag, Freeze, Globe, GlobeOff, PauseIcon, Play, Redeal, ScorePad, SeeBots, Slower } from './icons';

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

/** The ones whose name is on the button, beside the icon: where you play is not a thing a picture says, nor, at no table, what the door leaves. */
const SAID: ReadonlySet<ActionId> = new Set(['offline', 'online', 'close']);
/** The ways out, at the far end of the last line. */
const OUT: ReadonlySet<ActionId> = new Set(['leave', 'close']);

/** Each action's icon, before its name. */
export const ICONS: Record<ActionId, () => React.JSX.Element> = { pause: PauseIcon, resume: Play, vote: Flag, redeal: Redeal, reset: Again, stand: Chair, offline: GlobeOff, online: Globe, leave: Door, close: Door };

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

/** Brings what has just been said into view: on a low screen the menu scrolls, and it may come under the fold. */
const seen = (said: HTMLElement | null) => said?.scrollIntoView({ block: 'nearest' });

/** Installs the game: the very icon it will have (the page's own, with the wrench anywhere but production), and the word. Where the browser cannot be asked to, pressed it says how (`how`: whether it does now), and again puts that away. */
function Install({ how, setHow }: { how: boolean; setHow: (how: boolean) => void }) {
  const [icon] = useState(() => document.querySelector<HTMLLinkElement>('#touch-icon')?.href);
  const press = async () => setHow(!how && !(await install()));
  return (
    <button type="button" className="install" aria-expanded={how} onClick={(e) => (e.detail > 0 && e.currentTarget.blur(), void press())}>
      <img src={icon} alt="" />
      Install
    </button>
  );
}

/**
 * Your settings (`children`) over the lines of what to do. The vote leaves the slip up (its tally is on
 * it), and so does closing the game (if it cannot, that is said on it); anything else puts it away (`onDone`) or opens feedback (`onFeedback`) or the score sheet (`onScores`), or for an admin how much the game is
 * played (`onUsage`, none for anyone else). One that cannot be undone puts it away and asks (`Sure`).
 */
export function Menu({ room, actions, onScores, onFeedback, onUsage, onDone, children }: { room: RoomView | null | undefined; actions: TableAction[]; onScores?: () => void; onFeedback?: () => void; onUsage?: () => void; onDone: () => void; children: ReactNode }) {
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
          if (a.id !== 'vote' && a.id !== 'close') onDone(); // (those stay up: the answer is on the menu)
        }}
      >
        <Icon />
        {SAID.has(a.id) && a.label}
        {a.tally && <small>{a.tally}</small>}
      </button>
    );
  };
  /** The table's own, and on a line to itself where you play: its words want the room. */
  const table = actions.filter((a) => !OUT.has(a.id) && !SAID.has(a.id));
  const where = actions.filter((a) => !OUT.has(a.id) && SAID.has(a.id));
  const out = actions.filter((a) => OUT.has(a.id));
  const installs = useInstallable();
  const [how, setHow] = useState(false);
  const button = installs && <Install how={how} setHow={setHow} />;
  const told = installs && how && (
    <p className="how" role="status" ref={seen}>
      {howTo()}
    </p>
  );
  const stays = stayed.use();
  useEffect(() => () => stayed.set(false), []); // (said until the menu is put away)
  return (
    <section className="slip menu" id="menu" aria-label="Menu">
      {children}
      <div className="acts">
        {table.length > 0 && <div className="line">{table.map(act)}</div>}
        {where.length > 0 && (
          <div className="line">
            {installs && (
              <>
                {button}
                <i className="rule" />
              </>
            )}
            {where.map(act)}
            {told}
          </div>
        )}
        {(!!onScores || !!onUsage || !!onFeedback || out.length > 0 || (installs && !where.length)) && (
          <div className="line">
            {!where.length && button}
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
              {out.map(act)}
            </span>
            {!where.length && told}
            {stays && (
              <p className="how" role="status" ref={seen}>
                It can’t close itself now. Use Android’s Back until it does.
              </p>
            )}
          </div>
        )}
      </div>
      {room && testing(room) && <Aids room={room} onDone={onDone} />}
    </section>
  );
}

/**
 * For trying things out, where the server has its aids on (`testing`): the keys' aids as buttons, for a phone, at the
 * foot of the menu, each with its word under it (a phone shows no tooltips). What a button has on says so: the table
 * frozen, how fast its time runs, what the bots see shown. The snail opens a slider under the row, stopped at every
 * speed there is (protocol.ts SPEEDS; moved, it sends the same `pace` the keys do), and the menu stays up while it is used; the rest put the menu away, to see what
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
    { which: 'speed', Icon: Slower, word: speed === 1 ? 'Speed' : speedText(speed), tip: 'Speed (Shift+S: slower)', on: sliding || speed !== 1, off: !room.clock },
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
        <label className="speed">
          <input
            type="range"
            min={0}
            max={SPEEDS.length - 1}
            step={1}
            value={SPEEDS.indexOf(speed)}
            aria-label="Speed"
            aria-valuetext={speedText(speed)}
            onChange={(e) => post({ t: 'pace', speed: SPEEDS[Number(e.currentTarget.value)]! })}
          />
          <span className="stops" aria-hidden="true">
            {SPEEDS.map((s) => (
              <b key={s} className={s === speed ? 'at' : undefined}>
                {speedText(s)}
              </b>
            ))}
          </span>
        </label>
      )}
    </div>
  );
}

/** The question an action that cannot be undone asks (actions.ts `press`), over everything; Esc or a tap beside it is no. */
export function Sure({ room }: { room: RoomView }) {
  const a = useAsked(room);
  if (!a?.sure) return null;
  const Icon = ICONS[a.id];
  return <Asked label={a.label} icon={<Icon />} yes={() => answer(true, room)} no={() => answer(false, room)} />;
}

/** Less room than this over a phone's keyboard (one on its side) is the field's and its list's alone: the rest of the card is back once the keyboard is down. */
const SHORT = 300;

/**
 * Asked once more, over everything (`question`, by default are you sure), of what the one button on it says (in red for
 * `danger`, and waiting while `busy`: the yes is on its way), with whatever else it could be answered with over that
 * (`children`: those alone, with no `yes`): Esc or a tap beside it is no, as the button under it is (`not`). Put straight into the page, so that a slip or a turned name it is asked from does not hold it, and a
 * press or a key on it reaches nothing under it (Space there is not a draw, nor Esc the slip's). With a phone's keyboard
 * up, for a field in it, it is in the middle of what that leaves.
 */
export function Asked({ question, label, not = 'Cancel', icon, danger, busy, yes, no, children }: { question?: string; label: string; not?: string; icon?: ReactNode; danger?: boolean; busy?: boolean; yes?: () => void; no: () => void; children?: ReactNode }) {
  useEscape(no);
  const seen = useAboveKeyboard(true);
  return createPortal(
    <div className="asked" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => (e.stopPropagation(), e.key === 'Escape' && no())} onClick={(e) => (e.stopPropagation(), e.target === e.currentTarget && no())}>
      <div className={`paper-card${seen && seen.h < SHORT ? ' short' : ''}`} style={seen ? ({ top: seen.y + seen.h / 2, '--seen': `${seen.h}px` } as CSSProperties) : undefined} role="alertdialog" aria-label={question ?? `${label}: are you sure?`}>
        <h2>{question ?? 'Are you sure?'}</h2>
        {children}
        {yes && (
          <button type="button" className={`go${danger ? ' danger' : ''}`} disabled={busy} onClick={yes}>
            {icon}
            {label}
          </button>
        )}
        <button type="button" className="quiet" autoFocus onClick={no}>
          {not}
        </button>
      </div>
    </div>,
    document.body,
  );
}
