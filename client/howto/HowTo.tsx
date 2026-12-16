// How to Play (SMI-443), a draft to try: one short page of the rules, a slip the ☰ menu leads to, its pictures small
// tables to make the one move on (Demo.tsx). The words are client/howto/draft.md's, less what a picture now shows.
import { Back } from '../Menu';
import { Demo, type Lesson } from './Demo';

// Each picture's cards as a set-up code (shared/setups.ts): n the nertz pile, 1 to 4 the work piles, m the middle.
const ONTO_WORK: Lesson = { say: 'Put the 6 from your nertz pile on the black 7.', setup: 'n6H.17S.2JD.34C.49D', middle: false, done: (you) => you.nertz.length < 13 };
const A_RUN: Lesson = { say: 'Move the 5 and the 4 together onto the 6.', setup: 'n9S.14H5C.26D.3TS.4JC', middle: false, done: (you) => you.work.some((pile) => pile.cards.length > 2) };
const AN_ACE: Lesson = { say: 'Put the Ace in the middle.', setup: 'nAS.19C.2JD.36S.4QH.m3H5D', middle: true, done: (_, game) => game.slots.filter(Boolean).length > 2 };
const A_KING: Lesson = { say: 'Put the King on its pile. Then carry the pile to the tray.', setup: 'nKH.19C.2JD.36S.47D.mQH', middle: true, done: (_, game) => game.tray.length > 0 };
const THE_STOCK: Lesson = { say: 'Tap the stock to turn three cards.', setup: 'n9S.17C.2JD.34S.4QH', middle: false, done: (you) => you.waste.length > 0 };

export function HowToSlip({ back }: { back: () => void }) {
  return (
    <section className="slip howto" aria-label="How to play">
      <header className="slip-head">
        <Back onClick={back} />
        <h3>How to play</h3>
      </header>
      <p>Nertz is a race for 2 to 10 players. Everyone has their own deck and plays their own solitaire, all at once. The piles in the middle are shared.</p>
      <p>Empty your nertz pile before anyone else empties theirs, and get as many of your cards as you can into the middle.</p>

      <h4>Your cards</h4>
      <p>A nertz pile of 13, its top card face up. Four work piles. The stock, face down, and beside it the waste.</p>
      <p>Drag a card to the pile you want it on. A card that does not fit goes back.</p>
      <Demo {...ONTO_WORK} />
      <p>Work piles build down in alternating colours. An empty one takes any card.</p>
      <Demo {...A_RUN} />

      <h4>The middle</h4>
      <p>Piles in the middle build up in one suit, from Ace to King. An Ace starts a pile anywhere there is room.</p>
      <Demo {...AN_ACE} />
      <p>Anyone can play on any pile. If two go for the same one, the first card to land stays.</p>
      <p>A King finishes its pile. Until you have put it in the tray you can do nothing else but call Nertz.</p>
      <Demo {...A_KING} />

      <h4>Stock and waste</h4>
      <p>Only the top card of the waste can be played. When the stock runs out, tap its place to turn the waste back over.</p>
      <Demo {...THE_STOCK} />

      <h4>If you are stuck</h4>
      <p>Press I'm stuck. Once everyone has, each waste goes back on its stock and the top stock card goes to the bottom, so the cards come up in different threes.</p>

      <h4>Calling Nertz</h4>
      <p>When your nertz pile is empty, a Nertz! button takes its place. Press it to end the round. You may play on first, but someone else may call before you do.</p>

      <h4>Scoring</h4>
      <p>1 point for each of your cards in the middle or the tray. Minus 2 for each card left in your nertz pile. No bonus for calling.</p>
    </section>
  );
}
