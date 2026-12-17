// Card faces, drawn here as SVG (see CREDITS.md). Two renditions of every
// card: the full face with corner indices and proper pip layouts, and a
// "mini" face for cards shown too small for pips to read (opponents' piles),
// which is just a big rank and suit.
import { memo, useSyncExternalStore, type CSSProperties, type ReactElement } from 'react';
import type { Back, Deck } from '../../shared/protocol';
import type { Suit } from '../../shared/types';
import { getPrefs, watchPrefs } from '../prefs';
import { BACK_FILES } from './backFiles';
import { CLASSIC_FIGURE, CLASSIC_SUIT } from './classicGlyphs';
import { atLeastLight, suitInk, type SuitInks } from './ink';
import { Pixel, PIXEL, PIXEL_NIGHT } from './pixel';

/** Cards are drawn at this size (CSS px) and scaled by the table. */
export const CARD_W = 90;
export const CARD_H = 126;

/**
 * The back colours, one to a seat, in the seats' order: a seat's own is its player's unless they, or someone else,
 * chose otherwise (client/colours.ts says whose is which on this screen).
 */
export const BACKS = ['#c9303f', '#2b5fd9', '#e2a019', '#1c9468', '#7d4fc7', '#272b35', '#d4428e', '#0f8a9c', '#d2601a', '#7a5c40'] as const;
/**
 * A back colour as its player's name is written on the cloth, before the brightening that the chat and the snipe
 * notice give it (styles/chat.css, styles/table.css): a colour too dark for that to lift (the near-black one) is first made light enough to
 * come out slate. The rest are as they are.
 */
export const nameColour = (back: string): string => atLeastLight(back, 0.5);

/**
 * Each picture file's issue (a hash of it, from vite.config.ts): put after its address, so that a browser that has an
 * older picture of the same name fetches the new one.
 */
declare const __BACK_ISSUES__: Record<string, string>;
// The backs drawn in code (backArt.ts) are a script of their own, sent for the first time one is wanted: by a card that
// shows one (anyone's, at your table), or as the page opens if yours is one. Until it has come, they are shown plain;
// whatever shows backs watches for it (`useDrawnBacks`), to show them drawn once it has.
let drawn: typeof import('./backArt') | null = null;
let drawing: Promise<void> | null = null;
const drawnWatchers = new Set<() => void>();
/**
 * Once the drawn backs are here (sent for, if they are not yet), or could not be had (offline, before the service worker
 * kept them): then they are plain until the window is next online, and sent for again then.
 */
export function drawnBacks(): Promise<void> {
  return (drawing ??= import('./backArt').then(
    (m) => {
      drawn = m;
      drawnWatchers.forEach((f) => f());
    },
    () => addEventListener('online', () => ((drawing = null), void drawnBacks()), { once: true }),
  ));
}
const watchDrawn = (f: () => void) => (drawnWatchers.add(f), () => void drawnWatchers.delete(f));
/** Whether the drawn backs are here: called by whatever shows backs (`backOf`, `backArt`), to be shown again when they come. */
export const useDrawnBacks = (): boolean => useSyncExternalStore(watchDrawn, () => drawn !== null);
const isFile = (back: Back): back is keyof typeof BACK_FILES => back in BACK_FILES;

/**
 * The picture a back is made of (none for the plain one, nor for a back by lot not drawn yet, nor for one drawn in code
 * while that is still on its way: null), printed in the player's colour: how many times larger than the card it is
 * shown (`zoom`: more than 1 on a small card), and whether it lies inside a white edge.
 */
export function backArt(back: Back | null, bare: boolean, small = false): { src: string; zoom: number; edge: boolean } | null {
  if (back === null || back === 'plain') return null;
  if (isFile(back)) return { src: `/cards/backs/${back}.png?v=${__BACK_ISSUES__[back]}`, zoom: small ? BACK_FILES[back] : 1, edge: !bare };
  if (!drawn) {
    void drawnBacks();
    return null;
  }
  return { src: drawn.drawnBack(back, small, bare), zoom: 1, edge: false };
}

/** What to put on a card's back element: its class and style, for the seat whose card it is and the back they chose (null: by lot, not drawn yet). */
export function backOf(colour: string, back: Back | null, bare: boolean, small = false): { className: string; style: CSSProperties } {
  const vars = { '--back': colour } as CSSProperties;
  if (back === null) return { className: 'back any', style: vars }; // a question mark (the stylesheet's)
  const art = backArt(back, bare, small);
  if (!art) return { className: `back${bare ? ' bare' : ''}`, style: vars };
  return {
    className: `back tint${art.edge ? ' edged' : ''}`,
    style: { ...vars, backgroundImage: `url("${art.src}")`, ...(art.zoom > 1 ? { backgroundSize: `${art.zoom * 100}% ${art.zoom * 100}%`, backgroundPosition: 'center' } : {}) },
  };
}

const RED = '#cf2233';
const BLACK = '#1a1c23';
const GOLD = '#d8a521';
const LABEL = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const INDEX_FONT = "'Barlow Condensed', 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif";
const COURT_FONT = "'Bowlby One', 'Arial Black', Impact, sans-serif";

// Suit shapes in a box of roughly -50..50 around the origin.
const SHAPE: Record<Suit, ReactElement> = {
  H: <path d="M0-17C-7-39-46-38-46-8C-46 17-15 32 0 48C15 32 46 17 46-8C46-38 7-39 0-17Z" />,
  D: <path d="M0-49C10-29 22-13 37 0C22 13 10 29 0 49C-10 29-22 13-37 0C-22-13-10-29 0-49Z" />,
  S: <path d="M0-49C14-30 46-11 46 12C46 34 17 38 5 22C6 34 10 42 19 48L-19 48C-10 42-6 34-5 22C-17 38-46 34-46 12C-46-11-14-30 0-49Z" />,
  C: (
    <>
      <circle cx="0" cy="-26" r="20" />
      <circle cx="-24" cy="7" r="20" />
      <circle cx="24" cy="7" r="20" />
      <path d="M-9-10H9V10H-9ZM-4 8C-5 28-10 41-19 48L19 48C10 41 5 28 4 8Z" />
    </>
  ),
};

function Pip({ suit, x, y, size, flip }: { suit: Suit; x: number; y: number; size: number; flip?: boolean }) {
  const k = size / 100;
  return <g transform={`translate(${x} ${y}) scale(${flip ? -k : k})`}>{SHAPE[suit]}</g>;
}

// Pip positions for 2..10 as [x, y]; anything below the middle is drawn upside down.
const L = 34;
const C = 45;
const R = 56;
const [Y1, Y2, Y3, Y4, YM] = [27, 51, 75, 99, 63];
const SPOTS: Record<number, [number, number][]> = {
  2: [[C, Y1], [C, Y4]],
  3: [[C, Y1], [C, YM], [C, Y4]],
  4: [[L, Y1], [R, Y1], [L, Y4], [R, Y4]],
  5: [[L, Y1], [R, Y1], [C, YM], [L, Y4], [R, Y4]],
  6: [[L, Y1], [R, Y1], [L, YM], [R, YM], [L, Y4], [R, Y4]],
  7: [[L, Y1], [R, Y1], [C, 45], [L, YM], [R, YM], [L, Y4], [R, Y4]],
  8: [[L, Y1], [R, Y1], [C, 45], [L, YM], [R, YM], [C, 81], [L, Y4], [R, Y4]],
  9: [[L, Y1], [R, Y1], [L, Y2], [R, Y2], [C, YM], [L, Y3], [R, Y3], [L, Y4], [R, Y4]],
  10: [[L, Y1], [R, Y1], [C, 39], [L, Y2], [R, Y2], [L, Y3], [R, Y3], [C, 87], [L, Y4], [R, Y4]],
};

// Headgear for the court cards, centred on the origin, about 26 wide.
const CROWN: Record<number, ReactElement> = {
  11: (
    <>
      <path d="M-10 5V1C-6-4 6-4 10 1V5Z" />
      <path d="M3-2C4-10 10-13 15-10C11-9 8-6 7-1Z" />
    </>
  ),
  12: (
    <>
      <path d="M-11 5C-12-1-8-3-6 2C-5-6 5-6 6 2C8-3 12-1 11 5Z" />
      <circle cx="-9.5" cy="-3.5" r="1.7" />
      <circle cx="0" cy="-7.5" r="1.9" />
      <circle cx="9.5" cy="-3.5" r="1.7" />
    </>
  ),
  13: (
    <>
      <path d="M-12 5L-13.5-5L-6.5 0L0-8L6.5 0L13.5-5L12 5Z" />
      <circle cx="-13.5" cy="-6" r="1.5" />
      <circle cx="0" cy="-9" r="1.5" />
      <circle cx="13.5" cy="-6" r="1.5" />
    </>
  ),
};

function Index({ suit, rank, font = INDEX_FONT }: { suit: Suit; rank: number; font?: string }) {
  return (
    <>
      <text x="13.5" y="23" textAnchor="middle" fontSize={font === INDEX_FONT ? 25 : 21} fontWeight="700" fontFamily={font} letterSpacing={rank === 10 ? -2 : 0}>
        {LABEL[rank]}
      </text>
      <Pip suit={suit} x={13.5} y={33} size={14} />
    </>
  );
}

function Court({ suit, rank, colour, red, tint }: { suit: Suit; rank: number; colour: string; red: boolean; tint?: string }) {
  const half = (
    <>
      <g transform="translate(45 26)" fill={GOLD} stroke={colour} strokeWidth="0.7" strokeLinejoin="round">
        {CROWN[rank]}
      </g>
      <text x="45" y="59" textAnchor="middle" fontSize="27" fontFamily={COURT_FONT}>
        {LABEL[rank]}
      </text>
      <Pip suit={suit} x={30} y={24} size={8} />
      <Pip suit={suit} x={60} y={24} size={8} />
    </>
  );
  return (
    <>
      <rect x="24.5" y="13.5" width="41" height="99" rx="3.5" fill={tint ?? (red ? '#fbe6e2' : '#e6e9f0')} stroke={colour} strokeWidth="0.9" />
      <rect x="27" y="16" width="36" height="94" rx="2" fill="none" stroke={GOLD} strokeWidth="0.8" />
      <path d="M27 63H63" stroke={GOLD} strokeWidth="0.8" />
      {half}
      <g transform="rotate(180 45 63)">{half}</g>
    </>
  );
}

// ---------------------------------------------------------------- the decks (shared/protocol.ts `DECKS`)
//
// Every deck has two renditions of a card: the full face, and a large-print one for cards drawn too small for a face
// to be read (`mini`: other players' piles), which goes with it in colour and lettering.
// Drawn here:
// - modern: this file's own drawing.
// - big: the large-print rendition at every size.
// - pixel: every card built out of little squares (pixel.tsx).
// - cute: one big suit mark with a face on it (the court cards' wear their headgear), in pink and plum, rounded letters.
// Sets of picture files (public/cards/<deck>, one a card, named rank then suit; see CREDITS.md):
// - classic. Its large-print rendition is a white card drawn with the Classic deck's own index
//   figures and suit marks (classicGlyphs.ts).

interface Theme extends SuitInks {
  /** The card itself, when it is not the usual cream. */
  paper?: string;
  /** A dark card: the class its drawing carries, by which the stylesheet makes the card under it dark too (no light at its edge). */
  dark?: string;
  font: string;
  /** Behind a court card's figure: for a red suit, for a black one. */
  tint?: [string, string];
  cute?: boolean;
}
const CUTE_FONT = "'Fredoka', 'Baloo 2', 'Arial Rounded MT Bold', 'Helvetica Rounded', Arial, sans-serif";
export const THEMES: Record<'modern' | 'cute', Theme> = {
  modern: { red: RED, black: BLACK, four: { D: '#f5b000', C: '#0f2c94' }, font: INDEX_FONT },
  cute: { paper: '#fff5f9', red: '#ff5a8c', black: '#4b4573', four: { D: '#f5b51a', C: '#2a5bd0' }, font: CUTE_FONT, cute: true },
};
/** The same decks dark: light on a dark card. */
export const NIGHT: Record<'modern' | 'cute', Theme> = {
  modern: { paper: '#1b2132', dark: 'dark', red: '#ff6f86', black: '#e9edf7', four: { D: '#e8960a', C: '#b0d6ff' }, font: INDEX_FONT, tint: ['#3b2433', '#2b334b'] },
  cute: { paper: '#27213f', dark: 'dark dark-cute', red: '#ff7fa8', black: '#cfc8ff', four: { D: '#f0a020', C: '#b0d6ff' }, font: CUTE_FONT, cute: true },
};
const FILES = new Set<Deck>(['classic']);

const CODE = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K'];
const picture = (deck: Deck, suit: Suit, rank: number): string => `/cards/${deck}/${CODE[rank]}${suit}.svg`;

// A deck of pictures is fetched whole as soon as it is chosen (by you, or by anyone at your table), and put into the
// page: one hidden <svg> holding a <symbol> a card, which each card's face then draws (`<use>`). Drawn that way, a face
// is painted with the rest of the page. As an <img>, it was a picture the browser painted on its own time, so Safari
// could show a card blank for a moment whenever one was drawn anew or at a new size (into the middle from someone's
// hand, or a whole hand when the phone is turned). Until the deck is in, its cards are drawn in its large print.
const sheets = new Map<Deck, boolean>(); // false while fetching
const sheetWatchers = new Set<() => void>();
const SVG_NS = 'http://www.w3.org/2000/svg';
const cardId = (deck: Deck, suit: Suit, rank: number) => `${deck}-${CODE[rank]}${suit}`;
export function warm(deck: Deck = getPrefs().deck): void {
  if (sheets.has(deck) || !FILES.has(deck) || typeof document === 'undefined') return;
  sheets.set(deck, false);
  const cards = (['C', 'D', 'H', 'S'] as const).flatMap((suit) => Array.from({ length: 13 }, (_, i) => [suit, i + 1] as const));
  Promise.all(cards.map(([suit, rank]) => fetch(picture(deck, suit, rank)).then((r) => (r.ok ? r.text() : Promise.reject(r.status)))))
    .then((texts) => {
      const sheet = document.createElementNS(SVG_NS, 'svg');
      sheet.setAttribute('aria-hidden', 'true');
      sheet.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
      const defs = sheet.appendChild(document.createElementNS(SVG_NS, 'defs'));
      const parser = new DOMParser();
      texts.forEach((text, i) => {
        const [suit, rank] = cards[i]!;
        const svg = parser.parseFromString(text, 'image/svg+xml').documentElement;
        const card = document.createElementNS(SVG_NS, 'symbol');
        card.id = cardId(deck, suit, rank);
        card.setAttribute('viewBox', svg.getAttribute('viewBox') ?? '');
        card.setAttribute('preserveAspectRatio', 'none');
        // (A file's own marks, which its card draws by name, go beside the cards: their names are already the deck's own, with the card's rank and suit in each.)
        for (const node of [...svg.children]) {
          if (node.localName === 'defs') defs.append(...[...node.children].map((n) => document.importNode(n, true)));
          else card.append(document.importNode(node, true));
        }
        defs.append(card);
      });
      document.body.append(sheet);
      sheets.set(deck, true);
      sheetWatchers.forEach((f) => f());
    })
    .catch(() => sheets.delete(deck));
}
const watchSheets = (f: () => void) => (sheetWatchers.add(f), () => void sheetWatchers.delete(f));
warm();
watchPrefs(() => warm());
// (Your own back is wanted on the first page already.)
const drawnYours = () => {
  const { back, random } = getPrefs();
  if (back !== 'plain' && !random && !isFile(back) && typeof document !== 'undefined') void drawnBacks();
};
drawnYours();
watchPrefs(drawnYours);

const Paper = ({ fill }: { fill?: string }) => (fill ? <rect width={CARD_W} height={CARD_H} rx="7" fill={fill} /> : null);

// Where the face sits on each suit mark (in the mark's own box of -50..50), and how wide apart its eyes are.
const FACE: Record<Suit, { y: number; eyes: number; k: number }> = { H: { y: 2, eyes: 13, k: 1 }, D: { y: -2, eyes: 9, k: 0.85 }, S: { y: 10, eyes: 13, k: 1 }, C: { y: 9, eyes: 15, k: 0.9 } };

/** A suit mark with a face: two eyes, a smile, and a blush on each cheek. */
function Friend({ suit, x, y, size, ink, night = false }: { suit: Suit; x: number; y: number; size: number; ink: string; night?: boolean }) {
  const f = FACE[suit];
  // (Its features are dark on a light mark and light on a dark one: on a dark card the black suits are the light ones.)
  const red = suit === 'H' || suit === 'D' || night;
  const feature = suit === 'H' || suit === 'D' ? '#6e1836' : '#2b2547';
  return (
    <g transform={`translate(${x} ${y}) scale(${size / 100})`}>
      {SHAPE[suit]}
      <g transform={`translate(0 ${f.y}) scale(${f.k})`}>
        <circle cx={-f.eyes} cy="0" r="4.2" fill={red ? feature : '#fff'} />
        <circle cx={f.eyes} cy="0" r="4.2" fill={red ? feature : '#fff'} />
        <circle cx={-f.eyes + 1.4} cy="-1.4" r="1.4" fill={red ? '#fff' : ink} />
        <circle cx={f.eyes + 1.4} cy="-1.4" r="1.4" fill={red ? '#fff' : ink} />
        <path d="M-5 6Q0 11.5 5 6" fill="none" stroke={red ? feature : '#fff'} strokeWidth="2.4" strokeLinecap="round" />
        <circle cx={-f.eyes - 7} cy="7" r="4" fill={red ? '#ffd0de' : '#ff9cba'} opacity={red ? 0.75 : 0.8} />
        <circle cx={f.eyes + 7} cy="7" r="4" fill={red ? '#ffd0de' : '#ff9cba'} opacity={red ? 0.75 : 0.8} />
      </g>
    </g>
  );
}

/** Large print: a big rank, the suit beside it and again below. */
function Large({ suit, rank, colour, theme }: { suit: Suit; rank: number; colour: string; theme: Theme }) {
  return (
    <svg viewBox={`0 0 ${CARD_W} ${CARD_H}`} fill={colour} className={theme.dark}>
      <Paper fill={theme.paper} />
      <text x="25" y="45" textAnchor="middle" fontSize={theme.cute ? 44 : 50} fontWeight="700" fontFamily={theme.font} letterSpacing={rank === 10 ? -5 : 0}>
        {LABEL[rank]}
      </text>
      <Pip suit={suit} x={67} y={27} size={36} />
      {theme.cute ? <Friend suit={suit} x={45} y={89} size={58} ink={colour} night={!!theme.dark} /> : <Pip suit={suit} x={45} y={89} size={54} />}
    </svg>
  );
}

/** The Classic deck's inks, light and dark: in four colours, its diamonds and clubs as the filters in index.html print the pictures. */
export const CLASSIC_INK: SuitInks = { red: '#ff0000', black: '#000000', four: { D: '#ffb500', C: '#002070' } };
export const CLASSIC_NIGHT: SuitInks = { red: '#ff5d6c', black: '#f2f2f2', four: { D: '#ff920d', C: '#c1e1ff' } };

/** A deck of pictures in large print: a white card with the Classic deck's index figure and suit marks. */
function ClassicLarge({ suit, rank, night, four }: { suit: Suit; rank: number; night: boolean; four: boolean }) {
  const colour = suitInk(night ? CLASSIC_NIGHT : CLASSIC_INK, suit, four);
  const mark = (x: number, y: number, size: number) => <path d={CLASSIC_SUIT[suit]} fill={colour} transform={`translate(${x} ${y}) scale(${size / 1000})`} />;
  return (
    <svg viewBox={`0 0 ${CARD_W} ${CARD_H}`}>
      <rect x="0.5" y="0.5" width={CARD_W - 1} height={CARD_H - 1} rx="6" fill={night ? '#16181d' : 'white'} stroke={night ? '#4a4f5c' : 'black'} strokeWidth="0.6" />
      <path d={CLASSIC_FIGURE[rank]} fill="none" stroke={colour} strokeWidth="95" strokeLinecap="square" strokeMiterlimit="1.5" transform="translate(24 29) scale(0.04)" />
      {mark(67, 27, 36)}
      {mark(45, 89, 56)}
    </svg>
  );
}

/** The Cute deck's full face: the corner indices, and one big suit mark with a face (a court card's wears its headgear). */
function Cute({ suit, rank, colour, theme }: { suit: Suit; rank: number; colour: string; theme: Theme }) {
  return (
    <svg viewBox={`0 0 ${CARD_W} ${CARD_H}`} fill={colour} className={theme.dark}>
      <Paper fill={theme.paper} />
      <Index suit={suit} rank={rank} font={theme.font} />
      <g transform="rotate(180 45 63)">
        <Index suit={suit} rank={rank} font={theme.font} />
      </g>
      <Friend suit={suit} x={45} y={rank > 10 ? 70 : 64} size={rank > 10 ? 50 : 54} ink={colour} night={!!theme.dark} />
      {rank > 10 && (
        <g transform="translate(45 37) scale(1.7)" fill={GOLD} stroke={colour} strokeWidth="0.7" strokeLinejoin="round">
          {CROWN[rank]}
        </g>
      )}
    </svg>
  );
}

/**
 * The face of one card. `mini` picks the large-print rendition. A card belongs to its owner's deck, and is drawn as
 * they chose for everyone, or, in the middle, as you chose (yours or Big print) (`deck` and `night`: whoever draws the
 * card says which, client/prefs.ts `seenLook`, so that a change to your other settings does not draw every card on
 * the table again). `four`: in four colours (prefs.ts `fourColour`), passed down likewise.
 */
export const Face = memo(function Face({ suit, rank, mini, deck, night, four }: { suit: Suit; rank: number; mini: boolean; deck: Deck; night: boolean; four: boolean }) {
  // (A deck of pictures has no dark pictures: the light ones are turned inside out, and their colours turned back. In
  // four colours, a diamond's or a club's is recoloured too, by a filter in index.html; styles/cards.css says when.)
  const drawn = useSyncExternalStore(watchSheets, () => sheets.get(deck) === true);
  if (FILES.has(deck))
    return mini || !drawn ? (
      <ClassicLarge suit={suit} rank={rank} night={night} four={four} />
    ) : (
      <svg className={`art${night ? ' night' : ''}${four && (suit === 'D' || suit === 'C') ? ` four-${suit}` : ''}`}>
        <use href={`#${cardId(deck, suit, rank)}`} width="100%" height="100%" />
      </svg>
    );
  if (deck === 'pixel') return <Pixel suit={suit} rank={rank} mini={mini} ink={night ? PIXEL_NIGHT : PIXEL} four={four} />;
  const theme = (night ? NIGHT : THEMES)[deck === 'cute' ? 'cute' : 'modern'];
  const red = suit === 'H' || suit === 'D';
  const colour = suitInk(theme, suit, four);
  if (mini || deck === 'big') return <Large suit={suit} rank={rank} colour={colour} theme={theme} />;
  if (theme.cute) return <Cute suit={suit} rank={rank} colour={colour} theme={theme} />;
  return (
    <svg viewBox={`0 0 ${CARD_W} ${CARD_H}`} fill={colour} className={theme.dark}>
      <Paper fill={theme.paper} />
      <Index suit={suit} rank={rank} />
      <g transform="rotate(180 45 63)">
        <Index suit={suit} rank={rank} />
      </g>
      {rank === 1 ? (
        <Pip suit={suit} x={C} y={YM} size={44} />
      ) : rank > 10 ? (
        <Court suit={suit} rank={rank} colour={colour} red={red} tint={theme.tint?.[red ? 0 : 1]} />
      ) : (
        SPOTS[rank]!.map(([x, y], i) => <Pip key={i} suit={suit} x={x} y={y} size={18} flip={y > YM} />)
      )}
    </svg>
  );
});
