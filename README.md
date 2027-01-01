# Nertz

Real-time multiplayer [Nertz](https://en.wikipedia.org/wiki/Nertz) for 2 to 10 friends in the browser. Everybody plays their own
solitaire at the same time and races to play onto shared piles in the middle. One person starts a table, sends the link, and
everyone else joins from it. One small Node process runs every table; accounts (sign-in is optional) and what has to outlive the process are kept on disk, most of it in one SQLite file.

Deployed to Fly.io from this repo on every push to `staging` and to `main`: see [Hosting](#hosting).

## Run the two-window demo

Needs Node 22.13 or newer (developed on Node 24).

```sh
npm install
npm run dev
```

Then open **http://localhost:5173** in two browser windows (two tabs of the same browser are fine):

1. Window 1: type a name, press **New Table**. The server picks the table code; you land in the lobby with an
   invite link like `http://localhost:5173/?room=ABCD`.
2. Window 2: paste the invite link (or open the home page and type the code, or pick the table under **Tables**), type a different name, press **Join table**.
   By the link, **Join table ABCD** is the form's one big button (**Start or join another table** brings back New Table and the code).
   A code that no table has is refused with a message; it never opens a new table.
3. Window 1: press **Deal the first round**. The cards are dealt and the table waits.
4. Window 1: press **Start** (or Space). "1, 2, 3, NERTZ!" and everyone plays. Click the stock (or press Space) to
   draw: three cards come off it one at a time and turn up together.

On your own? In the lobby press **Add bot** and deal: one person and one bot make a round (see [Bots](#bots)).

`npm run dev` runs the game server on port 8787 and Vite on 5173 (Vite proxies `/ws` to the server). Each window is its own
player because identity lives in `sessionStorage`. Reloading a window keeps its seat and hand. Use a new window or tab for a
second player, not "Duplicate tab": a duplicate copies the identity, takes over the seat, and the original tab is told so.

Trying things out, locally and on [previews](#previews) (wherever the server has `TESTING=1`, or any `NODE_ENV` but
`production`; on staging too, never on production):

- **Shift+D** replays the deal in this window; **Shift+N**, for whoever deals, has a bot go out now.
- **Shift+F** freezes the table's time, and again lets it go; **Shift+S** slows it, ½, ¼, ⅛ and round to full speed
  (the menu has both as buttons, with a slider from ⅛× to 3×). Bots, draws, the deal and the round's clock all go by
  it, in every window at the table, and the clock says so under its time; frozen, the people there may still play.
- **Shift+B** outlines, round each bot's cards, what it has seen: green, the card it is about to move; red, each card of
  a move it looked at and is overlooking. Shift+B again puts them away.
- `?screen=<name>` in the address: the page opens a new table, with you as "You", straight into that screen (or, at
  home, a name and **New Table** do), with bots seated beside you (`&seated=5`: five at the table in all; two if not said) and, with `&long`, the bots' names as long
  as a name may be. The table is dealt the same every time. The screens are those a set-up code (`?setup=`, below)
  cannot say; the cards of a round in play are a code's:
  - `sheet`: the score sheet after round 1; `later`: after round 3, each round its own (‹ › on the sheet): other
    points, another time, and another bot gone out where there are several.
  - `stalemate`: the score sheet after a round that everyone agreed to end.
  - `paused`: a round in play, paused by you. `&busy`: the middle is already full of everyone's piles, with a few
    finished in the tray (`?screen=paused&busy&seated=5`); the same for `feedback` and `settings`.
  - `seats`: round 2 dealt, waiting for Start, with the seats sheet open.
  - `full`: the lobby with every seat taken.
  - `feedback`, `settings`: a round in play with that slip of the menu open.
  - `scores`: round 4 in play with the score sheet of the three before it open over it (`&busy` too).
  - `dealt`: a round ends, and its host (Sam, as with `&away`) deals the next while its end plays out: the button to go
    on to the deal, there and on the sheet.
  - `&watch` with any of these but `finished`, `jam`, `stuck` and `held`: you get up from the table first and watch it, with
    the bots at it (`seated` of them): the line along the foot that says you are watching, and its Take a seat or Join the
    queue (`?screen=paused&watch&seated=10`: a round in play at a full table; `paused` is in play, not paused, without you).
  - `&away` with `full` or a sheet (`sheet`, `later`, `stalemate`): the table is then someone else's, Sam's, who sits at
    it and is away, so it waits for its host (`?screen=full&away`, `?screen=sheet&away&seated=5`; on a sheet
    with three or more seated, one bot that played the round is now a person who is away too); after a minute it is
    yours again, as it would be anyone's who was first at it and here.
- `/dev/as/<handle>`: signs the window in as a made-up account (server/seed.ts) and goes home, or to `?to=<path>`:
  `/dev/as/main?to=/u/main/following` is Main's Following list, signed in as Main (`/followers`, who follows Main;
  `/real`, a real game to write down, as Log a real game on Main's page opens; `/games`, all Main's real games). With
  `&real=12`, twelve rounds of it are written already, unless there is one being written
  (`/dev/as/main?to=/u/main/real&real=12`). Main
  follows 21 of the others and 14 follow Main, not all of them followed back; they have pictures or not, pages private or not (`jen`, `anastasia`, `wren`), names short and as long as
  a name can be (`bartholomew`, `maximiliano`), and one none. Main, Rosie and nine others have some months of rounds behind them, and real games with guests in them,
  up to today, for anything about records (played beforehand by scripts/seed-rounds.ts). To look at anything of accounts (pages, following,
  pictures, names at a table), sign in as one. On staging and previews they are there already (staging makes them at
  each boot, and a preview copies staging), and only they can be signed in as; locally, `npm run seed` makes them in
  `data/` (again, afresh, any time), and anyone there can be. Never on production. Each also signs in on the ordinary
  sign-in screen (email, then Use a password) as `<handle>@seed.test` with the password `seed` (shorter than anyone may set, so no real
  account has it): `main@seed.test` is Main, as in the Home Screen app, which has no address bar to type `/dev/as/` in.
- `?setup=<code>` in the address: like `?screen=`, the page opens a new table, with bots seated, and the round in play
  at once, laid out as the code says, so a table can be shared as a link. `?setup=10_nA`: ten at the table, every
  nertz pile topped by its four Aces (40 Aces to go down). The code:
  - parts separated by `_`: first, if a number, how many sit at the table (2 to 10; if not said, one per hand given,
    at least two), with a letter after it for how fast the bots play (`s` Slow if none, `m` Medium, `f` Fast, `x`
    Faster: `10f_nA`); then the hands, in seat order, yours first. One hand alone is everyone's; with several, each its
    own, and a hand left empty or not given is dealt as usual (`3_nA_`: three at the table, only yours set up).
  - a hand is its piles separated by `.`, each a letter and its cards, top first: `n` the nertz pile, `1`-`4` the work
    piles, from the one beside the nertz pile out (so from the right, unless **Nertz on left** is on), `w` the waste,
    `s` the stock, `m` the middle (each card the top of a pile of that deck's from its Ace: `m5H` puts A♥-5♥ down).
  - a card is a rank (`A`, `2`-`9`, `T` or `10`, `J`, `Q`, `K`) and a suit (`S`, `H`, `D`, `C`); a rank alone
    is all four suits (`A` = `ASAHADAC`; `A*` works too).
  - under the cards named, as many of the deal's own lie as would have been dealt there (face down, on a work pile);
    `-` after the cards, none: `nADAC-` is a nertz pile of just two Aces, `n-` an empty one. A work pile's cards must
    go down a rank at a time in alternate colours (`1QHKS`). The stock takes every card left, under any it names.
  - anything not named is dealt as usual from the rest of that deck (the same every time). A bad code (a card named
    twice in one deck, a card that isn't one) is said why in the console and the server's log, and the table is dealt
    as usual. Example: `?setup=3_nADAC-.1QHKS.w2S3S.m5H_n-` (yours: two Aces left, a K♠ with the Q♥ on it, the 2♠
    and 3♠ on your waste, your hearts up to the 5 in the middle; the second seat's nertz pile empty).
  - a part that is a word says something of the whole table. With any hands, or none: `out`, a bot goes out a moment
    after play opens (the "got Nertz!" banner, the end of the round played out on the table, then the sheet:
    `?setup=out`); `long`, the bots' names are as long as a name may be (`?setup=3_long_out`); `left`,
    every other bot has its nertz pile on the left, as with **Nertz on left** (`?setup=4_left`). In place of hands, one
    of:
    - `busy`: the middle is already full of everyone's piles, with a few finished in the tray, so with `out` the end
      of the round has a real wash to sort (`?setup=5_busy_out`).
    - `finished`: you have just put the King on a pile of your spades, to carry to the tray; a number after it puts
      that many finished piles in the tray already (`?setup=finished3`; none if not said).
    - `jam`: nobody can move but you, once: the A♠ on your nertz pile. The bots have said they are stuck; put the Ace
      down and say so too, and the round ends jammed (Stalemate on the sheet). `?setup=jam`.
    - `stuck`: nobody can move, and the bots have said so. Say so too: the stocks are turned over, and your next draw
      turns up your A♠, so play goes on. `?setup=3_stuck`.
    - `held`: as `stuck`, but you say so by picking a card up, within a second: the reshuffle waits for you to let it
      go. `?setup=4_held`.
- `&nertzleft` with either of these turns on **Nertz on left** in your settings (`?setup=4f&nertzleft`); untick it
  there to have it off again. Signed in, it is saved to your account, as if you had ticked it.
- `/decks`: your deck style (backs and faces), a page of its own; the card beside your name on the home page goes there.

Controls:

| Do this | To |
| --- | --- |
| Drag a card (or a run from a work pile) onto the exact pile it fits | move it there. Anywhere else, it goes back. A mouse has the card as soon as it is pressed, by a point low down the middle of it, wherever it was grabbed (`HELD_AT` in `client/hand.ts`; `TAKE_MS`: how long it takes to come there) |
| ...or tap or click it, then the pile (with **Tap to play** on in your settings) | the same, without carrying it |
| Let an Ace go anywhere over the felt in the middle | start a centre pile at the nearest free place (its outline shows where) |
| Drag a finished pile (one you put the King on) to the tray, bottom right (or tap or click it, then the tray, with **Tap to play** on) | clear it and free its place. Until you have, you can do nothing else but call Nertz |
| **Start**, or Space or Enter (the dealer, once the cards are dealt) | count "1, 2, 3, NERTZ!" and open play |
| Click the empty stock | turn the waste back over into the stock |
| Click the stock, or press Space | draw a group of three: they come off one at a time, a sixth of a second apart, and turn up together |
| Take the card on your waste while a group is being dealt onto it | call the draw off: the group goes back on the stock, and the card is in your hand |
| **I'm stuck** | vote to reshuffle (see rules) |
| **NERTZ!** (appears in your nertz pile's place once it is empty) | end the round |
| The menu (☰) bottom left | **Mute**, the speaker beside Sound in its settings; during a round what can be done to the table: **Pause** (or P; then **Resume game**: anyone in the round, or whoever deals), **End round** (the vote, with its tally), **Stand up** (from Start, for now; before it, to watch: see table management), **Restart round** (whoever deals: the round is dealt over from the start, nothing of it scored) and **Leave table**, the last two asking again before they do it; **Settings** (volume, and under it your cards, other players' cards and voice chat each on their own); and **Feedback** (a bug or an idea: a few words and, if you like, up to four screenshots, picked with the picture beside Send (then under it, after those there are) or dropped or pasted onto the slip; Tab from the words goes to Send) |
| Press M (or the key you set under Hotkeys in the settings) | mute or unmute. While the sound is off a small amber speaker sits at the end of the chat bar, top left: press it to turn the sound back on |

There is no auto-play and no "throw it at the middle": a card lands only where it is released, and only if it fits there.
Nothing shows where a card in hand may go until it is near a pile that takes it: then that pile is outlined, and that
is where it lands if you let go. (A card let go a little off a pile still lands on it: within about the width of a card
of the middle under a finger, 0.3 of that with a mouse (`MOUSE_REACH` in `client/hand.ts`), unless it is an Ace over the felt. Under a finger the card rises clear of the fingertip as it is carried off, and on a phone comes to one size
on the way, upright or on its side, whatever size the hand's cards are.) What counts is
where the pointer is when you let go; only if the pointer is over no pile at all does the centre of the card you grabbed
decide, and failing both, the pile that lies mostly under the card (at a big table a card of your hand is twice the size
of a pile in the middle). Each pile's drop area is the pile plus a small margin (a whole column, for a work pile),
neighbouring areas never touch, and a card let go between two piles, neither of them mostly under it, goes to the
nearer one that takes it if that is within reach, and otherwise back where it came from. The pile it was taken from
counts as one of those piles (but for an Ace over the felt): a card let go over it, or nearer it than any pile that takes it, goes back, never onto a
pile beside it (on a phone the waste lies just below the last work pile, and the nertz pile below the first). So does a
card let go in a work pile's column but not over its top card (in the room below it to fan into, say) with your finger
back on the spot it was taken from, or nearer that spot than the top card.

For a player with **Tap to play** on (their own choice, off by default) a tap or a click also
takes a card up without carrying it: it stands lifted where it was, and the next tap or click puts it down, on the pile
it points at (or, for an Ace, that spot of the felt). A pile you finished is taken up the same way, and the next tap or
click on the tray clears it. Anywhere else, or Escape, puts it back and does nothing more: a click on the stock with a
card taken up does not deal. Space puts it down where the mouse is, as a click there would (played if that pile takes it, else back), and then draws; so does a card being dragged. A mouse does exactly what a finger does. A card moved so is never seen crossing the table. With it off, every card is dragged, on a touch
screen too.

What you see around a round:

- **One felt in the middle, the same for everybody.** The middle is a wide felt with rounded ends. Every pile lies at
  the same place of it on every screen: the pile in its top left corner is in the top left corner for all of you.
  Only the seating round it is yours: you along the bottom, large; the others as small hands in seat order from your
  left, across the top for whoever sits opposite and at the left and right edges for your neighbours. See
  [The table](#the-table).
- **Other people's cards move while they are still in their hands.** When someone picks a card up you see it leave
  their pile, in their hand as your window seats them, and travel to the pile it is going to as they carry it there
  (an Ace, which may be going anywhere, lifts out of the hand and comes over when they slow down over the felt),
  about 18 times a second and smoothed in between. A card in someone else's hand is see-through and never in your pointer's way, so it cannot hide a pile;
  your own card turns partly see-through while it is over the middle, for the same reason. A bot does not drag, so
  its card simply crosses the table at a pace you can follow.

- **The deal.** Every round opens with each player's deck, in their own back colour, lying where their stock goes. The
  four work piles (a row at a time) and then the nertz pile are dealt off it one card after another, everyone's at the same time, yours
  large and the others' small (a hand across the table is dealt the other way round, like the hand itself). It takes
  a little over three seconds and nothing can be touched meanwhile. Then the four work tops of every hand turn over at the same
  moment on every screen, so that everyone can look at their layout. The nertz piles stay face-down. With "reduce
  motion" switched on the cards simply fade in where they belong; the wait and the turn are the same.
- **The start.** The table now waits, for as long as it takes, for the dealer. The dealer has a big **Start** button in
  the middle of the felt (Space or Enter does the same); everyone else has a **Ready?** button there, and under it the names of everyone dealt in, the dealer's first with the host's mark, the rest lit as each says ready. Being ready starts nothing: the dealer still says when. With
  someone not ready, the dealer's first press only asks ("Waiting for 2 players", the button now **Start anyway**): a
  second press starts, and so does the last of them saying ready; the dealer's **Cancel**, or anyone taking a ready back,
  ends it, and otherwise it stands. Someone away is not waited on: their name shows a pulled plug, and the count under
  the names leaves them out. Pressing
  it counts "1", "2", "3" in the middle of every screen, about 0.7 seconds each, and on "NERTZ!" every nertz pile's top
  card turns over and play is open. Nothing can be touched before the word: no card, no stock, no patch of felt, and
  nobody's card is shown moving. With "reduce motion" the numbers do not bounce.
- **The stock and the waste.** They stand on the same foot, and show one edge for every three cards in them, so you can see the
  stock getting thin and the waste thick. The waste is one squared-up pile: you see its top card and nothing of what is under it, in your own hand and in everyone
  else's (mirrored with the rest of the hand for the players across the table). While a group is in flight its cards
  are held face-down over the stock, and all turn over onto the waste a beat after the third.
- **Face-down work cards** lie under each work pile, yours and everyone's, and turn over when the cards above them leave.
- **A long work pile** of yours may start a little higher up, into what room there is between your hand and the felt
  (and short of anyone's hand above it). Past that the oldest cards of the pile narrow to slivers and the newest keep
  their rank readable.
- **More than six at the table**: everyone else sits in a U, a column of upright hands at each side of the felt and
  a row across the top between the two, clockwise from your left: up the left side, across the top, down the right.
  A third of them are at each side, as near as it comes (of nine others three, three and three; `seating` in
  `client/layout.ts` is the one place that says), and both columns end above your hand.
- **A phone on its side** is too low for a row above the felt: everyone else sits in a column at each side of it,
  however many they are. The left one runs down beside your hand only where your hand leaves it the room; otherwise
  it stops above your hand, as the right one does. Too many for a column even at the smallest cards, they lie a
  little over each other; never over your hand.
- **A pile you finished** (you placed its King) glows and gives a small nod; other people's finished piles are dimmed and
  ticked. Carrying it to the tray is the next thing you have to do: if you press a card, the stock, Space or "I'm stuck"
  first, or try to deal from the stock or to start a pile on the felt, nothing moves, the pile shakes, the tray
  flashes and there is a soft tap. From then on the pile says "Drag to tray"; left alone, it says so after four seconds.
  Your cards do not look grabbable meanwhile. NERTZ! is the one thing it does not hold up.
  The **tray** runs off the right edge of the window beside your hand: finished piles are pushed half
  off-screen there, every Ace's back peeking out from under the next. While you carry a finished pile it
  lights up and slides well out over your hand, a card taller, the piles in it spreading over the room; let go
  anywhere from just short of it to the edge of the screen, and it slides back. A tap or a click on it during a round
  slides it out the same way, to see what is in it; the next press slides it back and goes on to do what it does,
  wherever it is (a card under the piles is taken up).
- **NERTZ!** in big letters lies across the hand of whoever called it, on every board.
- **The grace window**: while cards that were in hand at the call may still land, a small countdown ring drains on the
  name of each player being waited for, beside their points. If it is you, it is in the top right instead, with "Play
  it!"; nobody is ever seated in that corner. If you are holding a card you simply keep dragging; if the server
  takes it out of your hand it slides home.
- **The end of the round** is played on the table before the scores. A beat after the call the centre piles loosen where
  they lie, each card eased a little off the last, then turn face-down as loose stacks; the
  tray piles turn over and come out, and everything is washed on the felt, backs up. Then the wash is drawn in to a heap
  in the middle of the felt and sorted by back colour, one score at a time, the round's lowest first: each
  player's cards go out to a pile **in front of that player's seat**, at the edge of the felt towards their chair as
  your window seats them (yours at the bottom, the player opposite at the top). Beside each pile, on
  whichever side is clear, are its player's colour and name, "+N played" and "−N nertz left" in the same size, and
  largest the net score for the round; when the last pile is in, the round's best is picked out in gold, a crown on its
  score, and the others dim. The labels are placed so that they cover no hand, no name, not the tray, not the NERTZ!
  stamp and not each other. Then the score sheet. The sequence takes about four seconds, a second and a half per
  score, and a pause of three and a quarter seconds to read it; a click skips it, and with "reduce motion" switched on it
  is skipped altogether. The scores beside the names do not change until the sheet is up.
  Each is that player's average over the rounds they played (– before their first); press any of them and all are totals, and again for
  averages. The choice is remembered in the browser.

Other scripts:

```sh
npm test          # vitest, the fast part: rules engine, protocol, room, client prediction, the pointer (press, carry, tap)
npm run test:all  # and the real-socket server tests too (a hostile hand-written client among them), as CI runs them
npm run test:lab  # vitest: the lab's own tests (lab/README.md), apart from the game's
npm run typecheck # tsc --noEmit, strict
npm run build     # builds the client into dist/
npm start         # production mode: one process serves dist/ and the websocket on PORT (default 8787)
```

To try the production shape locally: `npm run build && npm start`, then open http://localhost:8787.

## Rules as implemented

- 2 to 10 players. Each has their own 52-card deck with its own back colour: the one they chose (with their deck style,
  or from the dot beside their name in the lobby or beside their card back in the menu), or else their seat's. You see
  yourself in the colour you chose; where someone at a table already has it (by choosing it, or by sitting in the seat that has it), they keep it on every screen but yours, and you are shown to the others in another.
  A round's cards keep their colours until the next is dealt, whoever leaves or sits down meanwhile.
- Deal, per player: a 13-card **nertz pile** (only the top card face up), 4 **work piles** with 0, 1, 2 and 3 face-down
  cards under one face-up card (10 cards), the other 29 cards face down as the **stock**, and an empty **waste**.
  While the cards are being dealt (a little over 3 seconds) nobody can play, deal from the stock, vote or call, and nobody is shown a face.
- **The start.** When the cards are down the work piles' top cards are turned over; the nertz piles stay face-down and
  still nobody can do anything. The round begins when the dealer says so: "1, 2, 3, Nertz!" (about two seconds), and on
  the word every nertz top is turned over and play is open for everyone at once. There is no time limit on the dealer.
- **Small tables** bury fewer cards: with two players in the round no work pile has a face-down card (4 cards in the
  work piles, 35 in the stock); with three they have 0, 0, 1 and 2 (7 and 32); from four up the standard 0, 1, 2 and 3.
  The nertz pile is 13 either way. This is the rule, not an option (`faceDown` in `shared/settings.ts`). It goes by how
  many hands are on the table: whenever someone sits down, stands up, leaves or is sent away before Start, every hand is
  buried as deep as the hands now there call for. Each work pile keeps its face-up card; the face-down cards under it
  come off the bottom of that hand's stock or go back there (nobody has seen either), and the nertz pile stays as it is.
- **Work piles** build down in alternating colours. Any run from a face-up card to the top of its pile can move to another
  of your work piles. When the face-up cards leave a pile, the next face-down card turns over. A pile with nothing left takes
  any card or run.
- **The middle** holds up to 4 piles per player in the round, shared by everyone. Every card but an Ace goes on the
  specific pile it extends, up by suit to the King, one card at a time. An Ace let go anywhere over the felt starts a
  pile at the nearest free place (see [The table](#the-table)): while you carry it there its outline shows which. Two
  Aces for the same place: the first to arrive has it, the second goes to the nearest one still free.
- **Precise placement.** A card lands only when released on the one pile where it legally fits. If someone got there first
  (the pile moved on), the card returns to where it came from. Nothing is ever rerouted to another pile.
- **Completed piles.** A pile with its King takes nothing more and stays where it is until the player who placed the King
  drags it to the **tray** at the side. Its place is then free for a new Ace. Tray piles still count for scoring.
- **Clear first.** Clearing the pile away is the very next thing the player who placed the King must do: until it is in
  the tray they cannot move a card, deal from the stock or say they are stuck. (At a real table you have to get the pile
  out of the way too; nothing is automated here.) Only calling Nertz does not wait for it: with their nertz pile empty
  they can call with the pile still on the felt. Nobody else is held up, and the place stays taken meanwhile. If Nertz
  is called before the pile is cleared, by them or by anybody else, the round ends as usual and the pile scores where
  it lies. It cannot meet the held-card grace window: placing the King emptied that player's hand and they could not
  pick anything up since.
- You can play: the top of your nertz pile or of your waste to a work pile or the middle; the top of a work pile to the
  middle; a run from one work pile to another.
- **Stock**: one click on the stock (or Space) is a draw: a group of three, and dealing takes time, as it does with
  real cards: they come off one at a time, `STOCK_CARD_MS` (170 ms) apart, face-down, and the group turns face-up onto
  the waste one step after the third (or after the last card, if the stock runs out first). A draw takes half a
  second, and the next can start once its group is up, however fast you click: a click from the moment the last card is
  off the stock (the last third of the draw), or while the group glides onto the waste, is kept, one at most, and deals
  the next group the moment this one lies there. While a group is in flight nobody is
  shown its cards, their owner included, and none of them can be played; the nertz pile and the work piles play on.
  The card the group is being dealt onto can still be taken, and taking it calls the draw off: the cards dealt so far
  go back on the stock, unseen and in the order they came off, and that card is in your hand. Once the group has
  landed on the waste the chance is gone. When the stock is empty, a click turns the whole waste back over into the stock.
- **The pace is the server's.** A draw is one intent; the server puts its group on the waste in one step, and until
  the group's time is up it refuses another draw and a play of its top card. Each window deals the cards out at that
  pace on its own clock. Your window has your group down a round trip after the server does, so the server
  takes a take of the card under it as calling the draw off for up to a second after the group is down there, if
  nothing has come of the draw since (no card played off it, no other draw, no Nertz call). The windows are trusted to
  make one only while they show the group on its way.
- **Stuck**: each player can toggle "I'm stuck". When every connected player who plays the round is stuck (not anyone
  who has got up from their cards: see table management), the server (which knows every card) checks whether any hand
  still played, here or away, can ever get anywhere (`canProgress`): put a card in the middle, or take one off its nertz
  pile, now or however many moves on (stock cards onto work piles, runs between them, face-down cards turned up; any
  card of the stock counts: shifting it brings any card up). A move that leads to neither does not count. It errs one
  way only: a hand that can get somewhere is never taken for dead. If nobody can, **the table is jammed** and the round ends there,
  scored as it stands: a low, sour note as every hand's cards dim, then **The table jammed!** across the middle before
  the score sheet. The server asks the same of its own accord once nobody has moved for 2 seconds, so a table that is
  jammed for good ends without anyone saying they are stuck (not while someone's nertz pile is empty: they have Nertz
  to call); the vote is for a table only stuck. Otherwise, once none of them has a card in hand (one still held after
  4 seconds goes back), each player's
  waste (a group in flight included) goes back onto their stock, the top
  stock card moves to the bottom (so the threes come out differently: three votes in a row show every card), and all
  flags clear, and the round counts one more reshuffle. The table says so as it happens: **Reshuffle!** across the
  middle for a moment, to the riffle of a shuffle. Making any move clears your own flag.
- **Voting to end a round**: in the menu (☰), while a round is on, anyone can vote to end it where it stands. When
  every connected person who plays the round has voted (bots go along), it ends and is scored as usual. A vote can be
  taken back. Once a round has been reshuffled three times, or once anyone has voted, the same vote stands on the
  table too: **End round**, beside "I'm stuck".
- **Ending a round**: once your nertz pile is empty you may press **NERTZ!**. It is a deliberate action, so you can keep
  playing cards to the middle first if you think it pays. Everyone is frozen at once, with one exception:
- **Held-card grace.** A player who was in the middle of dragging a card at the moment of the call, and whose card has at
  least one legal place to go, gets up to 4 seconds to release it on a legal spot: exactly one move, with that card only.
  If the card has nowhere to go, or loses its last spot to another player's grace move, the drag is cancelled. Letting go
  anywhere is that one move: if the spot was taken a moment earlier, the card goes back and that player is done. The round
  is over as soon as every such player has let go, or after 4 seconds. Grace moves count. A group in flight at the call
  is not such a card: its time stops there, and once the round is over it goes back on the stock as it came off.
  "The moment of the call" is 0.1 s (`GRAB_MS`) after it reaches your screen: a card you take up before then counts as
  in your hand at the call. So the round waits for each player's window to say it has heard the call, at most 1 second
  (`HEAR_MS`); a window that has not said by then (asleep in the background, say) is taken to have. The 0.1 s is the
  window's own to keep: the server cannot see when a screen showed the call, nor tell a slow line from a window that
  keeps quiet, and waits the second for either, so that nobody loses their last card to a line that stood still.
- **Scoring**, strictly: +1 for each of your cards in the middle (piles and tray), −2 for each card left in your nertz pile.
  No bonus for going out. Scores add up over rounds. A hand nobody touched (no move, draw or card taken up: away since
  the deal, or idle) is not scored: it has no line on the score sheet, costs its player nothing and is not among their
  rounds. It comes down to three facts about each player, which are all that coming, going, standing up, leaving and
  being sent away record (here or away; chose to watch, for now or for good; left for good), and four rules, each
  applied in one place (`server/room.ts`, "who is where"): before Start a round's hands are those of whoever plays at
  the table and is here; whoever is away as play opens is stood up; a hand is scored only if its player did something
  with it; and whoever chose to watch or left plays no more of the round, and is watching (or gone) once no cards of
  theirs lie in a round not over: at once with none, and otherwise when it is over, their cards lying as they are
  until then. Getting up (any of those ways, not just dropping off) in the dealer's "1, 2, 3" takes the count back to
  waiting for Start, so it is before Start for them too: up at once, and the dealer presses Start again.
- **Table management**: the person who opened the table deals: the host. While they are not connected they are still
  the host, and nobody stands in for them: the round goes on, and whatever only the host does (the deal, Start, seats,
  bots, settings) waits for them. After a minute away (`HOST_AWAY_MS`), the first other person here
  at a seat takes over for good. If everyone seated is away, the table waits. A host who leaves gives it up at
  once to a seated person, one who is here if possible. Only when no person holds a seat can the table pass to
  the first person here in the queue, then to someone watching.
  A round is dealt only to players who are connected at that moment. Someone
  still away when play opens (the dealer's Start and its count) is stood up then: they keep their score, watch once they
  are back, and take a seat again by asking. Dealt in and away only from the count on, their cards lie as they are,
  untouched and so not scored, and they are watching once the round is over. Nobody is stood up for being away in
  the first round played after a restart (a round already in play counts as that one). With everyone away the round
  waits for them. Whoever comes to a table sits down if a seat is free and no round is being played,
  as whoever opens it does. Otherwise they come in to watch. They can press **Take a seat**, or **Join the queue**
  if every seat is spoken for, beside their name on the sheet or at the foot of the felt. A
  seat asked for is given at once if one is free and no round is being played, and otherwise by the queue, first asked
  first, when the round is over or a seat comes free; whoever asked can think again and just watch, and anyone at the
  table can stand up between rounds. Once play is open, **Stand up** in the menu stands you up for now: you are
  shown as away, your cards lie as they are, and the votes (stuck, end round) go on without you; you sit back down by
  pressing **Sit back down** (in the menu, or where "I'm stuck" was) or by playing a card, and if you have not by the
  time the round is over you are watching from then on. (Until the dealer has said Start nothing has been played: whoever sits down or
  comes back by then is dealt in, and **Stand up** gives your seat up to watch, your cards coming off the table. In
  the "1, 2, 3" it does the same, and the count stops: the table waits for Start again. Dropping
  off by then takes your cards off too, but you keep the seat: back before Start, you are at the same cards; still away
  when play opens, you are stood up. Neither
  changes anyone else's face-up cards, only how deep they are buried (see Small tables). A hand is its seat's for the round: sit back down and you have the same seat (while
  nobody else has taken it) and the same cards, and whoever takes a seat someone left has the cards dealt there. Only **Restart round** shuffles again.)
  The score sheet lists the round's best first; pressing a column's heading sorts it by that column instead (again,
  the other way round), on your screen only (and in your other tabs of the game); the choice is remembered in the browser, so the next round's sheet comes up the same way. It gives each total's average per round, and after it
  says of how many rounds that is the sum, where that is fewer than the table has played. Someone who presses Leave is gone from the table, and their seat is
  free: at once, or if their cards are in a round, when it is over; their line of the last score sheet stays.
  On that sheet the line of anyone no longer at the table (stood up to watch, waiting for a seat again, or gone) is
  faint, its name slanted and its chip only the outline of the colour they played in.
- **Standing someone up, sending someone away.** Whoever deals can do either to anyone else at any time, a round in
  play included: pressing a name at the table (or the eye and the × beside it on the lobby and the score sheet), each asked once more first. Standing
  up gives the seat up to watch; sending away puts them out of the table altogether, and back by the same window they
  are someone new. Between rounds either happens at once, and so it does until play opens (their cards come off the
  table; in the "1, 2, 3", the count stops and the table waits for Start again, as for a bot taken off). In a round, it is the same for its cards whichever it is (and
  the same as pressing Leave): their cards lie where they are, the name over them marked "watching", "left" or "kicked" (or "away", for someone not here), and are scored as they lie (if they had played them); they play no
  more of it and no longer count in "I'm stuck", the vote to end the round, or whether the table is jammed, so those
  who remain can carry on, unstick or end it without them; with no person left at their cards (bots only), it ends there and then, as it lies. The seat is held for those cards until the round is over.
  Then whoever was stood up is watching (and can take a seat again), and whoever left or was sent away is off the list,
  their line staying: a round is never changed once it is scored.
- **Who is who.** Everyone in a room has an `id`, which is theirs for as long as the table stands and never anyone
  else's: everything about a person goes by it (who you are, who said what, who is in voice, whose line of the score
  sheet). What is about cards goes by seat. Where someone is, is exactly one of three things: at the table (a seat), in
  the queue for one, or just watching; apart from that they are here or away. A window comes back as who it was by its
  token, kept for as long as the window lives; a name proves nothing, and nobody takes a seat by typing one.
  Ten seats and twenty more places to watch make thirty in all, bots included. Anyone can get up to watch, even
  with twenty watching already. At thirty, even someone coming to a free seat needs a place in the room.

## The table

**Table space.** The middle of the table is defined once, in `shared/table.ts`, for everybody: one felt, a wide
rectangle with rounded corners, 2 units high and 5.6 wide with up to three players, 4.4 wide from four on (`feltHw`:
there are hands at its sides then, and a squarer felt can be taller on the screen), corner radius 0.62, centre (0, 0), y down the screen, one
unit the same distance both ways. A centre pile is a point of it (the middle of its cards), kept in the game state
on the pile itself (each pile in `GameState.slots` is its `cards` and where it lies, `at`: in every snapshot). Nothing in the state says where anything is on a screen.

**The same way up for everyone.** The felt is not turned for anybody. A client only chooses where on its screen the
centre of the felt goes and how many pixels a unit is: a point (x, y) of the table is drawn at
`(cx + x * u, cy + y * u)` (`toScreen` in `client/layout.ts`), and `toTable` is the exact inverse. So a pile is at
the same place of the felt in every window, and a card covers the same rectangle of it for everyone
(`cardSize(players)`: upright, 1.4 times as high as wide). The client makes the felt as large as fits between the
hands and gives a card `w * u` pixels.

**Places.** A centre pile lies at one of a fixed set of places (`places(players)`), never drawn, and the same in every
round of so many players. They are uneven, each with a tilt of its own, so that the piles look put down by hand; every
one is wholly on the felt and at least 0.14 of a card's width from the next, and there are a few more of them than a
round has piles (four per player). So an Ace always finds one (`placeNear`), and the cards are one size all round.

**Hands.** Your own hand is laid out as it always was. Everyone else's is a compact row where they sit as you see
it, in seat order clockwise from your left: along the top edge for seats across from you, at the left or right edge (turned to face the felt)
for your neighbours (turned a quarter turn to face the felt, running down the edge), lower down the nearer they sit to you. A hand across the table is drawn the other way round
(its owner's left is your right, as at a real table), a neighbour's the same way round as yours. The top corners are
kept free for the chat button and the grace countdown, the bottom corners for the settings and the tray. More than
six at the table do not fit round the felt that way: they are in a U, nobody turned, a column at each side and a row
across the top between the two.

**Card sizes** (width in pixels of a centre card, and of an opponent's card):

| Window | 2 players | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- |
| 1280 x 720 | 65, 45 | 67, 40 | 71, 33 | 67, 29 | 63, 25 |
| 1440 x 900 | 85, 56 | 88, 50 | 92, 41 | 87, 36 | 82, 32 |
| 1920 x 1080 | 105, 67 | 108, 60 | 114, 50 | 108, 43 | 101, 38 |
| 2560 x 1440 | 148, 89 | 153, 81 | 160, 66 | 151, 58 | 141, 50 |

Your own cards are 0.108 of the window's height wide (with room for 0.85 of a card below the row: a work pile of more
than about eight cards squeezes its older cards to slivers), up to 150 px; an opponent's up to 96 px; a centre card up to 1.2
times your own. `npx tsx lab/sizes.ts` prints this table.

(While the felt was a round table turned to each chair these were, at 1280 x 720, 49/37/36/25/28.)

### Seeing cards move

While you drag a card your client reports where it is, `{ t: 'drag', id, w, h, p }`, at most 18 times a second (and
always the last position). The server stamps your seat on it and forwards it to the other players at the table.
That is all it does: the report is not stored, not checked against the rules, not in any snapshot and not predicted.
The card still moves only when you let go, by the ordinary `move` intent. The server forwards a report only while
the game says that player is holding that very card (the `hold` intent came down the same socket just before), so
nobody can make a card fly that is not in their hand, and it lets through at most 30 a second per player.

A report says where the card is in two frames at once, because there is no single mapping from one player's screen to
another's: the felt is the same on every screen, the hands are not. Its owner carries a card up from the bottom of
their screen; in your window it has to come from wherever they sit.

- `p`: the card's centre in table space: the same point of the felt on every screen.
- `h`: how far the card is from its pile, in widths of its owner's cards: along the row, and towards the middle.
  Right near the hand, wherever and however large a window draws that hand.
- `w`: how far along its way the card is, one number: 0 where it was taken, 1 at the edge of the felt (measured by
  the pointer: a finger carries the card risen above it from the start), 2 over a pile in the middle that would take
  it (the rest of the way measured by the card itself: under a finger it is over the felt, and on its pile, before the
  finger is). A card with no such pile to go to (an Ace) stops at 1. Bots' made-up reports say it the same way.

A receiving window (`aloftAt` in `client/layout.ts`) starts the card at `h` in its own picture of that hand: so a
card going from pile to pile within a hand is seen doing just that. From there it is drawn `w` along one path. Up to
1 that is the way from that hand, as your window draws it, straight towards the nearest point of the felt's edge (and
one pulled back away from the felt goes as far the other way). Its sideways movement along the row counts for less
the nearer the felt it is, and none at the edge: which way is sideways on its owner's screen says nothing about where
on the felt it is going from yours. From 1 to 2 it is the straight line from the felt's edge to the pile it is going
to, so it reaches the felt, and its pile, as its owner does. After 0.6 s over the felt (0.15 s
for an Ace, which has no pile to go by) it moves over to where it really is, `p`, taking 0.8 s, and stays with it
while it is over the felt; put down sooner, it flies to its place when it lands. It grows from hand size to pile
size on the way. So from every seat a card is seen to travel a nearly straight line from its owner's hand to
its place (checked for every seat of 2 to 6 players, the larger tables not yet: at most 1.22 times the straight line, never doubling back), and
a card that is held still over the felt is drawn exactly where it is. Between reports the card closes on its place
smoothly (about two thirds of the way every 80 ms), so 18 reports a second, or fewer if some are late or lost, look
like one movement. When the snapshot says the hold is over, the card is released from wherever it has got to and
the ordinary animation takes it to its pile, or home if the move was refused. A player who disconnects mid-drag
loses the hold on the server, so the card goes home on everyone's screen. A run moves as one. Carrying a finished
pile to the tray is not reported: the pile is seen to go when it gets there.

Cards that move without having been seen on their way (a bot's, or after lost reports) cross the table in 0.2 to
0.45 seconds depending on the distance, see-through while in the air. With "reduce motion" on, other players' held
cards jump from report to report instead of gliding.

Someone else's card in the air, held or crossing, is drawn over everyone else's hands and the middle, and under your
own hand: whatever comes across from another seat never hides your cards (`levelOf` in `client/level.ts`). Your own
card in hand is over everything.

## Bots

Whoever deals can seat bots, so that one person has something to play against. In the lobby, on the score sheet between
rounds, and after the deal while the table waits for Start (whoever deals presses the names under the Start button for the
lobby's sheet, over the table, and Done puts it away), pick a speed, from **slow** to **faster** (and for an admin, for now, **insane**), and press **Add bot**; **Remove 🤖 Ada** sends one away. Before Start a
bot sits down and gets up as a person does: it is dealt its seat's hand, and taken off, that hand is put aside; nobody
else's face-up cards change. A bot takes a seat
with its own back colour and a name picked at random ("🤖 Ada", "🤖 Wren", ...) that nobody at the table has, its letter one no other bot there has, is marked "bot" in the lobby list and beside its name on
the table, and counts as a connected player everywhere: for the two-player minimum, for the table's seats, for the "everyone is
stuck" vote and for scoring. A bot never deals, cannot be added once Start is pressed nor removed once play is open (taken off in the "1, 2, 3", it stops the count as a person getting up does), and does not keep a table alive:
a lobby with only bots left is forgotten at once, and a table nobody is connected to expires as usual, bots or not.

The lobby sheet is one size however many sit down: its list of names has a line for each of the ten seats a table can
have (`MAX_PLAYERS`), filled in order of arrival. A seat the table has but nobody has taken is the dashed outline of a
card; past the table's seats the lines are bare. Your card back and colour stand beside the table rules under the list.
So adding bot after bot, or changing the number of seats, moves nothing under the pointer.

**It plays fair.** The bot lives on the server but is a player like any other. All it ever sees is `viewFor(state, itsSeat)`,
the same redacted snapshot a person in that seat is sent, and all it can do is submit ordinary intents through the same
`Room` code path as a person's, in the same single order, with the same refusals. If a move is refused (somebody got there
first, or the table is not open for play) it forgets it and looks again later. There are no rules for bots in the engine.
The decision is one pure function, `chooseIntent(view, seat, memory, rng, observance)` in `server/bot.ts`; the room only
owns the timers, which stop when the round ends, when the bot is removed and when the table is deleted.

**One action per look, a look late.** At each look the bot first does what it noticed at its previous look, then
looks again: nothing it does is a reaction quicker than one pause, as with a person who has to see a card and then
move it. If the table moved on meanwhile and the move is refused, it simply looks again. What it notices at a look is
the first of these that applies:

1. Its nertz pile is empty: call Nertz, even with a finished pile still to clear.
2. Carry a centre pile it finished (it placed the King) to the tray: before everything else, as the rules demand.
3. Nertz top to the middle (anything but an Ace to the exact pile). An Ace starts its pile at
   any free place: of a handful it glances at all over the felt, the one nearest the middle.
4. Nertz top to a work pile: one it builds down on, or an empty one if there is none.
5. Waste top, or the top of a work pile, to the middle.
6. A work pile's whole face-up run onto another pile, but only if that turns over a face-down card or empties the pile.
   It never moves a run that gains nothing, and never undoes its own last run move.
7. Waste top onto a work pile it builds down on (empty piles are kept for the nertz card).
8. Otherwise draw (or turn the waste over): one intent, like anyone's, and the server holds it to the group's time. While it is in
   flight the bot looks for nothing; it looks the table over again the moment the group is up. Once it has drawn all
   the way round to where it started without making a single move, it says "I'm stuck" (and keeps drawing, in case the
   middle changes). Any move starts the count again.

Note 3 before 4: given the choice, it puts its nertz card on a work pile rather than in the middle.

**Three numbers per level.**

| Level | Mean pause between looks | Observance | Release |
| --- | --- | --- | --- |
| slow | 3.2 s | 0.6 | 0.2 |
| medium | 2.2 s | 0.75 | 0.25 |
| fast | 1.4 s | 0.9 | 0.3 |
| faster | 0.9 s | 0.96 | 0.35 |

The pause is jittered between half and one and a half times the mean, and a draw costs a look and the half second
its group takes, whatever the level. A busy middle takes longer to search, for a bot as for a person: the pause grows with how full
the middle is, up to half again as long when it is full, at every level and table size alike. *Observance* is how human it is: on each look, every
move it could make is noticed, independently, with that probability, and it takes the first one in the list above that it
noticed. A move it missed stays missed, as a person's blind spot does: on each later look it comes to see it with chance *release*, and at once if the pile it would go to changes, so it finds things late rather than never. Moves with its own
nertz card are noticed more reliably (probability `observance ^ 0.5`, which about halves the misses) and plays to the middle
from the waste or a work pile a little less (`observance ^ 1.25`). Clearing its finished pile, calling Nertz and drawing
from the stock are never missed. A bot never deals and never presses Start: it wakes when play opens, on the word, like everyone.

**Insane** is not a person. It has no pause (it looks again 55 ms after anything it does), misses nothing, clears a
finished pile and calls Nertz without a moment to react, and its hand is a quarter quicker: 225 ms along its row,
490 ms out to the middle. A draw takes the half second a draw takes, and before each it waits 150 ms or so. And it has no list for
steps 3 to 7: it plans (`server/plan.ts`). Every sequence of up to three moves of its own hand is tried on a small
model of it (a run from any of its cards, not only a whole one), each move worth what it gains (2 for a card off the
nertz pile, 1 for a card in the middle, ½ for a face-down card turned up), sooner being better, and it makes the first
move of the best sequence, then looks again. So it moves a card out of the way to get at the one under it, or to make
a place for its nertz card. With nothing to gain it builds the waste's top down on a work pile, and else draws. It
still goes only by what a person in its seat is shown. In simulation (`lab/botsim.ts`) four of them play a round
out in about 40 seconds, and two up, one beats **faster** more than nine rounds in ten.

A bot picks its card up (`hold`) and carries it over. Like anyone else with a card in hand when Nertz is called,
it can finish the move in the grace window if the card still has somewhere to go.

**It is a basic bot.** It does not plan, and it jams. In simulation, bots playing only each other finish nearly every deal
at four to a table, but three get stuck for good in about one deal in three and two in about two deals in three: each sits
on cards the others need, and reshuffling the stocks does not help. A person who plays well opens the middle for it.
If you and the bot are both truly stuck, see "A round nobody ends" under [Known limits](#known-limits).

**Language models** do not play at a table. They can be set against the built-in bots in simulation, by the benchmark
in `lab/` (lab/README.md): `npx tsx --env-file-if-exists=.env lab/llmsim.ts 20 openai:gpt-x fast`.

## Sound and settings

**Sound.** Every card makes a noise: a flick as each card of the deal lands (for exactly the cards that leave your
deck: 7 or 10 to the work piles, then the 13 of the nertz pile), a faint slide on pick-up, a thunk on a work pile, one
soft flick for each card dealt off the stock (the group turning up makes no sound of its own), the same firm card sound
for every card played to the middle whatever its rank, a two-note chime for a King, a slide for a pile going to the
tray, a soft leathery rustle as the tray slides out and another as it slides back (yours only, and never at the end of a
round), a dull tap when a card goes back (put down nowhere, or beaten to its pile, or tried while a finished pile of
yours is waiting for the tray), a knock for each of "1, 2, 3" and a bright light hit on the opening "NERTZ!", one loud
hit when Nertz is called at the end, a tick each second of the grace window for whoever still holds a card, a quick
riffle when a table that was stuck has its stocks turned over (the one sound for it, in place of a slide for each waste
that goes back), a dull knock and a low, sour note when the table jams, and a riffle, flicks and a small flourish through the end-of-round sequence. Your own cards sound at full level, everyone
else's quieter by default (Others at 40%, and under a lower ceiling than yours).

- The card noises are recordings from Kenney's CC0 "Casino Audio" pack and the tray's leather from his "RPG Audio", cut down
  to 15 short MP3s (73 kB in all); the tones are synthesised. Sources and licence: [`client/sounds/CREDITS.md`](client/sounds/CREDITS.md).
- To audition sounds, `scripts/soundboard.sh` builds a page of the game's clips and every sound in four CC0 packs
  (Kenney's Casino Audio, Interface Sounds and RPG sounds, and "51 UI sound effects"), downloaded into the gitignored
  `soundboard/`. New clips are cut from a pack recording with ffmpeg, the way `client/sounds/CREDITS.md` describes.
- `client/sound.ts` has one function per cue (Web Audio: each sound a one-shot with its own short envelope, into a gain for
  its channel, yours or other players' cards, and from both into one limiter, at most 18 at once). The audio context is
  made on the first click or key press, as browsers require.
- Which cue fires is decided by `client/soundEvents.ts`, a pure function that compares two successive *rendered* states by
  card id. So a move sounds once, when it is predicted, and not again when the server confirms it; a predicted move that is
  refused sounds as the card going home; and nothing is compared across a reconnect or reload, so nothing is replayed.

**Your settings** (from the menu, bottom left on every screen, and the gear on the score sheet, which opens the same
slip): sound on or off, the levels, tap to play, middle card faces. Whoever hosts has the table's own settings at the bottom of theirs:
text and voice chat, and between rounds the table rules. Nobody else sees them there.
They stand under **Sound**, a heading that opens and closes them (closed each time the menu opens), as **Output** (what you hear) and **Input** (your microphone; offline there is none, and no Output heading either). Select **Volume** for everything, **Sound effects** for all players’ cards and game cues, or **Voice** for voice chat. The slider adjusts the selected level. Other players’ cards play more quietly than yours. Mute silences sound effects and leaves voice chat on.
Then **Bots say "Nertz"** (the bots' spoken call), and your microphone, as voice chat sends it: **Mic** (its level, up to 200%) and **Gate** (a noise gate: anything
quieter is not sent; off at first). Each opens its slider the same way, and while you are in voice the gate's has how loud
you are now under it, green where it would be sent. Mic at 0 is muting yourself in voice: while you are muted it shows 0
and "Muted", the level you had is kept, and unmuting (or drawing the slider up) brings it back. The same row is at the foot of the voice slip (Chat.tsx).
Reduced motion follows the system setting; there is no switch for it here.
**Tap to play** (`Prefs.tapToMove`, off by default) lets a tap or a click take a card up and the next put it down, on
every screen alike; off, every card is dragged. Dragging always works. Anyone can tick it, host or not, in a room or
offline: the table is not told, and the server cannot tell such a move from a drag (the same `hold` and `move`).
**Middle card faces** (`Prefs.middleFaces`: **Owner's**, **Mine** or **Big print**; until chosen, `null`, it is Big print on a screen 1024 px wide or less and Owner's on a larger one, `facesOf`) is whose faces the cards in the
middle (the centre piles) have on your screen: each card in its owner's style, all in the style you chose for your own
deck, or all in Big print (light or dark as yours are, in both of the last two): for when somebody's deck is hard to
read where it matters. Cards in hand, yours and everyone else's, keep their owners' faces; a card played takes yours as
it goes in. It is yours alone: the table is not told, nobody else sees a thing of it, and the backs stay their owners' (a back says
whose a card is). It can be changed at any time, in the middle of a round too.
`seenLook` (`client/prefs.ts`) is the one place a player's `Look` becomes what you see of it.
Your settings are kept in `localStorage`; without storage they last until the page closes.

**Table rules** (on the lobby sheet for everyone, read-only but for the host; and at the bottom of the host's settings between rounds): the seats and whether the table is private, set by the host,
each with a message of its own (`seats`, `unlisted`). Offline, where that means nothing, the lobby sheet has none.

## How concurrency works

The whole design is: **the server decides, in arrival order, and clients predict with the same code.**

**One authoritative order.** The server is a single Node process. Each websocket message is handled synchronously, start to
finish, on Node's one thread. The order in which messages arrive is therefore the order of play. There are no locks, no
timestamps and no client authority. A move either applies to the current state or is rejected. (`server/room.ts`, about 300
lines, is all of it.)

**Intents name cards, not positions.** A client sends `{ k: 'move', cardId, count, to }`, not "move the third card of pile
two". If the table changed while the message was in flight, the server looks up where that card is *now* and judges the move
against the current state. `count` is how many cards the sender lifted (the card and the run on top of it). If that is not
what lies on the card now, the move is refused: when a drop to the middle is refused and the player has already dragged
the card underneath somewhere else, the refused card is not carried along. A stale message can be rejected, but it can
never move a card that was not picked up.

**Opaque ids and redacted views.** Card ids are random strings generated per round and say nothing about suit or rank. Each
player is sent a full snapshot in which face-down cards (all stocks, everything under the top of each nertz pile, the
face-down cards at the bottom of each work pile) are reduced to `{ id, owner, hidden: true }`. The id stays the same when a card is revealed, so a card animates continuously from
back to face, and nobody can read hidden cards off the wire.

**Snapshots, seq and ack.** Every client message that plays a card carries a sequence number. Every server message is a
complete snapshot `{ rev, ack, room }`: `rev` increases with every change, and `ack` is the highest sequence number from *you*
that the server has processed, whether it accepted it or not. The state is tiny, so there are no diffs to get wrong (but for the rounds already scored: see "The rounds before it"). The
server coalesces: however many messages it handles in one turn of the event loop, each player gets one snapshot.

**Prediction is replay.** The rules engine (`shared/engine.ts`) is a pure function, `applyIntent(state, seat, intent)`, shared
by server and client, and it works on redacted views too. The client keeps the last snapshot and the list of intents it has
sent that are not yet acknowledged. What you see is those pending intents replayed over the latest snapshot, skipping any
that no longer apply. So your card moves the instant you let go, and if you lost a race the next snapshot simply no longer
supports your move: the card animates back. There is no rollback code. (`client/net.ts`: `onSnapshot`, `onSend`, `predict`.)

**No fallback.** A move names its destination exactly: `{ k: 'work', i }` (one of your own piles), `{ k: 'pile', ace }` (one
pile of the middle, by the id of the Ace it starts with) or, for an Ace, `{ k: 'felt', x, y }` (a point of the table, to
a thousandth of a unit: its pile goes to the free place nearest there). The engine
judges that pile and nothing else. Two players dropping on the same pile are simply two messages: the
first to arrive lands, the second is rejected and its sender's next snapshot no longer supports the predicted move, so
the card animates home. A pile started on the felt takes the first slot nobody is using; if another Ace got in first
the server may file it under a different slot than the client predicted, which nobody can see, and if that Ace was let
go at the same place, yours moves over to the next. Either way it is the same pile by its Ace, so a card played on it
before the server has answered goes where you put it. (Windows and logs of before SMI-715 name a pile by its slot:
`Sent`, which the engine's `named` makes today's.)

**Holds and the grace window.** The server has to know who is mid-drag when Nertz is called, so drags are intents too:
`{ k: 'hold', cardId }` when a drag starts (accepted only for a card that seat could pick up), `{ k: 'release' }` when it
ends without a move. A move ends the hold by itself whether it is accepted or refused (a refusal carries the state it leaves, `Result`: a drop that
lost a race still emptied the hand, and the client that sent it does not know yet that it lost), and so does losing the
connection. So the server never believes in a held card that went home. `PlayerState.holding` is part of every view, and
the client's replay applies the same rule. All the rules of grace live in the pure engine:

- `nertz` takes the round's status to `grace` (with who called, and `unheard`: below), and the hold of everyone whose
  card has no legal destination is dropped. Who is in grace is not kept anywhere: it is exactly the seats still holding
  a card (`inGrace`). All of everyone else's intents are rejected from then on. (A bot decides nothing more: a card it
  was carrying over at the call still lands, and that is all.)
- A seat in grace may send exactly one more intent: a `move` of its held card, or a `release`. Either empties its hand
  and so takes it out of grace, the move even when it is refused; any other seat whose held card now has nowhere to go
  is taken out with it.
- The call reaches each window a moment after it is made, and a hold may be on its way to the server meanwhile. So the
  status also lists the seats whose windows have not yet said they heard the call (`unheard`, `yetToHear`): who they are
  is the room's to say (it writes them into every `nertz` it applies: everyone else playing the round from a window of
  their own, not a bot nor anyone away or standing). Until a seat sends `{ k: 'heard' }` it may still `hold`, as it
  could a moment before, and that card puts it in grace like any other. The window sends `heard` 0.1 s (`GRAB_MS`) after
  a snapshot first shows it the call (client/net.ts), on the same socket as its intents: so a hold sent before that comes
  before, and one after, after. A window predicts its own call with everyone else yet to hear it (`asSent`), so the round
  waits there as it does at the table. Without `unheard` (the engine's own tests) everyone hears it at once.
- When nobody is left in grace and nobody is left to hear the call, the status is `over`, by that Nertz.
  `expireGrace(state)` takes it there at once.

The server owns only the clock. The room keeps one round timer for whichever timed status is current (`dealing`,
`countdown` or `grace`); grace is timed on the call itself, the change into `grace` in the room's `intent`, for 4 seconds,
and on expiry the room applies `expireGrace`. Within it the room waits at most `HEAR_MS` (1 second, `hearMs` of the
room; 0 in the room's own tests, where the call reaches everyone at once) for the windows to hear it, then applies
`heard` for each that has not; a window that goes away is not waited for. The room stays in phase `playing` until `isOver`, then scores and moves to
`results`. Snapshots carry one `timerMs`, the milliseconds left of the timed status when the snapshot was sent (a
duration to count down locally, not a timestamp), or `null`; `game.status` names the stage it belongs to.

**One status.** How far a round has got is one field, `GameState.status`: `dealing`, `ready`, `countdown`, `play`,
`grace` (who called) or `over` (how it ended: a Nertz by a seat, a jam, or a vote). The reducer switches on it once, and
every round ends through the same step, which empties every hand. What others ask of it has one name each in the
engine: `isLive` (the room, the bots, pause, the vote to end the round, the table), `hasOpened` (the nertz tops are
shown), `isOver`, `calledBy`, `inGrace`. The round's result (`RoundResult.end`) is the very value the status ended on.

**The opening is a small state machine, and it is the same for everyone.** `GameState.status` goes `dealing` → `ready` →
`countdown` → `play`, one pure function per step (`finishDeal`, `startCountdown`, `openPlay`; each returns the same object
when it is not its turn). Only `play` accepts intents: before it `applyIntent` refuses every intent from every seat (the
sender's `ack` still advances), so a client predicts nothing either. `viewFor` redacts by stage: while `dealing` every
card, the face-up ones included, so no layout can be read early, not even off the network tab; in `ready` and `countdown`
the work tops are shown and every nertz top is still hidden, the owner's included. Ids never change, so the cards on
screen are the ones that turn over later. The server owns the clock and the button, exactly as for grace, with the same one round timer:

- `dealing` is timed for `DEAL_MS` (3.18 s, added up from the deal's own timing, `DEAL` in shared/protocol.ts); when it runs out, `finishDeal` and one flush. Snapshots carry `timerMs`.
- `ready` has no timer at all. `{ t: 'go' }` from the host (even if they are sitting the round out) applies
  `startCountdown`; from anyone else, or in any other stage, it is ignored.
- `countdown` is timed for `START_MS` (3 beats of `START_BEAT_MS`, 2.1 s); when it runs out, `openPlay`, the bots are
  woken, and every player's view with the nertz tops goes out in the same flush. Snapshots carry the same `timerMs`, so a
  window that reloads mid-count shows the right number and nothing is replayed.

A table left in `ready` with nobody connected runs no timer and expires like any abandoned table. The round timer is
stopped when the room is forgotten. The
client animates from it and never decides anything: its input is off because the shared reducer says no, and a window that
arrives late (a reload or reconnect mid-deal) puts the cards already dealt in place and deals the rest on schedule
(`dealWait` in `client/layout.ts`). A card is dealt only when its element first appears during a deal, and only once, so
later snapshots, reconnects, the end of the round and coming back from the score sheet never replay it. Disconnecting during the deal changes nothing: the deal ends on time.

**Clear-first is a rule of the reducer.** `mustClear(state, seat)` is "some centre pile was completed by this seat and
the round is live". While it holds, `applyIntent` refuses every intent from that seat except `nertz` and `clear` (carrying a
pile to the tray is a single intent; it never used `hold`). The client's replay applies the same rule, so after a
predicted King nothing else is even sent; `client/clearFirst.tsx` only turns such a refusal into the shake and the words on the pile.

**The final table.** During `results` the snapshot still holds the finished round (`game`: piles and their places, tray, hands) next to
the round as it was scored, the last of `rounds` (how it ended, and per player the name, the cards played, the nertz cards left and the running total), so the
client can play the end-of-round sequence and draw the score sheet from it, even if a player has left since.

**The rounds before it.** A round never changes once it is scored, so the sitting's rounds are the one thing a snapshot
does not repeat: each goes to a connection once. Its first snapshot has them all (joining, coming to watch, back after
a dropped line or a restart of the server), and every one after has only those scored since, and always the latest,
which says where they go. The window keeps what it was sent (`withRounds` in `shared/protocol.ts`, as each snapshot
comes: `onSnapshot`), so the score sheet steps back through all of them.

**One intent per draw, one step, one snapshot.** `{ k: 'draw' }` puts the whole group (three cards, or what the stock has
left) on the waste and records the draw: `PlayerState.draw` is `{ n, at }`, how many cards and when it was made on the
round's clock (`RoomView.clock`, which a pause stops). That is all there is of a draw, and it stays so for as long as its
group is the top of the waste: another draw takes its place, and its top card played, the waste turned over or the draw
called off leaves none. Everything else about it follows from the clock, which whoever asks the engine hands it. The
group counts as dealt one card every `STOCK_CARD_MS` and turned up one step after the last, so it is down at
`at + n * STOCK_CARD_MS` (`landsAt`), and before that in flight (`inFlight`): another draw is refused, and `grab` refuses
the group's cards and gives the card under them. There is no timer for it, and nothing is written when its time comes.
(From a call on, a group in flight stays as it lies: the status keeps when the call was made, `clock`. When the round is
over `endRound` puts it back on its stock.)
A `hold` or `move` of the card under the group calls the draw off (the group goes back on the stock). A window has its
own group down a round trip later than the server, so a take it makes while the group is in flight there, or gliding
onto the waste after, may come once the group is down: it calls the draw off all the same up to `CALL_OFF_MS` (1 s)
after, while the round is live. `callable` is the one place that says whether a draw can still be called off, which the
window's prediction asks too. Once the group lies on the waste that card is under it, with nothing of it to press, and a press
let go only then takes nothing up (`client/hand.ts`: `take`); and the card names the draw: there is nothing else to send.
What may be done is asked of that and the clock alone, in the window as at the server: the stock pressed, a card taken
up, what a call caught in flight (`client/net.ts`: `allowed`). The window reckons the round's clock from the snapshot that
reached it quickest on this connection (the clock may have been stopped while a line was down). Once the server's answer
shows how much later your draw was there, what you have sent since is replayed as much later (`lateness`).
The faces of the group go out in that one snapshot, and each window shows the draw by itself (`dealOut`): beside the draw it
keeps one record of how far it has got with that (`Glide`, `client/glide.ts`: cards off the stock, gliding onto the waste,
or over), and what is drawn and heard goes by the record. It runs by the window's own time, from when it first had the
draw, however late that snapshot came (only a window that was not there when the draw was made, back from a reload or a
reconnect, goes by the draw's own time and finds the cards already due off the stock), and to its end once, never
back, whatever snapshots and refusals come meanwhile (one that has the group down already brings it down here too). The cards leave the stock one step apart, face-down; the group turns up when it is
down by the rules, its cards are all off and its faces are here. A group whose top card is taken up lies there for good. For
your own draw the server's time holds: it lands when the server would take a play from it. A press on the stock while your
group is on its way here is kept until it lies there, and is yours by the rules then (`pressStock`). The window looks again
at the first moment that anything changes, of any hand: a group down by the rules, or a record going on.
A bot waits for its group to be down
before it looks again. On an empty stock the same intent turns the waste over, which can only happen with no group in
flight.

**Tables.** `{ t: 'create', name, token }` opens a table and the server picks the code, which comes back in the first
snapshot. `{ t: 'join', room, name, token }` sits down at an existing table (with `back`, comes back to the seat its token has there); a code that does not exist is answered with an
error and creates nothing. A connection that goes to another table from a lobby gives up its lobby seat, and so does the
only person at a table, whatever it is doing. Joining the same table as someone else on the same connection gives up
the old place too. Leave always goes through, even when the player has used up their allowance of changes.

**Reconnects.** Identity is a random token in `sessionStorage`, sent only to the server. A new socket with a known token gets
its seat back and a fresh snapshot; sequence numbers and pending intents belong to a connection and start over, while the
table and its clock belong to the window's session and stay (`Link` and `Sync` in `client/net.ts`). Until that
first snapshot arrives the client sends and predicts nothing: the table stays on screen as it was, and input is ignored.
While the line is down the store says since when and why (`down`: the server stopped for an update, or the line is lost),
and one card at the top of the window says it. At no table (the server cannot be reached from the home page) the card
offers **Play offline**; at a table it never does: a table of the server's stays the server's, and the window goes on
reconnecting to it.

**Hardening.** Every inbound message is parsed into a clean copy or dropped. Frames are capped at 2 KB, names at 20
characters, connections at 40 messages a second sustained with a burst of 120 (a draw is one message). A slow client that falls 1 MB behind is disconnected. A table
with nobody connected is deleted after 10 minutes, or after 1 minute if it never dealt a round; a lobby everyone has left
is deleted at once. There is a cap of 2000 tables, and an address (an IPv6 one by its /64) opens at most 30 in any ten
minutes (with testing on, any number): filling it takes many addresses. There is no limit on sockets per address.

## Chat and voice

Top left on every screen of a table, in one row: a speech bubble (**Chat**), a headset (**Voice**), and, where there are
any, an eye with how many are watching. The bubble has a red diamond while something is unread. There is no panel: what
is said is written on the cloth under the buttons, and Chat adds a line to type in above it. The lines that were unread
each have a red dot on their left until the chat is closed again. A line from someone else comes with a soft, low two-note
boop (on your own channel, so Mute silences it). While you hold a card all of it fades and lets the pointer through, and
keys typed in it are never game hotkeys.

With the chat closed, a line just said passes over the table for nine seconds (unless **Show chat over the table** is off
in the settings). The lines have a room of their own, worked out from where the cards are laid (`linesAt`,
client/fittings.ts): never on the felt or on anything of yours, and clear of everyone else's cards where the window has
such a room. A phone has none: there they lie over no more of the others' cards than two lines take. The newest that fit
are shown, each cut short after two rows (one, where there is room for no more). Pressing a line reads them all and
sends them away; pressing one that is cut short opens the chat. With the chat open every line is whole, and they scroll, in a
room that may lie over the others' cards but still not over the felt or yours. The line you type in is at the top of that
room; where it is too low for both, it is in the row of the buttons. Nothing of the chat is drawn or takes a tap outside
its room, and with a card in hand none of it takes any.

- **Text chat.** Enter sends. Plain text, at most 300 characters, shown with the sender's name in their colour. The
  server stamps the sender and allows each player 5 messages per 5 seconds (the excess is dropped; the client keeps the
  same count and does not send it: the line stays in the field, which says "Slow down" for a moment). Chat is not part of
  the game snapshot: a line is its own message (`{ t: 'chat' }`), passed on to everyone connected and kept nowhere on the
  server. Each window keeps the last 50 it has had (`LINES_KEPT`): a page loaded again starts with none, and what is said
  while a window's line is down, it never hears of.
- **How a round went** is the one line the server writes there itself ("Round 3 over: Ada got Nertz, Bo wins (+12)"), as
  the table in each window has shown it. Not while text chat is off.
- **Who comes and goes** is written by each window itself, from who is at the table and in voice (`look`, client/social.ts):
  "Ada joined the table", "Ada left the table", "Ada joined voice", "Ada left voice". Those within half a second of the
  first share a line (`GATHER_MS`). Nothing is said of yourself, of bots, or of someone whose connection drops and comes
  back: at the table, however long it took; in voice, while their place is held (after that they have left it, and join
  again). Not of anything that happened while text chat was off. Someone joining or leaving voice
  is also a soft boop, rising or falling (your own channel).
- **Voice chat.** Opt-in: the headset opens a slip of who is in voice, and **Join** on it asks for the microphone. Then:
  **Leave** (in Join's place; the slip stays open), a microphone beside your name and in the row of buttons that mutes
  you, who else is there and who is muted, a ring around whoever is making sound (your own goes by what is sent), and your
  microphone's level and gate.
- **When the microphone is on.** In voice or not, muted or not, is what the page itself knows (`VoiceState`,
  client/voice.ts): from a press of Join until Leave, leaving the table, the host's switches, or being somebody else
  there (kicked, or the account at the seat signed out or changed: `become`, server/room.ts). A page that keeps running goes by that alone: with the line down its microphone is let
  go after ten seconds (`HOLD_MS`), and as it is back, however long that took and whatever the server has kept, it is in
  voice again if it was, muted as it is now. Leaving or muting with the line down counts. But a page that had no word from
  the server for a minute (`AWAY_MS`: the line down, a laptop asleep, a frozen tab) comes back muted, also if it is loaded
  again: they hear the others, and press the microphone to speak.
- **A page loaded again** has no such memory, and goes by what the page before left it as it went (`Handed`) and by the
  server, which must still hold the place: then it is in voice again, muted if either says so, and the browser may ask for
  the microphone again. Any other window (another tab, another device, a copy of this tab) presses Join, which takes the
  place over.
- **Who is in voice** for the others is the server's to say (`places`, server/chat.ts), by player. The place of someone
  whose connection drops is held for ten seconds, and they are listed as away until their window says it is in voice
  again. As the server stops, the places are kept for the next one, which holds them for thirty seconds from when it is up
  (`RESTART_HOLD_MS`): a deploy puts nobody out. After a crash there are none: the copy kept for one is up to half a
  minute old, and somebody may have muted themself since. The host's switches end a place, held or not, and a window
  that missed it is told as it is back.
- **How voices travel.** A WebRTC mesh, audio only: every pair of players in voice has one direct peer connection (15 for
  six of them), so each can see the others' network addresses. Offers, answers and ICE candidates go through the game's
  websocket (`{ t: 'signal', to }`, `to` a player's id); the server forwards them only between two players of the same
  table whose windows are both in voice, stamps the sender's id, and never looks inside. The player with the lower id
  makes the offer. The microphone goes out through a Web Audio gain and a gate (an AudioWorklet) in the context made at
  Join; where there is no running context it goes out as it is. A context that is not running (made by a page loaded
  again, with no click; stopped by a phone that was locked or took a call) is asked to run again when it stops and at
  every press until it does, and the microphone goes through it from then.
- **No relay (STUN only).** Peers find each other with public STUN servers (`ICE_SERVERS` in client/voice.ts). That works
  when at least one of the two can be reached directly, as on most home networks. Two players who are both behind strict
  NATs or firewalls (some company, campus and mobile networks) will not hear each other: that needs a TURN relay, which
  costs bandwidth and is not set up. The place for one is the server's `ICE_SERVERS` setting (`.env.example`), which it
  passes on to every window: its name and password with it, so only ones that soon run out.
- **Host switches.** **Allow text chat** and **Allow voice chat**, each with a second switch for those only watching, all
  on at first. They are under **Host** in the settings of whoever hosts, at any time; nobody else sees them. Text off: the
  server refuses messages and the chat is put away; the lines a window has are still there when it is switched back on.
  Someone watching who may not type can still open the chat to read. Voice off: everyone it is off for is out of voice at
  once and the headset is gone; switching it back on lets people join again, nobody is put back automatically.

Voice has been checked in headless Chromium with fake microphones only (connection state and audio packet counters, not
by ear), and not in Safari or Firefox or across real networks.

## Project layout

The files to start from; the rest are named where they come up, and each opens with what it is for.

```
shared/   used by both halves: pure TypeScript, no IO, RNG injected
  engine.ts     the rules: the deal, every move, the end of a round, scoring, what each player may see
  protocol.ts   the messages between client and server, their limits and validation
  types.ts      Card, GameState, Intent, RoomView
  table.ts      the felt everyone shares: its shape, the size of a card, the places a centre pile may lie
  settings.ts   faceDown: the small-table rule, how many cards each work pile buries
  chat.ts       chat and voice messages, their limits and validation
  feedback.ts   a report from the bug button, as it is sent: its shape and its limits
  paths.ts      every HTTP path the server answers
  build.ts      the build's id, in its page: which build a page is, and which the server serves
  tops.ts       the middle's piles a moment ago (PICKUP_GRACE): what a card taken up was racing for, kept by the window and the server
server/   Node http + ws
  room.ts       one table: seats, host, rounds, intent handling, the deal, start and grace timers, bot timers, the relay of card positions, snapshots. No IO.
  bot.ts        the bot's whole brain: chooseIntent, a pure function from its redacted view to one intent
  chat.ts       one table's chat as it is passed on, rate limit, host switches, voice presence and signalling relay. No IO.
  index.ts      http server, websocket upgrade on /ws, room registry, static files from dist/, /healthz, /tables (the home page's list) and /tables/<code> (whether an invite link's table is there), /api/auth, /profile, /stats and /stats/<handle>
  db.ts         what outlives the process: the one SQLite file, and the tables of ours in it
  forget.ts     what goes with an account, both as it goes and at the next boot
  accounts.ts   signing in with Google, a code by email or a password (Better Auth): the only file that knows how
  profile.ts    /profile: one's own name to go by, and one's account deleted
  stats.ts      /stats: one's own record; /stats/<handle>: someone's page, their record and yours against them
  rounds.ts     every round played to its end, kept; one person's record of them, and how they have done against another
  reports.ts    what players send with the bug button, kept until it has been passed on
  guard.ts      what every message, timer, snapshot and socket close runs inside: a throw is logged, and every other table carries on
client/   Vite + React
  net.ts        the websocket store and prediction
  address.ts    the address: what each path is, and the one place it is written
  who.ts        who this browser was last told is signed in: the one record of it, for all its windows
  view.ts       what is up (a table, the decks page, the home page and its pad's side), from the address, the table and who is signed in
  layout.ts     pure geometry: where everything on the felt goes for a window size
  Table.tsx     the table during a round
  hand.ts       pure: what a press, a move, a release or a tap does to the card in your hand
  App.tsx       the shell: the home page or the table, and the line's card over either
  Home.tsx      the home page
  Lobby.tsx     the table's sheet before a round
  Sheet.tsx     the score sheet
  prefs.ts      your settings, and reduced motion (`calm`, the system's)
  styles/       the stylesheet, one file per screen or part
scripts/  what a deployed server may need run by hand (in the production image)
lab/      code the game never runs: hand-run tools, measurements, work in progress; lab/README.md lists them
```

Dependencies at runtime: `ws`, `better-auth` (accounts), `sharp` (pictures people put up of themselves), `web-push` (Beacon's pings) and `tsx`
(runs the TypeScript server directly, so there is no server build step). `react`, `react-dom` and `motion` (card
animation) are the client's, built into `dist/`, so they are development dependencies. (The image still gets `react` and `react-dom`, as optional peers of `better-auth`.)

## Hosting

**What the game needs.** One long-lived process that holds websockets open and keeps every table in memory. All players of a
table must reach the *same* process, because that process's event loop is what orders their moves. Load is tiny: a snapshot
is a few kilobytes and a busy table is a few messages a second.

### What runs: one Fly.io machine per app

- Two apps, each one `shared-cpu-1x` machine serving the built client and the websocket from the same origin: `nertz` and
  `nertz-staging`. The `Dockerfile` and `fly.toml` are their whole configuration: port 8080, health check on `/healthz`,
  connection-based concurrency.
- `.github/workflows/deploy.yml` runs the checks on each push to `staging` or `main`, then deploys staging or production.
  If the live server says it has had trouble keeping games, or has no database, the deploy waits up to 90 minutes for
  no game on, or for that server to be keeping games again. On `main` it waits the same way if this build cannot read the tables the live server keeps (its `kept`
  on `/healthz`, against `scripts/kept.ts`). An upgrade alone never delays the deploy. A game counts while someone
  is connected to a table that has dealt, even between rounds. Three unanswered checks in a row let the deploy go ahead.
  Each app has just one machine (`--ha=false`), since two would split tables across processes.
- An idle machine is suspended, memory kept (`auto_stop_machines = "suspend"`), and resumed on the next request. Fly only
  suspends a machine with no open connections, and every player at a table holds a websocket, so a game in progress keeps
  it up.
- **What a deploy or restart does to live games:** the process is replaced, and the tables come back with it. Told to
  stop (SIGTERM or SIGINT; `kill_timeout` in `fly.toml` gives it time), the server pauses every round, writes each open
  table to the database on the volume (`room`, one row of JSON a table: seats, cards, scores, chat switches, who is in voice; no card in
  hand, no timer) and closes every socket saying why. The windows say "Updating the game…" (for two minutes at most,
  then that the connection is lost) and keep trying; the next server brings the tables back with everyone away,
  and each window sits back down by its token, signed in or not, at a round still paused: anyone in it unpauses. A
  window whose page is not the build the server serves (the build's id is in its page, `shared/build.ts`; the server
  says its own to every socket, and on `/healthz`) loads the page again, once for that build: at no table as soon as it
  is told, at a table as it sits back down. Every 30 seconds the server also writes each table that changed, even
  in the lobby or between rounds. Changes to accounts and switches between public and private are written at once.
  As a round ends the server records it first, then saves the table with its new sheet. If only the record made
  it to disk, the round may come back in play, but the same round of the same sitting counts only once.
  A table nobody comes back to is forgotten as ever. A change
  to what a table keeps puts `KEPT` (in `server/room.ts`) up by one and adds to `UPGRADES` how a table of the last
  version becomes one of this, where it can: a table kept by a server from before is brought back upgraded, and one
  that cannot be is not brought back. A table from a newer build stays on the volume untouched, its code still taken.
  (A field a table may be without, and that the last version passes over, leaves `KEPT` as it is: then a deploy can be
  taken back too. The places in voice are one.) The same change deletes every upgrade from a version older than
  production's (the `kept` on its `/healthz`). With no database (no `DATA_DIR`), every table and score is gone, as before.
- Outgrowing one machine (unlikely) means routing by table code, for example with Fly's `fly-replay` header, so that a table
  always lands on the machine that owns it.

### If a release goes wrong

The way to put a bad release right is another change through staging. Never put the old image on the upgraded
volume or run an old Deploy job again. That job builds the old commit. The old code can lose open tables, leave a deleted
player's name on a score sheet, show the wrong part of a picture or fail to take down a real game. Take a volume snapshot just before a release
in case the file is ruined. Restoring it loses everything written since and can bring back deleted accounts. The game
keeps no list of deletions, so there is no way to tell from the snapshot which accounts those were.

Fly goes by the HTTP status of `/healthz`, which stays 200 so that players can get back to the one machine.
After the switch Deploy reads the answer too. On either app it fails if `ok` is false or `database` is anything
but `open`, and leaves the new server running.

- With `failed` the log says `nothing is kept: the database could not be opened`, followed by the reason. Guests
  can play, but their rounds are lost. With `off` no database was asked for. Both apps should have `DATA_DIR` set.
- With `lost` the file went away or the server failed to keep a table or a round. The log says which write failed.
  Later writes may work, but only a restart clears the warning.
- If the database opened but sign-in failed, the log says `accounts are off` and why. A table brought back meanwhile
  keeps whose hands are whose.

If the wait before the switch runs out, the old server is still up. Once no game is on, start a new run of
Deploy in Actions on the latest commit of the branch.

### Previews

- Every pull request into `staging` from a branch of this repo (not a fork: those get no secrets) gets its own app,
  `nertz-pr-<number>`, at **https://nertz-pr-&lt;number&gt;.fly.dev**. `.github/workflows/preview.yml` runs the checks and
  deploys the merge of the PR into staging on each push (and when a PR is retargeted onto staging, as a stacked one is
  when its parent merges), and keeps one comment on the PR with the address.
- Set up like the real apps (the same `fly.toml`, with `--app`): one machine, suspended when idle,
  and a 1 GB `nertz_data` volume at `/data`, so accounts, pictures and anything else kept outlive pushes to the PR. The
  workflow makes the volume once, before the first deploy, since a mount added to a machine with no volume destroys it.
- If a deploy fails because the preview's Fly host has no room ("insufficient memory available … on the current host"),
  the workflow starts the preview over: it destroys the machine and volume, makes a new volume seeded from staging as
  for a new preview, deploys once more, and says so on the PR comment. Anything made on the preview before is gone.
- A new preview starts from a copy of **staging's database**, taken once, after its volume is made: read-only
  from `nertz-staging` (never `nertz`), scrubbed on the runner of every session, sign-in code, account token and Beacon
  subscription, then put in place and the machine restarted. Accounts, profiles, rounds, hands and reports come over, and people's
  pictures (`pictures/`) with them; the originals those were cut from (`originals/`) and report screenshots do not, so those are missing there. Until the copy is in place the app has
  an `UNSEEDED` secret, so a run cancelled by the next push leaves the copy to that run. If staging cannot be reached,
  the preview starts empty, with a warning on the run, and the next push tries again (over anything made on it since).
- Closing the PR destroys the app, and with it its volume ("When you destroy an app, you delete its volumes and volume
  snapshots": [Fly, Delete an app](https://fly.io/docs/apps/delete/)). `.github/workflows/preview-sweep.yml` destroys,
  daily, any `nertz-pr-<number>` whose PR is closed, in case a teardown failed. (Scheduled runs start once it is on
  `main`; before then, run it by hand from the Actions tab.)
- Staging has made-up accounts to try things out with (server/seed.ts), made afresh at each of its boots (`SEED=1`,
  `deploy.yml`), so every preview has them too: **https://nertz-pr-&lt;number&gt;.fly.dev/dev/as/main** (or staging's)
  signs you in as Main, with a picture and people followed and following (or, on the sign-in screen, email, Use a password, then
  `main@seed.test` and `seed`; a preview gives them it back at boot, its copy having had every password taken out). There, `/dev/as/` signs in only as one of
  these, never as anyone real, and a handle someone real has stays theirs (the made-up one is `seed-<handle>`).
- What does not work there: **Google sign-in** (Google only sends people back to redirect addresses registered in advance,
  and one cannot be registered per preview; sign in by emailed code instead, which needs `RESEND_API_KEY`).
- **Feedback** from a preview is delivered as production's is (`FEEDBACK_WEBHOOK`, `LINEAR_*` or `PLANE_*`, and `ANTHROPIC_API_KEY`,
  from the repo's secrets), its title marked with the preview's name, like `[FEEDBACK] [nertz-pr-123] ...`.
- What works there and on staging, never on production: the aids for [trying things out](#run-the-two-window-demo) (`?setup=`, Shift+D,
  Shift+N, Shift+B). Both deploy with `--env TESTING=1` (`preview.yml`, `deploy.yml`); production never has it.
- Setup, once:
  1. `fly tokens create org -o personal -n "nertz previews"`: a token for the whole org, since app tokens cannot make
     apps. (It can also deploy or destroy `nertz` and `nertz-staging`; the workflow only ever names `nertz-pr-<number>`.)
  2. Add it to the repo's Actions secrets as `FLY_API_TOKEN_PREVIEW`, the whole string, `FlyV1 ` and all.
  3. For email sign-in, add `RESEND_API_KEY` as well (and `EMAIL_FROM`, if not the default sender). Without it, a preview
     has no accounts, only play.
  4. To be an admin there (Played), add `ADMIN_EMAILS` as well: the same addresses as staging's, comma-separated.

Any other host works if it runs the `Dockerfile` as exactly one always-on instance, with websockets and a lasting disk at `/data`.

## Known limits

- **Someone who never comes back** is stood up when the next round's play opens, and stays on the table's list,
  watching, until they press Leave, whoever deals sends them away, or the table expires. Someone connected but not
  looking is not away: only whoever deals can stand them up, and if that is the one not looking, nobody can.
- **Every table is on the home page, unless its host makes it private.** **Tables** lists, to anyone, each table someone
  is at just now (twenty at most, the idle ones last): its code, the names at it, and its round. A new table is
  listed only once it has been open 8 seconds, so a host who ticks **Private table** (in the settings, under Host, at any
  time) before then is never listed. A private table is left off the list and out of its count, and its code still lets
  anyone in; made public again, it is listed at the next look.
- **An abandoned lobby lasts a minute.** If you open a table and everyone's connection drops for more than a minute before
  the first deal, the table is gone and the invite link reports no such table.
- **Only the dealer can start.** Once the cards are dealt the table waits for the dealer's Start with no time limit. If
  the dealer is connected but not looking, everyone waits; the role passes on only when their connection drops.
- **Leaving during a round** is in the menu (☰), and asks twice: whoever leaves does not come back
  to their cards. Between rounds the lobby and the results sheet have their own Leave. Closing the tab holds the seat.
- **Fonts come from Google Fonts** at runtime. Offline they fall back to system fonts; everything still works.
- **Small screens.** Laid out for phones, upright and on their side, as well as desktop windows, and checked in windows
  from 320 x 568 to 1920 x 1080 with 2 to 10 players.
- **The middle is not turned to your chair.** Every pile is at the same place of the felt for everyone, so a pile
  that is right in front of you is at the far side from the player drawn opposite you, although on their own screen
  it is right in front of them too. It is what makes "is there room here" the same question on every screen.
- **Another player's card is not drawn where it is at first.** Where it is on its owner's screen on the way (coming up
  from the bottom of theirs) says little about where it is going from your seat; so it is drawn coming from their
  hand towards its pile (an Ace: towards the felt), and only after a moment over the felt (0.6 s; an Ace 0.15 s)
  does it move over to where it really is. A card held there longer can be seen to turn as it does, since for a
  player across the table their left is your right but the felt is the same way round for both of you.
- **The felt has one shape per table size** (2.8 times as wide as high up to three players, 2.2 times from four
  on), the same for every window: a window much taller or wider than 16:9 leaves some of its room unused, and a
  window narrower than 1280 px leaves the felt little between the side hands.
- **Very long work piles.** There is little room between your hand and the felt, so a long pile is squeezed
  rather than rising: at 1280 x 720 a pile of two face-down and ten face-up cards shows its newest five or six cards
  with the whole rank, and the oldest as slivers about 11 px tall, which are hard to read and to grab.
- **The open chat** lies over a neighbour seated at the left edge. Close it to see them.
- **The labels at the end of the round are tight with five or six players at 1280 x 720.** Six piles and six labels
  (176 px wide each) share the felt with the wash, so one or two labels sit above or below their pile, or half a
  label higher or lower beside it, instead of level with it; each has its player's colour chip. Label placement is
  checked for 2 to 6 players at 1280 x 720 and 1440 x 900, and for 7 to 10 at 1440 x 900; at 1280 x 800 with ten, and in a smaller window, labels may overlap something. The
  NERTZ! stamp across your own hand is large and stays up through the sequence.
- **The wash is two canvases.** At the end of a round up to ~300 card backs move, so they are drawn on canvases rather
  than as elements: the sorted piles on one, and over it the wash and the cards on their way out of it. A frame draws
  only what has changed since the last (`redraw` in `client/Finale.tsx`): nothing while the wash lies still, one card
  for each that lands on its pile, and otherwise only the boxes where a card moved, with whatever reaches into them.
  The result is the same picture, pixel for pixel, as drawing every card afresh (checked at 1x, 2x and 3x). With a GPU
  either way is cheap. Without one a turned card costs about what it has pixels: 170 cards drawn afresh take about
  55 ms at 1x and 160 ms at 2x in headless Chromium on a 2-vCPU server, and that was paid every frame. Measured there
  with 6 players and ~170 cards in the middle, the sorting went from about 10 frames a second to 26 to 35 at 1x. While
  every card moves (the piles spread out) there is nothing to save, and without a GPU those frames come slowly: the
  wash is drawn sharp on every machine, never at a lower resolution to keep up.
- **The deal** is drawn from where each stock lies, and only the cards that leave it move (23 per player, 20 under the
  small-table rule); the rest stay: they are the stock. Resizing the window during the deal moves each deck, and the cards already out, to the new layout
  and the deal carries on. In a background tab the browser slows timers, so cards can leave the deck late there. The
  turn-over arrives with the snapshot that ends the deal, so on a slow connection it is late by that connection's
  latency.
- **A round nobody ends.** If every card is played and nobody presses NERTZ!, the round just sits there. The call is
  deliberate by design. (A table that is jammed for good ends by itself, 2 seconds after the last move.)
- **After a server restart** the tables are back, their rounds paused (see [Hosting](#hosting)). Where one is not (no
  database, or a crash before it was first kept), a reconnecting window is told its table no longer exists and is put
  back on the home page with the code filled in; somebody has to start a new table.
- **Bundle size** is about 460 kB (160 kB gzipped), a third of it the animation library, plus 39 kB of sound files
  (the smallest recordings are inlined in the script).
- **Sound needs a first click or key press**, like all audio in a browser, and the recordings load at that moment. If the
  very first thing you do is something audible, it may be silent.
- **In a very small window** (roughly under 700 px wide or 520 px high) the menu button, bottom left, can sit
  over the line of text under your nertz pile.

## Accounts

Nobody has to sign in. At the top of the first page's pad, someone signed out is a **Guest** (a grey figure, and the
word), with a **Sign in** button beside it, and writes the name they play under on the line below (one the browser
remembers goes straight to it). Signing in
is with Google or with their email (two equal buttons; the email one opens in its place into the address and Send code,
or, by Use a password under it, the address and the password: it opens at the password in a browser where one was last signed in with, or set).
Someone who has just signed in with a code and has no password is offered one, in a highlighted line on their page. They are then known across tables and visits. Signed in, their
picture (or initial) and name take the Guest's place, and pressing them turns the pad over to their page: the name they go by and, under it, their page's address (`/u/<handle>`), their record over the rounds they played
signed in, and signing out. The pencil in its corner puts what is theirs to change in the record's place, until Done: their
picture, their name, their page's address (a new one is asked for with Set, Enter or Done, and says Taken, or Failed, when it is
not had), their email (a code is sent to the new one and typed back; the old one is told what it is now), their password (setting or changing it signs them out
everywhere else; one typed is set by Done too, and Done waits for whatever it keeps, and stays if any of it could not be), a **Private** switch, and deleting their account. Before either their email or their password is changed they type the password they have, or a code sent to their email, whose email says which it is for and which is good for that alone (someone who can do neither has to ask an admin). A first password is set without that by whoever has signed in in the last ten minutes. A changed email stays changed when they next sign in with
Google, which goes by the Google account and not its address. The pad turns over like a card,
to their page or the way in and back again: going deeper (the way in, your page, a list or a real game on it, a player
off one) its right edge lifts and it turns over to the left, and back out it turns the other way, the browser's back
too; from Following to Followers, as deep, the other list simply comes up (and with reduced motion, any other side does). Turned to their page,
the address is their page's (`/u/<handle>`, and it follows a handle changed there): the browser's back turns it over again, and that address, opened by them
signed in, is the home page with the pad turned to it. The address is the only thing that says the pad is turned to
their page (`client/address.ts`); signing out of it, or deleting the account, goes back to `/`. Turned to the way in, the
address stays as it is (so Google comes back to it), and the browser's back turns the pad back to the form. At a table the
address is the table's (`/?room=<code>`): wherever the browser's back or forward lands, it is put back, so a reload sits
back down. Only `client/address.ts` writes the address, and `client/view.ts` alone says what is up from it.

Everyone signed in also has a page for others to see, at `/u/<handle>`, the home page with the pad turned to it: their name and their picture (their initial without one; Google's is put up for them the first time, below), their record, and under it the
record of whoever is looking against them. Only someone signed in can see it (anyone else is shown the way in, on the pad, which
comes back to it). At a table, someone signed in sees the names of the others signed in there as links to their pages,
in the lobby and on the score sheet; each opens in a tab of its own, so the table stays where it is. A page made
**Private** is its owner's alone: to anyone else it is not there (the same 404 as a handle that is nobody's), and their
name at a table is no link, from the moment it is switched on (tables they are at are told at once).

### What is kept

One SQLite file, `nertz.db` under `DATA_DIR` (`server/db.ts`), opened with Node's own `node:sqlite`: nothing to compile.
Without a `DATA_DIR` (in production; in dev it is `./data`) nothing outlives the process and nobody can sign in. If the
file cannot be opened the game runs without it, and the log says so (`nothing is kept: ...`). The boot line ends
`, keeping rounds` or `, keeping rounds and accounts`.

- **Rounds** (`server/rounds.ts`): every round played to its end, by anyone: when, at which table and in which sitting
  at it (`game`: from the table's opening, or its last start-over), how it ended, how long it took, each hand's score,
  who played it within the sitting, the name it was played under and whether they had left before the end, and each snipe (who sniped whom, with which card). A hand played signed in also
  carries the account's id. A hand nobody played (no move, draw or card taken up in the round: idle, or gone unnoticed) is
  left out, and so is any snipe of it; a round with none played is not kept. A round left unfinished (everyone gone for good) is not kept; one under way as the server stops comes back with its table, and is kept once it is played out. Tables of ours are made by the list of migrations in `server/db.ts`: to change one, add an entry.
- **Tables** (`room`): every open table, as a restart brings it back (see [Hosting](#hosting)); gone with the table.
- **Round logs** (`round_log`): how a round was played, move by move; the oldest go as room is needed.
- **Offline sittings** (`offline_sitting`): which account a sitting played offline belongs to.
- **Real games** (`real_game`, `real_player`, `real_score`): games with real cards, written down by someone signed in, and who took themselves off one.
- **Follows** (`follow`): who follows whom.
- **Browsers** (`device`): where Beacon's pings go, for whoever has Receive on there, for as long as they are signed in there.
- **Reports** (`server/reports.ts`): what players send with the bug button (see [Feedback](#feedback)).
- **Accounts**: Better Auth's own tables (user, session, account, verification), which it brings up to date on boot:
  who signed in, as Google or their email says. Deleting an account takes its sign-ins with it.
- **Profiles** (`profile`): who someone is at the table, theirs to change: for now the name they go by (null until a
  new email account chooses one). Made with the account (from Google's first name), and gone with it. With it its
  `handle`, naming their page (`/u/<handle>`): made from the name they go by (`Zoë Q` is `zoe-q`; `ada-2`, `ada-3`, …
  where it is someone else's or kept for the site), or for a profile with no name, six letters and digits drawn at
  random (`k3f9x2`: none of 0 o 1 l i) until the first name it takes, which it then follows. Theirs to change for one of
  their own (`handle_chosen`), after which nothing makes one for them again. A handle is 3 to 20 lowercase letters and digits with
  single hyphens between them, nobody else's and none of the few kept for the site (`RESERVED_HANDLES`,
  `server/accounts.ts`); a changed one frees the old, whose links then lead nowhere (no aliases). Profiles made before
  there were handles are given theirs when the server starts, made the same way (the first to have signed up has the
  name's own). And whether that page is `private` (off unless they switch it on), and their deck style,
  with whether they have **Nertz on left**.

Who someone at a table is signed in as is what their socket's cookie said as it opened, and a hand belongs to that signing
in, kept with the seat whether its player is there or away (`SignedAs.session`): once it is over, signed out in whichever
window or run out, the hand is nobody's, on the table and on the record alike (`Room.lapse`, at each sign-out, once a
minute, as a round is scored and as a kept table comes back). The socket is told (`welcome`), and everyone at the table
sees a guest, themselves too (`PlayerView.guest`). Someone signed in goes by their account's name there. A window that
finds someone else signed in than its socket says opens it anew (client/account.ts), and says it is only coming `back`:
it keeps its seat, and the hand goes on as whoever it is now, by their name; or as a guest's, if they are at that table
already in another window, which is left alone. Who they are is never sent to anyone else: the room tells someone signed
in only where the others signed in have their pages (`PlayerView.handle`), unless a page is private, and a guest not even
that. Only a socket opened from a page of ours (its `Origin` is `PUBLIC_URL`) is signed in as anyone: from any other page
it is a guest's. The same account come to a table from a second window (or device) is one player there: the newer window
takes them over and the older is closed (`Room.join`). Whoever else that window was at the table gives their place up, and a
table they hosted is still theirs. So a round has at most one hand of an account, and the database
holds it to that: someone who has left with a hand still in the round counts, so another window with a hand in it that becomes them is a guest
until that round is scored, and should two hands of an account ever come to the record, the second is kept as nobody's (`Rounds.keep`).

`GET /stats?among=all|humans|mixed|bots|real` answers whoever asks, by their cookie, with their own record (`Stats`,
shared/types.ts) over every round, or those of one kind (`GAME_KINDS`, by who held hands in the round, a guest counting as
a person): no bots (humans; a round played alone is one too, though nobody is beaten in it), two people or more and bots
(mixed: you, someone else and bots), or one person or none with the rest bots (bots: you alone with bots). Real life
counts the scores written down for finished games played with real cards, apart from every round played here.
The choice above the figures is remembered in the browser, and until one is made it is Humans. While the next
figures are on the way, the last ones for that page stay up, dimmed. They go if the answer fails.
A record counts rounds played, rounds won, rounds they called Nertz in, points and
cards played to the middle in all and the most of each in one round, nertz cards left in all, how far ahead they finish,
snipes made and suffered, and (but for `humans` and `real`) how they have done against each level of bot (`BotMatchups`). 401 for nobody signed in; 404 where there are no accounts. How far ahead is the share of
the others in a round who scored less, a tie counting half, averaged over the rounds with someone else in them: 1 for
first, 0 for last and ½ for the middle of a table of any size (an average place would mean something else at two than at
six). Your page shows it as a percentage, and the sums as so much a round.

`GET /stats/<handle>?among=...` is someone's page (`Page`): the name they go by, their picture, their record, and the asker's against
them (`Versus`: the rounds both played signed in, how many each finished ahead in, and in those with nobody else in them (`alone`: shown as 1v1 beside your names, once there are any), the edge (how far ahead of the other the asker finished on average: the places between them over the table less one, a tie counting half, shown as a signed percentage), and each one's points over them; null
on one's own page). The handle may come in any case. 401 for nobody signed in, before anything is looked up, so nobody else can tell whether a handle is
anyone's; 404 for a handle that is nobody's (an account deleted takes its page with it), and for a private page asked
for by anyone but its owner, so that it cannot be told from one that is nobody's.

A round on your own counts for your points and averages. Only a round with someone to beat counts for W–L. Beat the
best of the other scores, or match it, and you win: a shared first is a win for each. Against one person it is their
score alone you have to beat, and to match it is a tie. Ties go between wins and losses (W–T–L). Press the figure, or the word over either list
of people, for a win percentage, a tie counting half. One choice, kept in the browser, for all of them.

`GET /profile/people` asks who you follow and who follows you. Following and Followers alone ask for
`?versus` too, your record against each of them over the rounds played here. Someone whose page is private has
no handle in the list and no figures. You can still unfollow them in Following. The game asks
first, as you cannot follow them again while their page is private.

Rounds played offline count too, for whoever was last signed in in that browser as the round ends, whose name the table shows (a sign-in that was good is trusted
offline: there is nobody to ask), or with nobody signed in as a guest's, like a guest's round online, unless **Save stats** (in the settings while offline, when someone was signed in
there last; on unless switched off) says not. They wait in the browser (`client/record.ts`) and go as soon as there is a network,
without going back online: the server takes them for that same account if it is signed in there; another account's wait for theirs, and a guest's go whoever is signed in, and stay a guest's. **Sign out** beside Save stats forgets the
account there (what is played after is a guest's; what was kept waits for it), ends the browser's notifications, and signs it out at the server once that is back. `POST /stats {id, account, at, round}` takes
one, for the cookie's account: 401 for nobody signed in and 409 for someone signed in who is not `account` (it keeps
waiting), 400 for anything but a round of one person and bots that holds together (it is dropped), and the person's
hand is the account's whatever was sent. A guest's says `account: null` and comes with no `x-nertz-as`: the cookie is not looked at, and its rate is its address's. Its log goes with it only if it plays back on the server's engine to the end
and the scores sent; any other, the round is kept without it (and in the browser, short of room, the oldest logs give
way, never a round). A round sent twice is kept once (`round.offline`, the browser's id for it),
and both times answered 200. Played with nobody but bots, they count as such: in All and Bots, never in Humans or
Humans and bots. Whatever sitting one names, it is kept as one of the account's own (a guest's, under an id made from the browser's), so nobody's rounds go into someone else's.

`/profile` is one's own profile, by one's cookie (`server/profile.ts`): `GET` it (or, for nobody signed in, just the ways
in: a 200, so that a guest's page load logs no error); `PUT {name?, handle?, private?, beacon?}` a new name to go by, a handle of their own (in any case: kept in
lower), whether their page is private, their Beacon (below), or any of them together (anything else, or none, is a 400; a handle someone else
has, or one kept for the site, is a 409, and then nothing is changed); `DELETE` the account. Changes are taken only from `PUBLIC_URL`.
Deleting takes the profile, the user, its sessions and its link to Google in one transaction, and leaves their hands and
reports kept as nobody's, with no name to them (`server/forget.ts` says, for each thing above, whether it goes or stays as nobody's); any table they are sitting at plays on with them as a guest. Someone who
asks with the bug button instead (`public/privacy.html` says they may) is deleted by hand: with the database open, run
the statements of `server/forget.ts` and the two deletes in `server/accounts.ts` for their id in one transaction.
At boot the server uses the same rules to clear what an older server left of anyone gone, and removes pictures
and originals no profile names. If either fails the server logs it and carries on. It skips both on a database
from a newer build.

Who is signed in is written down once in a browser, for all its windows (`client/who.ts`, `nertz.account`): as one of
them learns that it is someone else, or nobody, or changes something of the account's, the others ask the server for
themselves, and each does as it comes back in front. Only that answer says who is signed in, and all that goes by it is
told in one way (`onWho`); the answer to a change touches only what was changed. What a window asks is asked for whoever it shows: it says who (the header `x-nertz-as`, `AS_HEADER`), and where
somebody else is signed in by then it is a 401 and nothing is done, and the window learns who it is. A
change that does not say is refused. Signing out is `DELETE /profile/session`:
it ends the signing in the window means (`?of=`, its id, as `GET /profile` said it), if the cookie is that same person's, and
no other: one of theirs begun since stands; until the server has taken it, the browser keeps which it owes (`nertz.signOut`). The cookie is left, good for nothing. What is kept for an account and not at the server yet (a deck
style, a real game being written) is kept under its id, waits for it whoever is signed in meanwhile, and goes with the
account when that is deleted.

### Beacon

When someone signed in sits down at a table, those who follow them can be pinged, and the ping opens that table
(`server/beacon.ts`). Both halves are off until turned on, in **Settings** in the menu, under **Notifications**:

- **Send to** chooses who can hear when you sit down. **All followers**, **Mutuals** (only followers you follow back) or **Off** (the default).
- **The bell beside Notifications** turns notifications on or off in this browser (web push: one browser is one account's at a time, and
  that stops once someone else is signed in there, or nobody, signed out in any window, offline too: `settlePush`. The server takes a browser as
  that of the signing in it was turned on in, asks again as each ping goes out, and forgets it once that is over; it is told again each time it is known who is signed in; at most `MAX_DEVICES` to an account). It is off once either end has let go, and until one has, says so and tries again. Turned on, it shows a notification at once ("Notifications are on"): a device that hides
  them says so nowhere else. On an iPhone the game has to be on the Home Screen first, and tapping the bell shows how.
- **Following** has a bell beside each name. New follows start with the bell on. Tap it to mute someone while keeping the follow.
  The bell in the header lets you turn all current bells on or off. To hear only about Rosie, turn all bells off and then turn Rosie's back on.
  You can also change a bell on a profile or beside Follow at the table. Tap an opponent’s name during a round to find both controls.
  Bells apply across devices. They never enable notifications on a device or reveal who the other player has chosen to notify.

`GET /profile` includes `bells: true` where notifications are available. Each follow has its own boolean `bell`.
`PUT /profile/people/<handle>/bell` takes `{bell: true | false}` and returns the updated list.
For a private page use `private/<unfollow>` in place of the handle. `PUT /profile/people/all/bells` takes the same body
and changes all existing follows for this account. Unfollowing clears the choice.

A ping goes out when someone with their Beacon on comes to a **public** table with a seat free, by opening it or
joining it: never for a private table (a new table's first eight seconds, its host's time to make it private, are
waited out first, as for the home page's list), never for a full one, never from or to a guest, never from someone whose page is private, and never to someone at that table already. Each follower is
pinged of any one person at most once an hour, however often they leave and come back (`PING_EVERY_MS`; counted in
memory). One none of whose browsers could be reached was not pinged, and is the next time. A browser that cannot be reached just then gets it within ten minutes or not at all (`PING_KEPT_S`). Each one sent is a line in the server's log.

What goes out is not that one sitting down but how things stand twenty seconds after it (`PING_WAIT_MS`): everyone
the follower follows who is at a table they may be called to by then, and whose Beacon reaches them (`{title, body,
url}`). So four who sit down together are one ping, "Ada, Bob and 2 others are playing", by the names on their pages;
and if whoever came has gone by then, there is none. It leads to the table if they are all at one (`/?room=<code>`: in
the window already at that table, else a new one, so that no other game is left), and to the follower's own Following
list, which says who is where, if they are at several. A browser shows the one notification, which each ping writes
over (`public/sw.js`), so there is never a pile.

How far apart the pings someone gets are is theirs to say, in Settings under Notifications (the stopwatch beside the
bell, there while the bell is on: off, or 15 minutes, an hour or three hours; `PUT /profile {gap}` in minutes, one of `PING_GAPS`; `profile.ping_gap`). It
is for the account, whichever browser the pings come to, and whoever they are of. A ping due sooner is not lost: it
waits until then, and says how things stand by then, like any other, so one that would by then be of nobody is not sent.

What it says is kept true. While someone has been pinged, the server looks again every thirty seconds
(`PING_CHECK_MS`) at how things stand for them, and once that has been otherwise than their notification says for two
minutes (`PING_GONE_MS`: a window that dropped and came back is nothing to say) it is written over, with who is
playing now, or "No one's at a table now", after which nothing more is sent until the next ping; but that is never
said to someone at a table themselves, any table (theirs is no news), who is just sent nothing more. These are `quiet`:
they make no sound, count against nobody's hour, and where the notification is no longer showing (tapped, put away,
or the game opened, which clears it: `client/push.ts` `seen`) none is left showing. A phone shows something for every
push it is sent, so even then one is shown, and closed at once. None goes to an iPhone (a browser reached through
Apple's push service), which makes a sound for every push whatever it is asked: there the notification says what it
said until the next ping, or the game is opened. And the server sleeps with nobody connected at all, so the last to
leave is often not told of; one it only finds out long after is not sent.

Pings need a pair of VAPID keys (`npx web-push generate-vapid-keys`): set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`,
and `VAPID_SUBJECT` if the push services should write to somewhere other than `PUBLIC_URL` (a `mailto:` or `https:`
address). Without the keys, or with two that are not a pair (the server says so as it starts), there is no Beacon: nothing of it is shown, and nothing is sent (`GET /profile/push` is
404). A PR's preview makes a pair of its own, once (`.github/workflows/preview.yml`), so pings can be tried there. `PUT /profile/push` takes a browser's `PushSubscription`, signed in, at one of the push services it knows (`PUSH_HOSTS`);
`DELETE /profile/push {endpoint, of}` forgets one of the account `of`, as the server does itself when a push service says a browser is gone.
`PUT /profile/push?moved`, with the address it had as `was`, is its service worker's (public/sw.js): the browser goes on taking the pings it took,
of whoever it did, and one that took none is a 404.

### Signing in

`server/accounts.ts` is the only file that knows how: it hands the work to [Better Auth](https://better-auth.com), which
does the exchange with Google, sends and checks codes by email (its `emailOTP` plugin, sent through Resend), keeps the
session in a cookie, and keeps its tables in the database. Someone stays signed in for 90 days from when they were last
here: `GET /profile`, which every window asks as it opens and as it comes back in front, makes the session's row and its
cookie last that long again, once a day at most (`comeBack`), and nothing else does. Everything of Better Auth's is served under `/api/auth`. One
email address is one account whichever way someone comes in: Google's word for an address and a code sent to it are both
proof of it. A code is six characters, each an A, 2 to 9, J, Q or K, good for ten minutes and three tries, kept hashed, and asked for at most three times a
minute from one place; any one address is sent eight a day at most, whoever asks (`CODES_A_DAY`), which caps the guesses
at it from everywhere together. A code Resend will not take is said to be unsent (502), and does not count. An account
made by email takes no name or picture from the request that makes it: only Google's are kept. A password (Better Auth's
email and password, its hash in its `account` table) makes no account: someone signed in sets one on their page, and
signs in with it from then on; tries are limited by place and, like codes, by address, where only wrong ones count
(`PASSWORD_TRIES_A_DAY`).

Accounts are **off unless set up**. With any of the settings below missing, `/api/auth` answers 404, and the client
takes that to mean there is no signing in and shows nothing about it. The same with no database, or if accounts cannot
be opened: the game runs without them, and the log says why (`accounts are off: ...`).

Of someone signed in with Google, the name, email address and picture Google has are kept, the name and picture taken afresh
each time they sign in, the address only the first (it is theirs to change) (the picture is put up as theirs the first time only, unless they have put up one of their own, and is theirs to change or take down); of someone signed in by email, the address. Nothing else: not the address or browser they signed in from, and not Google's tokens for their account
(`public/privacy.html` says so, to them).

To turn them on (names as in `.env.example`; on Fly, `fly secrets set NAME=value -a <app>`, once per app):

1. In the Google Cloud console make an OAuth client of type "Web application", with one authorised redirect URI per
   place the app runs: `https://nertz.binarysmile.com/api/auth/callback/google`,
   `https://nertz-staging.binarysmile.com/api/auth/callback/google`, `http://localhost:5173/api/auth/callback/google`.
   Publish the consent screen, or only the test users listed on it can sign in.
2. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from it, `AUTH_SECRET` to a long random string
   (`openssl rand -base64 32`), and `PUBLIC_URL` to where that app is reached (`https://nertz.binarysmile.com`).
   Signing in works only from that address: at the app's `fly.dev` one a guest can play, and nobody can sign in.
3. For codes by email, set `RESEND_API_KEY` (a Resend key for a domain verified there). They come from
   `Nertz <nertz@mail.binarysmile.com>` unless `EMAIL_FROM` says. Either way in will do alone: with only this, nobody
   is offered Google; with only Google, the line at the foot of the first page goes straight there.
4. On Fly the database lives on a volume mounted at `/data` (`fly.toml`, `[mounts]`). Each app needs one, made once,
   **before** the first deploy that mounts it: `fly volumes create nertz_data --size 1 -r sjc -a <app>`.

A volume belongs to one machine, which is what each app already runs. Fly keeps daily snapshots of it for five days.

## Feedback

The bug button posts to `/feedback` (server/feedback.ts).

With the words goes where they were sent from (the report's `Where`): the screen, how many at the table, the window's
size, and the browser, its system and its chip (client/device.ts). Those last are what the browser says when asked, in
Chrome and its kin (`navigator.userAgentData`): "Google Chrome 157.0.7432.12, macOS 26.1.0, arm 64-bit". The user agent
does not say: every Mac's reads "Intel Mac OS X 10_15_7". Safari and Firefox are not to be asked, so of theirs the user
agent is given with that part left out: the browser and its version, but not which Mac or what it runs.

A report says which server it came from and which build that server runs: `Server:` (from Fly's app name: `nertz` is
`production`, `nertz-staging` `staging`, any other app its own name, and `local` with none) and `Build:` (the build
`/healthz` reports), before its `Report:` line, and the Discord post's fields likewise. From a server that is neither
production nor local, the Linear title and the post's title begin with it: `[FEEDBACK] [staging] ...`, `[staging] ...`.

A report is **kept** first, where there is a database (see [What is kept](#what-is-kept); `server/reports.ts`): a row of
the `report` table, written before the sender is answered, with the report as it came and the account of whoever sent
it if they were signed in. Each screenshot is a file beside the database, `reports/<id>.jpg` (then `<id>-2.jpg` and on) under
`DATA_DIR`: its name is made by the server from the report's id and its place, never from anything sent, and
nothing serves these files (read them with `fly ssh sftp get`). They are there until the report has been passed on.
The screenshots of reports not yet passed on may come to 200 MB in all: past that a report is kept without its
pictures (anyone at all can send one, and the accounts live on the same volume). The browser sends its own id for the
report with it, and one sent twice (its answer lost) is kept once.

A report's `status` is `kept` until every place it goes (below) has it, and then `passed on`. Each step on the way is
noted on the row as it is taken: what it was titled and whether it is a bug or an idea (`kind`, null until then), the
issue filed for it (`issue_id`, `issue`) and its Discord post (`post`). A report the server could not pass on just
now (Linear or Discord down, the server stopped for a deploy, the hour's budget spent) is tried again when the server
starts and every ten minutes after, from where it got to: an issue is never filed twice, nor a post made twice. At most
30 reports are passed on in an hour; past that they wait, kept, for their turn. To read them:
`select id, datetime(created_at / 1000, 'unixepoch'), status, kind, title, text, image_bytes, issue, post from report order by created_at desc;`

From there it is passed on wherever the server was told, to both if both are set:

- `FEEDBACK_WEBHOOK`: a Discord webhook URL (channel settings, Integrations, Webhooks: no bot needed). The report is
  posted there with the screenshots attached, and Discord is asked for the message it made (`?wait=true`): its id is
  kept, on the report's row and as a `**Discord:**` line at the foot of the issue (added once the post is made, since
  the post links the issue; or there from the start, if it was posted while Linear could not be reached). On Fly: `fly secrets set FEEDBACK_WEBHOOK=...`.

- `LINEAR_API_KEY` and `LINEAR_TEAM`: a Linear personal API key and the key of a team (the letters before an issue's
  number, like `NRZ`). An issue is filed there, titled `[FEEDBACK] ...` and labelled Bug or Feature, and `feedback` (each
  label made if the team has none of that name), with the screenshots in its description. If its sender was signed in
  as an admin (an address in `ADMIN_EMAILS`, as the session says, never as the report says), it is labelled `auto` too,
  and with `#art` in its text, `art` as well. (A report says who was signed in as it was written, `as`: one kept by the
  browser and sent later with someone else signed in, or from a page that does not say, is nobody's.) The issue ends in
  the server's own lines, which nothing in a report can pass for: `**Report:**`, `**Sender:**` (who sent it, hashed:
  their account if they were signed in, else the name they gave, in any case, else nobody, all of whom are one sender)
  and `**Discord:**`.
  Optional: `LINEAR_PRIORITY`, `LINEAR_ASSIGNEE`, `LINEAR_STATE` and `LINEAR_PROJECT` say how the issue is filed.
- `PLANE_URL`, `PLANE_API_KEY`, `PLANE_WORKSPACE` and `PLANE_PROJECT`: the same issue is filed in Plane, and none in
  Linear. Its labels have to be there already: Bug, Feature, `feedback`, `auto` and `art`. Optional: `PLANE_MODULE` and
  `PLANE_ASSIGNEE`.
- `ANTHROPIC_API_KEY` (optional): Claude Haiku names each report, for the issue and the Discord message, says whether
  it is a bug or an idea (the Bug or Feature label, Discord's 🐞 or 💡, the row's `kind`), and sets the issue's priority
  by how bad it sounds (High, Medium or Low, over `LINEAR_PRIORITY`; never Urgent, since a player could ask for it).
  Without it, or if Claude does not answer within ten seconds, a report is a bug, titled by its first line. The name,
  table and `Where` a sender gave are escaped in the issue, so that none of it reads as Markdown (or as the server's lines).

Who a report is from (`From`) is the account's word if they were signed in, never the browser's: the name they go by, their
page, `admin` if they are one, and their email address. A guest is the name they gave and `(guest)`. The address and `admin` are on
the issue only, and a private page is not named in Discord. (`public/privacy.html` says what is passed on.)

Nothing names a particular server or workspace in the code: `.env.example` lists every name, with what to put there.

What may be sent (`shared/feedback.ts`): 2000 characters, and up to four screenshots, each a JPEG of no more than
1.5 MB (the browser scales a picture down, and then lowers its quality, until it is). The server takes only JSON
(`content-type: application/json`, which a page of another site's cannot send without asking first), refuses a
request that says it is over 9 MB before reading it, reads three at once at most (the next is answered 503, and the
browser keeps it and tries again), and takes ten reports per address per minute, an IPv6 address by its /64. The
browser waits for an answer for five seconds, and as long again as the report takes to go up at 100 kB a second; the
server waits for the report itself thirty seconds and as long again, two minutes at most. A report the browser kept
that is put off goes later and holds up none behind it, and one put off three times with its screenshots goes on
without them.
