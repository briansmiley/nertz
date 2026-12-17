// Your cards, to look at and choose: every back, lying in a loose spread as if dealt out, in the colour you choose for
// them (yours at every table: client/colours.ts; a bot's are only looked at in another); or (for your own cards) every
// deck of faces as a fanned hand, the other of the two named small beside the one shown. Opened over whatever is on
// screen from a card: the one beside a bot's in a table's lobby (whoever deals: that bot's), or the card that stands for
// your backs (`YourBacks`) beside your name there and in your settings at a table. Away from a table, your own
// are a page of their own instead, the decks page (`/decks`), which that card goes to: on the first page and in your settings.
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CARD_BACKS, type Back } from '../shared/protocol';
import { BackShelf } from './BackShelf';
import { BACKS, backOf } from './cards/Face';
import { useYourColour } from './colours';
import { useDismiss, useEscape, useModalFocus } from './dismiss';
import { FaceShelf, Night } from './FaceShelf';
import { goBack, showDecks } from './address';
import { Back as MenuBack, openCorner } from './Menu';
import { calm, setPrefs, usePrefs } from './prefs';

const PANELS = { backs: 'Backs', faces: 'Faces' } as const;
type Panel = keyof typeof PANELS;
/** How the two change places: a little past, and back (as a light spring). */
const SWAP = { duration: 400, easing: 'cubic-bezier(0.34, 1.2, 0.64, 1)' };

/**
 * `whose`: whose backs these are, when not your own (a bot's), named small under the title. `colour`: the colour the
 * backs are shown in (whoever's they are: theirs at the table), a bot's until another is looked at. `onColour`: the
 * colour is theirs to choose, `chosen` the one they have (null: none, their seat's). `faces`: your own cards
 * are being chosen, so the faces can be shown in place of the backs. `onBare`: whether these backs can go without their white edge.
 * `page`: the decks page, not a sheet over the screen (left by its back arrow, or the browser's: not by Escape).
 */
export function BackPicker({ title, whose, colour, chosen, onColour, bare, back, random, onPick, onRandom, onBare, onClose, faces, page }: { page?: boolean; faces?: boolean; title: string; whose?: string; colour: string; chosen?: number | null; onColour?: (colour: number | null) => void; bare: boolean; back: Back; random: string | null; onPick: (back: Back) => void; onRandom: (scope: string | null) => void; onBare?: (bare: boolean) => void; onClose: () => void }) {
  const theirs = Math.max(0, (BACKS as readonly string[]).indexOf(colour));
  const [looked, setLooked] = useState(theirs);
  const ink = onColour ? theirs : looked;
  const [panel, setPanel] = useState<Panel>('backs');
  const tabs = useRef<HTMLDivElement>(null);
  /** Where each of the two was, measured as one is pressed: from there each is slid (and sized) into its new place. */
  const were = useRef<Map<string, DOMRect> | null>(null);
  const show = (p: Panel) => {
    if (p === panel) return;
    were.current = new Map([...tabs.current!.children].map((el) => [(el as HTMLElement).dataset.panel!, el.getBoundingClientRect()]));
    setPanel(p);
  };
  useLayoutEffect(() => {
    const from = were.current;
    were.current = null;
    if (!from || calm()) return;
    for (const el of tabs.current!.children) {
      const [a, b] = [from.get((el as HTMLElement).dataset.panel!), el.getBoundingClientRect()];
      if (a) el.animate([{ transformOrigin: '0 0', transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})` }, { transformOrigin: '0 0', transform: 'none' }], SWAP);
    }
  }, [panel]);
  const prefs = usePrefs();
  /** The one shown first and large; the other after it, small, to be pressed. */
  const order: Panel[] = !faces ? ['backs'] : panel === 'backs' ? ['backs', 'faces'] : ['faces', 'backs'];
  const sheet = useRef<HTMLDivElement>(null);
  useEscape(onClose, !page);
  useModalFocus(sheet, !page);
  const showroom = (
    <div className="showroom">
      <header>
        <MenuBack onClick={onClose} />
        <div className="title">
          <h1>{title}</h1>
          {whose && <p>{whose}</p>}
        </div>
        {/* A back drawn by lot for a table, from all of them: up here, apart from how the backs are shown below. (From one kind only: the first card of that kind's spread.) */}
        <button type="button" className={`edge${random === 'all' ? ' on' : ''}`} aria-pressed={random === 'all'} data-tip="Any back at all, drawn by lot when a table's first round is dealt, and kept for that table" onClick={() => onRandom(random === 'all' ? null : 'all')}>
          <span className="lever" />
          Random back
        </button>
      </header>
      <section>
        <div className="heading">
          <div className="panels" role="tablist" ref={tabs}>
            {order.map((p) => (
              <button key={p} data-panel={p} type="button" role="tab" aria-selected={p === panel} className={p === panel ? 'on' : ''} onClick={() => show(p)}>
                {PANELS[p]}
              </button>
            ))}
          </div>
          {panel === 'backs' ? (
            <>
              {onBare && (
                <button type="button" className={`edge${bare ? '' : ' on'}`} aria-pressed={!bare} data-tip="Backs with a white edge round the pattern" onClick={() => onBare(!bare)}>
                  <span className="lever" />
                  Bordered
                </button>
              )}
              <Inks ink={ink} on={onColour ? (chosen ?? null) : ink} onInk={(i) => (onColour ? onColour(i === chosen ? null : i) : setLooked(i))} yours={!!onColour} />
            </>
          ) : (
            <>
              <button type="button" className={`edge${prefs.fourColour ? ' on' : ''}`} aria-pressed={prefs.fourColour} aria-label="Four colours" data-tip="Diamonds and clubs in colours of their own, on every card you see" onClick={() => setPrefs({ fourColour: !prefs.fourColour })}>
                <span className="lever" />
                <span>
                  <span className="suits" aria-hidden>
                    <span>F</span>
                    <span>o</span>
                    <span>u</span>
                    <span>r</span>
                  </span>{' '}
                  colours
                </span>
              </button>
              <Night />
            </>
          )}
        </div>
        {panel === 'backs' ? <BackShelf colour={BACKS[ink]!} bare={bare} back={back} random={random} onPick={onPick} onRandom={onRandom} /> : <FaceShelf />}
      </section>
    </div>
  );
  if (page) return <main className="decks-page">{showroom}</main>;
  // (Put straight into the page, not into the sheet it was opened from: the lobby's lies at a slight angle, and anything inside it would lie at that angle too and be placed by it, not by the window.)
  return createPortal(
    <div ref={sheet} className="picker" role="dialog" aria-modal="true" aria-label={whose ? `${whose}'s ${title.toLowerCase()}` : title}>
      {showroom}
    </div>,
    document.body,
  );
}

/** Every colour as a slice of one counter: what the colours are chosen from where there is no room for a row of them. */
const PIE = `conic-gradient(${BACKS.map((c, i) => `${c} ${(i / BACKS.length) * 360}deg ${((i + 1) / BACKS.length) * 360}deg`).join(', ')})`;

/**
 * The colour the backs are shown in (`ink`): a counter of each, the one chosen ringed (`on`). `yours`: it is your own
 * colour that is chosen, for every table, and the one you have pressed again is given up for your seat's. On a phone
 * they are behind one counter of all the colours (the one shown now in its middle), and come out under it when it is
 * pressed; put away again by choosing one, by pressing anywhere else, or by Escape.
 */
function Inks({ ink, on, onInk, yours }: { ink: number; on: number | null; onInk: (ink: number) => void; yours?: boolean }) {
  const [open, setOpen] = useState(false);
  const here = useRef<HTMLDivElement>(null);
  useDismiss(here, open, () => setOpen(false));
  return (
    <div ref={here} className={`inks${open ? ' open' : ''}`}>
      <button type="button" className="pie" aria-label={yours ? 'Choose your colour' : 'Show the backs in another colour'} aria-expanded={open} style={{ background: PIE, color: BACKS[ink] }} onClick={() => setOpen(!open)} />
      <div className="counters" role="radiogroup" aria-label={yours ? 'Your colour' : 'Show the backs in this colour'}>
        {BACKS.map((c, i) => (
          <button key={c} type="button" role="radio" aria-checked={i === on} aria-label={`Colour ${i + 1}`} data-tip={!yours ? undefined : i === on ? 'Your colour at every table. Press again for your seat\'s' : 'Your colour at every table'} className={i === on ? 'on' : ''} style={{ background: c }} onClick={() => (onInk(i), setOpen(false))} />
        ))}
      </div>
    </div>
  );
}
/** Your own backs (and faces): what is picked is yours, at every table. A sheet over a table, put away by `onClose`; without it, the decks page, whose back is the browser's. */
export function YourBackPicker({ onClose }: { onClose?: () => void }) {
  const prefs = usePrefs();
  const colour = useYourColour();
  return <BackPicker faces page={!onClose} title="Deck style" colour={colour} chosen={prefs.colour} onColour={(colour) => setPrefs({ colour })} bare={prefs.bare} back={prefs.back} random={prefs.random} onPick={(back) => setPrefs({ back, random: null })} onRandom={(random) => setPrefs({ random })} onBare={(bare) => setPrefs({ bare })} onClose={onClose ?? (() => goBack())} />;
}

/**
 * A dot of your colour; pressed, every colour, to choose yours without going to the page of your cards (`Prefs.colour`:
 * as on the decks page, and for every table). The one you chose is ticked, and pressed again given up for your seat's.
 * Over the card of your backs (`OwnBacks`).
 */
export function YourColour() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(root, open, () => setOpen(false));
  const chosen = usePrefs().colour;
  const yours = useYourColour();
  return (
    <span className="colour" ref={root}>
      <button type="button" className="dot" style={{ background: yours }} aria-expanded={open} aria-label="Change your colour" data-tip="Change your colour" onClick={() => setOpen(!open)} />
      {open && (
        <span className="free" role="radiogroup" aria-label="Your colour">
          {BACKS.map((c, i) => (
            <button key={c} type="button" role="radio" aria-checked={i === chosen} aria-label={i === chosen ? `Colour ${i + 1}: yours` : `Colour ${i + 1}`} className={i === chosen ? 'on' : ''} style={{ background: c }} onClick={() => (setPrefs({ colour: i === chosen ? null : i }), setOpen(false))} />
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * Your backs as a card (`YourBacks`), and the dot of your colour pinned over its lower corner: in your settings, on the
 * first page, and beside your name in a table's lobby. There the colour is yours to choose only before the first deal
 * (`colour`: `none` after it), and watching you have none (`still`: the dot in grey, not to be pressed).
 */
export function OwnBacks({ colour = 'choose', ...props }: { compact?: boolean; table?: boolean; colour?: 'choose' | 'still' | 'none' }) {
  return (
    <span className="ownbacks">
      <YourBacks {...props} />
      {colour === 'choose' && <YourColour />}
      {colour === 'still' && (
        <span className="colour">
          <button type="button" className="dot" disabled aria-label="No colour while watching" />
        </span>
      )}
    </span>
  );
}

/**
 * Your usual backs, in your colour, as a card to press: a picture of what you have (a question mark, for a back by lot) and, unless only
 * the card is wanted (`compact`), its name; pressed, the decks page to choose another (and any slip it was in put away),
 * or, at a table (`table`: the address is the table's), the sheet of them over it.
 */
export function YourBacks({ compact, table }: { compact?: boolean; table?: boolean }) {
  const prefs = usePrefs();
  const colour = useYourColour();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`mybacks${compact ? ' compact' : ''}`} aria-label="Choose your card backs" data-tip="Your card backs: change them" onClick={() => (table ? setOpen(true) : (openCorner(null), showDecks()))}>
        <span className="mini">
          <span {...backOf(colour, prefs.random ? null : prefs.back, prefs.bare, true)} />
        </span>
        {!compact && (
          <span className="what">
            <b>{prefs.random ? (prefs.random === 'all' ? 'Random back' : `Random: ${prefs.random}`) : CARD_BACKS[prefs.back]}</b>
            <small>Change</small>
          </span>
        )}
      </button>
      {open && <YourBackPicker onClose={() => setOpen(false)} />}
    </>
  );
}
