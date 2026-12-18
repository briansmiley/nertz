# Pictures for How to play Nertz

Open each link in a fresh window on the local game. The round is live. Use the same card faces and red backs throughout. Start each drag with the 7♥ still on the nertz pile. The bots have their Aces and red sevens buried or already on the felt to keep the middle clear for the shot.

## `shots/phone-layout.png`

<http://localhost:5173/?setup=4_n7H.18D.28S9D.35C.4AC.wJH4C3S_nKS7H7DASAC.m6H6D_nKS7H7DA_nKS7H7DA>

Phone upright (393×852). Crop full width from the top rim of the middle through the bottom of your hand. Leave out the other hands and the top bar. Nothing held or highlighted.

- On the felt, two piles from another deck, 6♦ on the left and 6♥ on the right.
- Across your work row, left to right, 8♦ alone, 9♦ with 8♠ on it, 5♣, A♣. Show the 0, 1, 2 and 3 backs behind these piles.
- Below, 7♥ on the nertz pile with the 13 showing, then the face-down stock and J♥ on the waste at the right. Leave the waste squared up.
- Label the felt “Middle” above the sixes. Put one bracket under all four work piles and centre “Work piles” below it. Set “Nertz pile”, “Stock” and “Waste” above their cards in the gap between rows. Use cream lettering. Keep the 13 clear.

Reshoot. The old `layout.png` puts everything in one desktop row and leaves out the middle.

## `shots/seven-on-eight.png`

<http://localhost:5173/?setup=4_n7H.18D.28S9D.35C.4AC.wJH4C3S_nKS7H7DASAC.m6H6D_nKS7H7DA_nKS7H7DA>

Wide (1100×760). Drag the 7♥ from the nertz pile by its centre. Hold it over the lower half of the 8♠ in the second work pile, with the game's gold outline around the 8♠. Keep the 9♦ and 8♠ corners readable above the 7♥. Leave the 8♦ on the left uncovered and unlit.

Crop to the first two work piles, from the single back behind the 9♦ through the bottom of the held 7♥. Exclude the nertz pile and third column. No added marks or labels.

Reshoot. The old `work-pile.png` shows only one change of colour and no choice between two eights.

## `shots/seven-on-six.png`

<http://localhost:5173/?setup=4_n7H.18D.28S9D.35C.4AC.wJH4C3S_nKS7H7DASAC.m6H6D_nKS7H7DA_nKS7H7DA>

Wide (1100×760). Drag the 7♥ from the nertz pile by its centre to the 6♥ on the felt. Hold it low and a little to the right over the 6♥, with the game's gold outline around the 6♥ and both heart symbols at top left readable. Keep the 6♦ to the left fully visible and unlit.

Crop to the two sixes and the whole held 7♥ with a narrow border of felt. Leave out the hands. No added marks or labels.

Reshoot. The old `middle.png` shows thirteen piles with no move in progress. The two red sixes show why the suit matters.

## As taken

All three were taken with `scripts/howto-shots/astra/shots.mjs` (`node scripts/howto-shots/astra/shots.mjs phone-layout`, and so on, run as in the repo's CLAUDE.md, "Checking by eye") at 2x. The link above opens the table as described, with no correction: the server and console report nothing, and the 6♦ lies left of the 6♥. The script reads the cards off the page at each shot and fails if a bot has put a card in the middle or any of yours has moved.

- `phone-layout.png` (786×1038) is cut from the top rim of the middle to the bottom of the window. It keeps "You 0" and **I'm stuck**, which sit between the nertz pile and the stock on a phone, and the edge of the tray at the right. Saved in 256 colours to stay under 600 kB.
- `seven-on-eight.png` (410×452): the 7♥ is held a little left of the pile and low on the 8♠, so it reads as held. The game draws its gold outline round the whole 8♠, over the held card.
- `seven-on-six.png` (472×378): the game shows a held card see-through while it is over the middle, and at hand size, larger than the piles there. So the 6♥ shows through the 7♥. It is held as far down and right as still lights the 6♥.
