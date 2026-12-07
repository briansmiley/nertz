---
name: card-back
description: Make a new card back for nertz from a picture (the owner's art, Midjourney, a public-domain scan), or redo one. Use when asked for a card back, cardback, "turn this into a back", or to add a back to the game.
---

# Making a card back

Every back is **one colour**: a white motif on a transparent background, which the game lays over each player's colour
(`backOf` in `client/cards/Face.tsx`). Nothing else is allowed (coloured originals live unused in `art/colour-backs/`).

## The look
- **The motif is white and the ground is the colour.** Most of the card should read as the player's colour, with the
  motif in white over it. If the white covers most of the card, it reads as a white card. Compare it with
  `public/cards/backs/birch.png`, `acanthus.png` and `tarot-eye-tint.png`.
- **Crisp, not soft:** threshold the picture into hard white and nothing. Soft greys print as a washed tint.
- **5:7, 360×504, grey+alpha PNG** (`ya8`). Crop a little inside the motif so it runs off the card's edges, and let the
  card's own white edge frame it. Crop out stray marks at the edges (walls, borders, a scan's margin).
- Detail under about 2 px at 360 wide is lost. The smallest card shows the picture enlarged (`file(n)` below), so
  check that it still reads there.

## Making it
`.claude/skills/card-back/mask.sh <source> <out.png> <solid|inverse|woodcut> [crop=w:h:x:y]`. Its header explains each style
and the threshold settings. For a silhouette on a light sky, try all three:
- `solid`: the dark shape in white.
- `inverse`: the light areas in white, with the shape left in colour.
- `woodcut`: the dark areas' texture cut in white, with a white keyline round the light areas.
Make a few, lay each over two or three player colours (`ffmpeg … overlay`), look at them, then show the owner the
candidates side by side before adding one. Masks from other tools are fine too, as long as the result follows the look above.

## Adding it to the game
1. `public/cards/backs/<name>.png`. If you change an existing file, raise `ART` in `client/cards/Face.tsx`.
2. `shared/protocol.ts`: name it in `CARD_BACKS` (under the picture backs) and in a `BACK_GROUPS` group.
3. `client/cards/backArt.ts`: `<name>: file(z)` in `BACK_ART`. `z` is how much it is enlarged on a small card: 1 if the
   whole card reads, about 1.2 to 1.5 to fill the card with the motif.
4. `client/cards/CREDITS.md`: where it is from and its licence (or "made by the owner").
5. Check it in the gallery (`/?decks`), on your own piles and on a small opponent's pile, on a phone and a desktop.
