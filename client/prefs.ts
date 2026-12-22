// Personal settings: sound, reduced motion, your cards' faces and backs (and
// which faces the middle's cards have on your screen), hotkeys and how the
// chat is shown. They belong to this browser, not to the table, and are
// remembered in localStorage when there is one (without it they last as long
// as the page). The deck style alone (`deckStyleOf`: your cards, and which side
// your nertz pile is on) is also kept with the account of whoever is signed in
// (client/account.ts): these are what the screen goes by all the same.
import { signal, store } from './store';
import { clamp } from '../shared/numbers';
import { isBack, isDeck, isLot, MAX_PLAYERS, type Back, type Deck, type DeckStyle, type Look } from '../shared/protocol';
import type { Whose } from './level';

/** Whose faces you see on the cards in the middle: their owners', your own deck's, or Big print. Hands keep their owners'. */
export const FACES = ['owner', 'mine', 'big'] as const;
export type Faces = (typeof FACES)[number];

/**
 * Tablet-sized and down: the widths where the middle's cards are small enough to want Big print unless the player chose
 * otherwise. One query for the page, which answers as the window is now: asked for every card in the middle, a new one
 * each time cost a table's render dearly.
 */
const SMALL_SCREEN = typeof matchMedia === 'function' ? matchMedia('(max-width: 1024px)') : null;

/** The faces the middle's cards have on your screen: the player's choice, else (`null`, never chosen) Big print on a small screen and the owners' on a large one. */
export const facesOf = (chosen: Faces | null): Faces => chosen ?? (SMALL_SCREEN?.matches ? 'big' : 'owner');

/** The columns of the score sheet, each of which its lines can be sorted by: `calls` and `total` are the two kept across rounds. */
const COLUMNS = ['name', 'played', 'nertz', 'round', 'calls', 'total', 'average'] as const;
export type Column = (typeof COLUMNS)[number];
/** What the score sheet is sorted by: a column, its best first, or (`reversed`) the other way round. */
export type Sort = { by: Column; reversed: boolean };

export interface Prefs {
  /** The game's sounds off. Voice chat is not muted by it: only by its own level, or by `levels.master`. */
  muted: boolean;
  levels: Levels;
  /** Your own microphone, as it goes out to voice chat. */
  mic: Mic;
  /** Which card faces your own deck has (client/cards/Face.tsx): the table is told, and everyone sees your cards so (but as `middleFaces` says). */
  deck: Deck;
  /** The backs of your cards, likewise. */
  back: Back;
  /** Your cards dark: light on a dark card. */
  night: boolean;
  /** The faces the middle's cards have on your screen (`seenLook`), or null: never chosen, so by the screen's size (`facesOf`): their owners', yours (`deck`, `night`), or Big print (light or dark as yours are). Cards in hand keep their owners'. Nobody else is told, or sees anything of it. */
  middleFaces: Faces | null;
  /** Every card on your screen in four colours, a colour to each suit (client/cards/ink.ts `suitInk`). Nobody else is told. */
  fourColour: boolean;
  /** A bot that goes out says "Nertz" aloud, in Zarvox's voice (a recording). */
  botVoice: boolean;
  /** What is said in the chat is shown over the table as it comes, while the chat is closed. */
  chatOver: boolean;
  /** The end of a round plays here at one and a half times its pace (Finale.tsx `FAST`), the wash and the sorting and all that goes with them. Nobody else is told. */
  fastFinale: boolean;
  /**
   * Tap to play: a tap or a click takes a card up, and the next one says where it goes (client/hand.ts). Off, a card
   * has to be dragged. Dragging always works. The table is not told: to the server a card moved so is a drag like any.
   */
  tapToMove: boolean;
  /** Your nertz pile on the left of your work piles, not beside the stock as everyone starts (client/layout.ts `HandSpec.left`): the table is told (`Look.nertzLeft`), and everyone sees your hand so. */
  nertzLeft: boolean;
  /** The time a message takes to the server and back, in a corner of the screen (client/net.ts measures it while this is on). */
  ping: boolean;
  /** Frames a second, beside the ping (client/App.tsx counts them while this is on). */
  fps: boolean;
  /** Play offline: tables of this window's own, with bots, and nothing asked of the game server (client/net.ts `NetState.offline`, which is what to go by). */
  offline: boolean;
  /** Rounds played offline count toward the record of whoever was last signed in here, once they are back (client/record.ts). */
  saveStats: boolean;
  /** Your backs without the white edge: the pattern runs to the edge of the card. */
  bare: boolean;
  /** The colour you would have your cards in, at every table (which of client/cards/Face.tsx `BACKS`): the table is told (`Look.colour`). Null: whichever your seat has. */
  colour: number | null;
  /**
   * A back drawn by lot for each table (when its first round is dealt), in place of `back`: from all of them ('all'),
   * or from one kind (the name of a group in `BACK_GROUPS`). Null: always `back`.
   */
  random: string | null;
  /** What the score sheet is sorted by, kept from round to round. */
  sheetSort: Sort;
  /** Whether win-and-loss figures (on records, You vs them, and the Following and Followers lists) show as a win percentage; false: the record, W–L. */
  winPercent: boolean;
  /** The score beside each name at the table is their total; false: their average over the rounds they played. */
  tableTotal: boolean;
  /** A real game's sheet (client/Real.tsx) has at its foot each player's average over the rounds they played; false: their total. */
  realAverage: boolean;
  /** The key that mutes and unmutes the sound (a KeyboardEvent `code`); null: none. */
  soundKey: string | null;
  /** The key that mutes and unmutes your microphone while you are in voice, likewise. */
  voiceKey: string | null;
  /** The key that pauses and unpauses the round, when you may (actions.ts), likewise. */
  pauseKey: string | null;
}

/** How loud things are, each 0..1. Every channel plays at `master` times its own. */
export interface Levels {
  /** Everything, voice chat included. */
  master: number;
  /** The game's sounds at your end of the table: your cards, and those of the whole table (the count, the call of Nertz, a bot's spoken "Nertz"). */
  mine: number;
  /** Other players' cards. */
  others: number;
  /** Other players' voices, in voice chat. */
  voice: number;
}
export type Channel = Exclude<keyof Levels, 'master'>;

/** Your voice as the others hear it: how loud (0..2, 1 as the microphone gives it), and the gate (0..1, 0 off) under which nothing is sent. */
export interface Mic {
  level: number;
  gate: number;
}
/** The loudest a gate can be set to: the rms (of the signal after `micGain`) under which nothing is sent, at the gate's top. */
export const GATE_MAX = 0.1;
/** The microphone's gain: squared, as `loudness` is, so that its slider feels even (200%: four times as loud). */
export const micGain = (m: Mic): number => m.level ** 2;
/** The rms under which nothing is sent: 0 with the gate off. Squared likewise, so that the low end, where a room's noise is, has room on the slider. */
export const gateLevel = (m: Mic): number => GATE_MAX * m.gate ** 2;
export const CHANNELS = ['mine', 'others', 'voice'] as const satisfies readonly Channel[];

/** A channel's gain as it plays: squared, so that a slider feels even. Muted, the game's channels are silent and voice chat is not. */
export const loudness = (p: Pick<Prefs, 'muted' | 'levels'>, ch: Channel): number => (p.muted && ch !== 'voice' ? 0 : (p.levels.master * p.levels[ch]) ** 2);

/** Your cards as you chose them: by lot, a lot not drawn yet (the table draws it, and says what it drew). */
export const lookOf = (p: Pick<Prefs, 'deck' | 'night' | 'back' | 'bare' | 'random' | 'colour' | 'nertzLeft'>): Look => ({
  deck: p.deck,
  night: p.night,
  backs: p.random ? { k: 'lot', lot: p.random, drawn: null } : { k: 'own', back: p.back },
  bare: p.bare,
  ...(p.colour !== null && { colour: p.colour }),
  ...(p.nertzLeft && { nertzLeft: true }),
});
/** What is kept with your account: all you chose on the Deck style page, and your nertz pile on the left (chosen in the settings), which goes with your look. */
export const deckStyleOf = (p: Parameters<typeof lookOf>[0] & Pick<Prefs, 'fourColour'>): DeckStyle => ({ look: lookOf(p), fourColour: p.fourColour });
export const sameStyle = (a: DeckStyle, b: DeckStyle): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * A player's cards (`look`, as they chose them, yours included) as they are drawn on your screen, lying `where`
 * (level.ts `whoseOf`): in the middle (the table's), with your own faces or Big print in place of theirs, if `middleFaces`
 * says so (light or dark as yours are); in a hand, as chosen. Their backs are theirs either way: a back says whose the
 * card is.
 */
export const seenLook = (p: Pick<Prefs, 'deck' | 'night' | 'middleFaces'>, look: Look, where: Whose): Look => {
  const faces = where === 'table' ? facesOf(p.middleFaces) : 'owner';
  return faces === 'owner' ? look : { ...look, deck: faces === 'big' ? 'big' : p.deck, night: p.night };
};

const unit = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : fallback);

export const DEFAULT_PREFS: Prefs = { muted: false, levels: { master: 1, mine: 0.8, others: 0.4, voice: 1 }, mic: { level: 1, gate: 0 }, deck: 'modern', back: 'plain', night: false, middleFaces: null, fourColour: false, bare: false, colour: null, random: null, botVoice: true, chatOver: true, fastFinale: false, tapToMove: false, nertzLeft: false, ping: false, fps: false, offline: false, saveStats: true, sheetSort: { by: 'round', reversed: false }, winPercent: false, tableTotal: false, realAverage: false, soundKey: 'KeyM', voiceKey: 'KeyV', pauseKey: 'KeyP' };
const KEY = 'nertz.prefs';

/** The keys you choose for yourself, in the order they are listed. */
export const HOTKEYS = ['soundKey', 'voiceKey', 'pauseKey'] as const;
export type Hotkey = (typeof HOTKEYS)[number];
/** Every hotkey with no key. */
const NO_KEYS = (): Pick<Prefs, Hotkey> => ({ soundKey: null, voiceKey: null, pauseKey: null });
/** Keys the game already uses: not to be had for a hotkey. */
const TAKEN_KEYS = ['Space', 'Enter', 'Escape', 'Tab'];
/**
 * May `code` be the key for `which`? A plain key (no modifier, nor Backspace or Delete, which choose none) that the
 * game does not use and that is not already another of your hotkeys.
 */
export const keyFree = (p: Pick<Prefs, Hotkey>, which: Hotkey, code: string): boolean =>
  /^[A-Za-z0-9]{1,20}$/.test(code) && !/^(Shift|Control|Alt|Meta|OS)|^(Backspace|Delete)$/.test(code) && !TAKEN_KEYS.includes(code) && HOTKEYS.every((k) => k === which || p[k] !== code);
/**
 * `which` given the key `code`, as a change to your preferences: it takes the key, and a hotkey of yours that had it
 * is left with none. Null if it is no key for a hotkey at all (a modifier, or one the game uses).
 */
export function takeKey(p: Pick<Prefs, Hotkey>, which: Hotkey, code: string): Partial<Pick<Prefs, Hotkey>> | null {
  if (!keyFree(NO_KEYS(), which, code)) return null;
  const patch: Partial<Pick<Prefs, Hotkey>> = { [which]: code };
  for (const k of HOTKEYS) if (k !== which && p[k] === code) patch[k] = null;
  return patch;
}
/**
 * Is this key press the hotkey `code`? Pressed bare (no Shift, Ctrl, Alt or Cmd, not held down), and not while typing
 * in a text field. (A slider or a checkbox that has the focus does not swallow it.)
 */
export const hotkeyPressed = (e: KeyboardEvent, code: string | null): boolean =>
  !!code && e.code === code && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !(e.target as Element | null)?.closest?.('input:not([type=range]):not([type=checkbox]),textarea');
/** A phone or tablet: no keyboard to speak of, so no key is offered or named. */
export const touchOnly = (): boolean => typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
/** A key as it is shown: "V" for KeyV, "7" for Digit7, otherwise its own name. */
export const keyName = (code: string): string => code.replace(/^(Key|Digit)/, '');
/** A hotkey as a button's tooltip names it: not on a phone, nor when there is none. */
export const hotkeyName = (code: string | null): string | null => (code && !touchOnly() ? keyName(code) : null);

function cleanLevels(v: unknown): Levels {
  const d = DEFAULT_PREFS.levels;
  const l = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  return { master: unit(l.master, d.master), mine: unit(l.mine, d.mine), others: unit(l.others, d.others), voice: unit(l.voice, d.voice) };
}

function cleanMic(v: unknown): Mic {
  const m = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  return { level: 2 * unit(typeof m.level === 'number' ? m.level / 2 : null, 0.5), gate: unit(m.gate, 0) };
}

function cleanSort(v: unknown): Sort {
  const s = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  const by = COLUMNS.find((c) => c === s.by);
  return by ? { by, reversed: s.reversed === true } : DEFAULT_PREFS.sheetSort;
}

/** Whatever was stored, made into valid preferences: unknown or damaged fields fall back to the defaults. */
export function cleanPrefs(raw: unknown): Prefs {
  const v = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    muted: typeof v.muted === 'boolean' ? v.muted : DEFAULT_PREFS.muted,
    levels: cleanLevels(v.levels),
    mic: cleanMic(v.mic),
    deck: isDeck(v.deck) ? v.deck : DEFAULT_PREFS.deck,
    night: v.night === true,
    // (Stored as `faces` before, with Owner's saved along with everything else, chosen or not: so that counts as never
    // chosen. Before that `myFaces`, a box, was ticked or not.)
    middleFaces: FACES.find((f) => f === v.middleFaces) ?? (v.faces === 'big' ? 'big' : v.faces === 'mine' || v.myFaces === true ? 'mine' : null),
    fourColour: v.fourColour === true,
    back: isBack(v.back) ? v.back : DEFAULT_PREFS.back,
    bare: v.bare === true,
    colour: Number.isInteger(v.colour) && (v.colour as number) >= 0 && (v.colour as number) < MAX_PLAYERS ? (v.colour as number) : null, // (a colour to each seat)
    botVoice: v.botVoice !== false,
    chatOver: v.chatOver !== false,
    fastFinale: v.fastFinale === true,
    tapToMove: v.tapToMove === true,
    nertzLeft: v.nertzLeft === true,
    ping: v.ping === true,
    fps: v.fps === true,
    offline: v.offline === true,
    saveStats: v.saveStats !== false,
    random: isLot(v.random) ? v.random : null,
    sheetSort: cleanSort(v.sheetSort),
    winPercent: v.winPercent === true,
    tableTotal: v.tableTotal === true,
    realAverage: v.realAverage === true,
    ...cleanKeys(v),
  };
}

/** Each hotkey as stored, if it may be that key (null stays none); otherwise its default, or none if another has that. */
function cleanKeys(v: Record<string, unknown>): Pick<Prefs, Hotkey> {
  const keys = NO_KEYS();
  for (const k of HOTKEYS) {
    const code = v[k];
    if (code === null) continue;
    if (typeof code === 'string' && keyFree(keys, k, code)) keys[k] = code;
    else {
      const d = DEFAULT_PREFS[k];
      if (d && keyFree(keys, k, d)) keys[k] = d;
    }
  }
  return keys;
}

function load(): Prefs {
  try {
    return cleanPrefs(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return DEFAULT_PREFS;
  }
}

const prefs = store(load());
const system = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/** Reduced motion as it applies right now: the system's setting. (A choice once saved here as `calm` is no longer read.) */
export const calm = (): boolean => system?.matches ?? false;

/** The stylesheet goes by a class on the root element, `calm` as above. */
function apply(): void {
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('calm', calm());
}

export const getPrefs = prefs.get;

function change(patch: Partial<Prefs>): void {
  const next = cleanPrefs({ ...prefs.get(), ...patch });
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // no storage: the choice lasts until the page is closed
  }
  prefs.set(next);
}

const styleChosen = signal();
/** Calls `l` when you change your deck style in this window: not for one taken over from another window, or by `takeStyle`. */
export const onStyleChosen = styleChosen.on;

export function setPrefs(patch: Partial<Prefs>): void {
  const was = deckStyleOf(prefs.get());
  change(patch);
  if (!sameStyle(was, deckStyleOf(prefs.get()))) styleChosen.tell();
}

/** The deck style your account has, taken over as this browser's. (With a lot, the one back it had stays, for when the lot is given up.) */
export const takeStyle = ({ look: { deck, night, backs, bare, colour, nertzLeft }, fourColour }: DeckStyle): void => change({ deck, night, fourColour, bare, colour: colour ?? null, nertzLeft: nertzLeft === true, ...(backs.k === 'own' ? { back: backs.back, random: null } : { random: backs.lot }) });

export const setLevel = (which: keyof Levels, to: number): void => setPrefs({ levels: { ...prefs.get().levels, [which]: to } });

/** Calls `l` after every change. Returns the way to stop. */
export const watchPrefs = prefs.subscribe;

export const usePrefs = prefs.use;

apply();
prefs.subscribe(apply); // (the first to be told of any change: before anyone who goes by it)
// Another window of this browser changed them (the page of cards, opened from the settings in a round): this one takes
// them over, so that it shows them, tells its table, and does not write its old ones back over them.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) prefs.set(load());
  });
system?.addEventListener?.('change', () => prefs.set({ ...prefs.get() })); // what `calm()` answers may have changed
