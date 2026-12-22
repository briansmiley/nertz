// What draws over what, bottom to top: every stacking level the game uses, for the cards (layout.ts, level.ts) and,
// as `--z-<name>` on :root (`writeLayers`), for the stylesheets. A small offset among one component's own parts is
// not a layer and stays a number where it is (layers.test.ts lets it).
export const LAYERS = {
  /**
   * Everyone else's hands, each in a band of 200 (layout.ts). This and the other layers cards lie in (`middle`, `tray`,
   * `own`, `trayOut`) stay multiples of 200: level.ts reads a card's place in its pile off the remainder.
   */
  hands: 1000,
  /** The middle's piles. */
  middle: 5000,
  /** The tray's piles in place. */
  tray: 5200,
  /** Someone else's cards in the air (level.ts): over the middle and everyone else's hands, under your own. */
  theirDeck: 6000,
  theirFlying: 6060,
  theirHand: 6260,
  /** Someone else's count, and what can be done to them under their name: over their cards, under your hand. */
  theirMarks: 6390,
  /** Your own hand: over the middle, so what of it reaches onto the felt (the group counted off the stock) covers a pile at your edge of it. */
  own: 6400,
  /** The tray slid out over your hand, and its piles. */
  trayOut: 8000,
  /** On the table's cards: a finished pile's mark, the counts, "I'm stuck". */
  marks: 9000,
  /** The slid-out tray's lit rail while a finished pile is carried. */
  ring: 9500,
  /** The nertz call. */
  call: 9600,
  /** Your cards and the table's in the air, from the deck or on their way: over every card lying in its place. */
  flying: 10000,
  /** The held card's grace countdown. */
  grace: 18000,
  /** "NERTZ!" across the caller's hand. */
  shout: 19000,
  /** Start, "1, 2, 3" and the word: under a card in your hand. */
  opening: 19500,
  /** The end of the round: the sorted piles' blocks, their labels, the wash's canvas over them, the skip button and the stamp again. */
  heapBlock: 19998,
  heap: 19999,
  wash: 20000,
  skip: 20001,
  restamp: 20002,
  /** The tray's piles out on the wash. */
  washTray: 20100,
  /** A card in your hand. */
  held: 30000,
  /** Where the Ace in your hand would start its pile: over the Ace. */
  landing: 31000,
  /** The round's clock: it belongs to the table, under the sheet. */
  clock: 39000,
  /** The score sheet, the paused card and "Ann got Nertz!" (of these, the later in the page lies over). */
  sheet: 40000,
  /** The corner buttons, the chat and the ping. */
  corner: 45000,
  /** A corner's slip open, a name's row of icons, or feedback being written: over the chat. */
  slip: 45001,
  /** The card-back picker, opened from the slips; someone's page, laid over the table from their name. */
  picker: 48000,
  /** A question asked over the menu and everything it opens. */
  asked: 49000,
  /** The connection banner, and the spectating notice. */
  banner: 50000,
  /** A tooltip: there only while pointed at, over everything. */
  tooltip: 50001,
} as const;

/** A hand's own levels over its piles, from where the hand lies (layout.ts). */
export const IN_HAND = {
  /** A group being counted off the stock: never level with the stock's top card. */
  counting: 100,
  /** A work pile being looked at: over the rest of your hand, under anything in the air. */
  peek: 1000,
} as const;

/** The custom property a layer is in the stylesheets: `theirMarks` is `--z-their-marks`. */
export const cssName = (layer: string): string => `--z-${layer.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export function writeLayers(root: HTMLElement = document.documentElement): void {
  for (const [layer, z] of Object.entries(LAYERS)) root.style.setProperty(cssName(layer), String(z));
}
