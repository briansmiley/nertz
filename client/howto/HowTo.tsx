// How to Play (SMI-443): one short page of the rules, a slip the ☰ menu leads to. EVERY WORD OF THE PAGE IS IN THIS
// FILE: the paragraphs below, and the line (or lines, one for each step) over each demo. A demo's cards are in
// lessons.ts; how a demo works is Demo.tsx. The words are Astra's draft (client/howto/drafts/astra/draft.md), with a
// demo where a picture showed a move.
import { Back } from '../Menu';
import { Demo } from './Demo';
import { A_KING, A_RUN, ONTO_WORK, THE_MIDDLE, THE_STOCK } from './lessons';

export function HowToSlip({ back }: { back: () => void }) {
  return (
    <section className="slip howto" aria-label="How to play">
      <header className="slip-head">
        <Back onClick={back} />
        <h3>How to play Nertz</h3>
      </header>
      <p>
        Everyone plays at once, each with their own deck. Race to empty your <strong>nertz pile</strong> of 13 cards and play as many cards as you can to the <strong>middle</strong>.
      </p>
      <img src="/howto/phone-layout.png" width={393} height={519} alt="Two shared piles in the middle. Below them are your four work piles, then your nertz pile with 13 cards left, stock and waste." />
      <p>Play the top card of your nertz pile, your waste or any work pile. Drag it to the pile you want. With Tap to play on in Settings, you can also tap the card, then the pile.</p>
      <p>The 7♥ on your nertz pile fits in two places.</p>

      <h4>Your work piles</h4>
      <p>
        Build <strong>down one, alternating red and black</strong>.
      </p>
      <Demo {...ONTO_WORK} steps={['Put the 7♥ on the black 8♠. It can’t go on the red 8♦.']} />
      <p>Move any face-up card to another work pile where it fits. The cards on top go with it. An empty pile takes any card or group. Uncover a face-down card and it turns up.</p>
      <Demo {...A_RUN} steps={['Move the 5♣ onto the 6♦. The 4♥ goes with it.', 'Now put the 9♠ from your nertz pile in the empty place.']} />

      <h4>The middle</h4>
      <p>
        Start a pile with an Ace on an open spot in the middle. Anyone can add to it, <strong>up one in the same suit</strong>, one card at a time.
      </p>
      <Demo {...THE_MIDDLE} steps={['Start a pile with the A♣.', 'Now put the 7♥ on the 6♥. The 6♦ is the right number but the wrong suit.']} />
      <p>If someone beats you to a pile, your card goes back.</p>
      <p>Whoever plays the King must drag the finished pile to the tray on the right before playing again.</p>
      <Demo {...A_KING} steps={['Put the K♥ on its pile, then drag the pile to the tray.']} />

      <h4>Stock and waste</h4>
      <p>
        Tap the <strong>stock</strong> to turn three cards onto the <strong>waste</strong>. When the stock runs out, tap its empty space to turn the waste back over.
      </p>
      <Demo {...THE_STOCK} steps={['Tap the stock.']} />

      <h4>Calling Nertz</h4>
      <p>
        When your nertz pile is empty, the <strong>NERTZ!</strong> button takes its place. Tap it to end the round, or keep playing until someone calls.
      </p>

      <h4>Scoring</h4>
      <ul>
        <li>
          <strong>+1</strong> for each of your cards in the middle, including those in the tray.
        </li>
        <li>
          <strong>−2</strong> for each card left in your nertz pile.
        </li>
      </ul>
      <p>Calling Nertz earns no bonus. Scores add up over rounds.</p>
    </section>
  );
}
