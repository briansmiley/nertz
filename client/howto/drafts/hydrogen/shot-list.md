# Shot list (next)

Six pictures used by `draft.md`. (`shots/middle.png` and the spare `shots/nertz-called.png` are dropped.)

## 1. `shots/layout.png`

- **Existing picture:** Does not do the job. The current shot uses the wide desktop single-row layout, whereas most readers are on a phone where your hand sits in two rows.
- **Viewport & crop:** Phone upright (`393x852`, 2x). Crop from the bottom edge of the felt down to the bottom of the screen (full width `0..393`), keeping a small strip below the second row for labels.
- **What it must show:** Your two-row hand: four work piles across the top row (`6♦` with 0 face-down cards, `7♣` with 1 face-down, `2♣` with 2 face-down, `4♠` with 3 face-down), and below them the nertz pile (`A♠` face up with the `13` badge) on the left, the stock (face down) and waste (`J♥` face up) on the right. Hide `You 0` and the `I'm stuck` pill so the bottom row is uncluttered.
- **Labels drawn over it:** In `#f4eedc` (same font as the game UI): a bracket above or below the four work piles labelled `Work piles`, `Nertz pile` below the nertz pile, `Stock` below the stock, and `Waste` below the waste.
- **Setup link & gesture:** `?setup=4_nAS.16D.27C.32C.44S.wJH_` (opens directly into play; shoot at once before bots move, with no card held).

## 2. `shots/work-pile.png`

- **Existing picture:** Does not do the job. The current shot moves a single red 6 onto a single black 7 and leaves an empty work slot behind, which fails to show a fanned alternating-colour run.
- **Viewport & crop:** Phone upright (`393x852`, 2x). Crop to your two-row hand (`0..393` horizontally, from just above the work piles down to the bottom of the nertz pile and stock/waste row).
- **What it must show:** Work pile 2 fanned down three cards deep over 1 face-down card: `10♣` (oldest face-up), `9♦`, `8♠` (newest face-up). Work pile 1 shows `K♠` (0 face-down); work pile 3 shows `Q♥` (2 face-down); work pile 4 shows `5♣` (3 face-down). The nertz pile shows its card back underneath (because its top card is in hand) with the `13` badge, and the `7♥` is held mid-drag with its target outline or landing area visible on `8♠`.
- **Labels drawn over it:** None.
- **Setup link & gesture:** `?setup=4_n7H.1KS.28S9DTC.3QH.45C.wJH_`. Press and hold `7♥` on the nertz pile, then drag it up and slightly right until it sits just short of (below-left of) the `8♠` on work pile 2, leaving `8♠` and the fanned `10♣ / 9♦ / 8♠` run readable.

## 3. `shots/ace.png`

- **Existing picture:** Does not fully do the job. The current shot is desktop wide over a completely empty felt; because `middle.png` is retired, this shot now carries both "shared piles on the felt" and "starting a new pile with an Ace".
- **Viewport & crop:** Phone upright (`393x852`, 2x). Crop from just above the felt's top walnut rim down through your two-row hand (full width `0..393`), excluding the top bar and opponent rows above the felt.
- **What it must show:** Four existing piles spread on the felt (`4♥`, `2♣`, `6♦`, `3♠`), plus `A♠` carried from your nertz pile (which shows its card back while `A♠` is in hand) into an open patch of felt. The held `A♠` must show its gold outline ring and gold tick beneath it indicating a valid open spot.
- **Labels drawn over it:** None.
- **Setup link & gesture:** `?setup=4_nAS.17D.29C.3KH.45S.w2S.m4H_m2C_m6D_m3S`. Press and hold `A♠` on your nertz pile and drag it onto open felt clear of the four existing piles until the gold ring and gold tick appear.

## 4. `shots/finished.png`

- **Existing picture:** None (new picture).
- **Viewport & crop:** Phone upright (`393x852`, 2x). Crop from just above the felt's top walnut rim down through the top row of your work piles (`0..393` horizontally, stopping below the work piles and tray), keeping the right edge in frame.
- **What it must show:** Your newly finished `K♠` pile on the felt being dragged toward the tray at the right edge beside the work piles, with three finished piles already in the tray (so the tray is slid out, lit up, and its three piles are fanned/scattered inside it).
- **Labels drawn over it:** None.
- **Setup link & gesture:** `?screen=finished&tray=3`. Press and hold the glowing `K♠` pile on the felt and drag it halfway down-right toward the tray on the right edge so both the `K♠` pile in hand and the lit, slid-out tray are clearly visible.

## 5. `shots/nertz.png`

- **Existing picture:** Already does the job. The yellow **NERTZ!** button in the nertz pile's slot, the adjacent cards, `You 0`, and `I'm stuck` are large and legible even on a phone. (Optional: reshoot in phone upright `393x852`, cropped to your two-row hand, if you want the layout to match `shots/layout.png`.)
- **Viewport & crop:** If kept, existing desktop crop (`1100x760`, 2x, cropped to `130..910, 522..750`). If reshot for phone consistency: `393x852`, 2x, cropped to your two-row hand.
- **What it must show:** The yellow **NERTZ!** button in the empty nertz pile's spot, alongside your four work piles (`7♠`, `10♠`, `Q♣`, `6♣`), stock, empty waste outline, `You 0`, and `I'm stuck`.
- **Labels drawn over it:** None.
- **Setup link & gesture:** `?setup=4_n-.17S.2TS.3QC.46C_` (no gesture; opens with your nertz pile empty and bots still holding 13 cards so the round stays open).

## 6. `shots/score-sheet.png`

- **Existing picture:** Already does the job. The round 1 sheet card is crisp, reads cleanly on a phone screen, and shows `+28  −26  +2` plus the gold `0` badge for emptying the nertz pile.
- **Viewport & crop:** Keep existing (`1100x760`, 2x, cropped to the sheet pad `246..854, 52..474`).
- **What it must show:** Round 1 score sheet with four players (`Bot Ada`, `You`, `Bot Bix`, `Bot Cleo`), round points (`+27`, `+2`, `0`, `−4`), card counts (`+28`, `−26`, etc.), totals, and `Next round` button.
- **Labels drawn over it:** None.
- **Setup link & gesture:** `?screen=sheet&seated=4` (no gesture; wait for the post-round animation to settle onto the score sheet).

## As shot

Taken by `scripts/howto-shots/hydrogen/shots.mjs` (how to run it is at its top) from a `TESTING=1` server: phone upright
`393x852`, 2x, touch (a card is carried by a finger, so it rides above it as on a phone). Every link above opened the
table it describes, with nothing bad reported in the console or the server's log, so none was changed. The script reads
the cards off the page before each shot and fails if they are not the ones named.

| File | Link used | Differs from the above |
| --- | --- | --- |
| `shots/layout.png` | `?setup=4_nAS.16D.27C.32C.44S.wJH_` | On a phone the second row reaches the bottom of the screen, so there is no strip under it: the picture is the screen from under the felt (`y 522..852`) with 34 px added below for `Nertz pile`, `Stock`, `Waste`. `Work piles` and its bracket stand under the work piles, in the gap between the rows. |
| `shots/work-pile.png` | `?setup=4_n7H.1KS.28S9DTC.3QH.45C.wJH_` | Nothing. The 8♠ is outlined in gold as where the 7♥ would go; the 7♥ overlaps a corner of the nertz pile's back. |
| `shots/ace.png` | `?setup=4_nAS.17D.29C.3KH.45S.w2S.m4H_m2C_m6D_m3S` | The piles lie in the order 3♠ 2♣ 4♥ 6♦. While an Ace is carried the felt also shows dashed outlines (its edge, and round each pile: where the Ace cannot go). The Ace is shown at the middle's small size inside its gold ring. |
| `shots/finished.png` | `?screen=finished&tray=3` | The pile is held between the felt and the tray: the tray has slid out and is outlined in gold. It glows brighter only once the pile is over it, where the pile is lost among the three already there. Slid out, the tray covers your fourth work pile, and its right side is off the screen. The table has two players. Cropped to `y 281..734`. |
| `shots/nertz.png` | `?setup=4_n-.17S.2TS.3QC.46C_` | Reshot on the phone (`y 524..852`) to match the others; replaces the desktop one. |
| `shots/score-sheet.png` | `?screen=sheet&seated=4` | Kept as it was. |
