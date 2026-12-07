# Shot list

No placeholders: every picture in draft.md has a screenshot. All were taken from origin/staging (893f09b) at a
1100x760 desktop window, 2x, and cropped. `scripts/howto-shots/shots.mjs` retakes them (run as in the repo's CLAUDE.md,
"Checking by eye"; it writes full-window `raw-*.png` files to /var/tmp/nertz-howto-scratch, and four of the crops
were cut from those with ffmpeg).

| File | What it shows | How it was set up |
| --- | --- | --- |
| `shots/layout.png` | Your cards, labelled: nertz pile (A♠, 13), four work piles (6♦, 7♣, 2♣, 4♠ with 0/1/2/3 face-down), stock, waste (J♥) | `?screen=paused&seated=4`, Resume, one draw. The labels and bracket are drawn over the page by the script. "You 0" and "I'm stuck" are hidden in this one shot to make room for the labels. |
| `shots/work-pile.png` | 6♦ held mid-drag over the 7♣ work pile | Same table, mouse held down. |
| `shots/ace.png` | A♠ carried over the empty felt, with the gold ring and tick that show where it will land | Same table, mouse held down. The nertz pile shows a card back while its top card is in hand. |
| `shots/middle.png` | Thirteen piles in the middle, part-way through a round | `?screen=paused&busy&seated=4`, Resume. Felt only. |
| `shots/nertz.png` | The NERTZ! button in the nertz pile's place | `?deal=out` with a second player joined; both Aces played to the middle. |
| `shots/score-sheet.png` | Score sheet after round 1, four players | `?screen=sheet&seated=4` |
| `shots/nertz-called.png` | Spare, not used in the draft: "You got Nertz!" across the felt and the NERTZ! stamp on your hand | Same `?deal=out` table, after pressing NERTZ!. |

## Worth reshooting by hand, if you want better than these

- **Work pile move with a longer pile.** The current shot is one red card going onto a single black card. A pile already
  fanned two or three deep (say 9♦, 8♠ showing, with 7♥ in hand coming from the waste or nertz pile) would show
  "down, alternating colours" in one look. Needs a real hand played a few moves in; no set-up link deals it.
  Landscape crop of the work piles only, card held just short of the pile so the 8's corner still shows.
- **Phone versions.** Everything here is the desktop layout, where your cards sit in one row. On a phone in portrait the
  work piles are a row above the nertz pile, stock and waste. If the page is mostly read on phones, reshoot
  `layout.png` in portrait (390 wide) with the labels placed for that layout.
- **Finished pile and tray.** No picture of this yet. `?screen=finished&tray=3` opens with your King just placed and
  three piles already in the tray; shoot the glowing pile and the tray at the right edge in one landscape crop.
