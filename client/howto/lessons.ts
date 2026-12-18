// The cards of each demo on the How to Play page (HowTo.tsx has the words), and when each of its steps is done.
// `setup` is your hand as a set-up code (shared/setups.ts, the `?setup=` of README "Trying things out"): piles
// separated by `.`, each a letter and its cards, top first. n the nertz pile, 1 to 4 the work piles from the left,
// w the waste, m the middle (each card the top of a pile built up from its Ace); `-` after a pile's cards: nothing
// under them. A card is a rank (A 2-9 T J Q K) and a suit (S H D C).
// `from` is how much of the table the demo shows: 'middle' (the felt and your hand), 'work' (your hand), or 'nertz'
// (only the row of your nertz pile, stock and waste).
// `done` has one test for each step the page gives the demo, in order.
import type { Lesson } from './Demo';

/** The 7♥ of your nertz pile onto the black 8♠ (which lies on the 9♦); the red 8♦ does not take it. */
export const ONTO_WORK: Lesson = { setup: 'n7H.18D.28S9D.35C.4JC', from: 'work', done: [(you) => you.nertz.length < 13] };

/** The 5♣ with the 4♥ on it onto the 6♦, which empties the first work pile; then the nertz pile's 9♠ into that place. */
export const A_RUN: Lesson = { setup: 'n9S.14H5C.26D.3TS.4JC', from: 'work', done: [(you) => you.work[0]!.cards.length === 0, (you) => you.nertz.length < 13] };

/** The A♣ of the fourth work pile starts a pile in the middle; then the nertz pile's 7♥ onto the 6♥ there (a 6♦ lies beside it). */
export const THE_MIDDLE: Lesson = {
  setup: 'n7H.18D.28S9D.35C.4AC.m6H6D',
  from: 'middle',
  done: [(_, game) => game.slots.filter(Boolean).length > 2, (_, game) => game.slots.some((pile) => pile?.cards.at(-1)?.rank === 7)],
};

/** The K♥ of your nertz pile onto the Q♥ in the middle, and the finished pile to the tray. */
export const A_KING: Lesson = { setup: 'nKH.19C.2JD.36S.47D.mQH', from: 'middle', done: [(_, game) => game.tray.length > 0] };

/** Three off the stock. (The work piles are empty, and out of the picture.) */
export const THE_STOCK: Lesson = { setup: 'n9S.1-.2-.3-.4-', from: 'nertz', done: [(you) => you.waste.length > 0] };
