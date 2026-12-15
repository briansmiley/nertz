# Nertz round logs

How every round is recorded, for whoever (or whatever) wants to study how someone plays.

## Getting them

Sign in at the site, then ask with that session's cookie:

- `GET /logs`: every round you played.
- `GET /logs/<handle>`: that person's rounds. Yourself or an admin; 404 otherwise.
- `GET /logs/everyone`: every round kept. Admins only.
- `GET /logs/readme.md`: this page. Needs no sign-in.

The answer is NDJSON: one round a line, each a JSON object, oldest first. All of it comes every time. Each line stands alone. A round the server could not read is a line `{ round, error }` in its place, and the rest follow.

## A round

```
{ round, at, game, code, number, ending, ms, reshuffles, hands, snipes, log }
```

- `round`: its id. `at`: when it ended, ms since 1970.
- `game`: the sitting it was part of (rounds at one table until it starts over). `code`: the table's code. `number`: which round of the sitting, from 1.
- `ending`: `nertz` (someone called it), `jam` (nobody could play), `vote` (everyone agreed to stop).
- `ms`: how long it was played, pauses left out.
- `reshuffles`: how many times the whole table was stuck and had its stocks turned over. Null where it is not known (an old round with no log to count them from).
- `hands`: one per seat that played:
  `{ seat, name, account, bot, out, played, nertzLeft, delta, nertz }`
  - `account`: the player's id. Null for a guest or a bot. Unless you are an admin, null for everyone but you, so your hand is the one whose `account` is not null. An admin is shown every account's id, and tells hands apart by `name`.
  - `bot`: `slow`, `medium`, `fast`, `faster`, or null for a person.
  - `out`: `stood`, `left` or `kicked` if they gave the hand up mid-round, else null.
  - `played`: cards they got to the middle. `nertzLeft`: cards left in their nertz pile. `delta`: the score, `played - 2 * nertzLeft`. `nertz`: the round ended on a Nertz call and their nertz pile was empty.
- `snipes`: `{ by, of, sniperCard }`: seat `of` went for a pile and seat `by` had got there first, with `sniperCard`.
- `log`: the round to play back (below), or null where none was kept (a round played offline, one the server restarted during, or one whose log grew past 2 MB).

## The log

```
{ engine, size, seats, dealt, events }
```

- `engine`: the build of the server that played it. `size`: hands dealt.
- `seats`: `{ seat, account, bot }` for every hand dealt, played or not.
- `dealt`: every card as play opened, at time 0.
- `events`: everything done since, in order.

### Cards and piles

A card is `{ id, owner, suit, rank }`. `suit` is `S`, `H`, `D` or `C`; `rank` is 1 (Ace) to 13 (King); `owner` is the seat whose deck it is from. Every seat has a full deck, so `id` says both: `0:7H` is seat 0's 7 of hearts, `2:10D` seat 2's 10 of diamonds, `1:AS`, `0:QC`. Events name cards by that id. (A snipe of an old round that has no log may still name its card by a random string.)

**The top of every pile is the last element of its array.**

`dealt` is `{ players, status, slots, tray, reshuffles, roomy }`:

- `players`: one per hand dealt, each `{ seat, nertz, work, stock, waste, draw, stuck, holding }`. Find a hand by its `seat`, not its place in the array.
  - `nertz`: the nertz pile, 13 cards, only the top face-up.
  - `work`: four piles, each `{ cards, down }`; the bottom `down` cards are face-down, the rest a face-up run going down in rank, colours alternating.
  - `stock`: face-down. `waste`: face-up, only the top playable.
  - `draw`: null, or `{ n, at }` while a drawn group is still landing: its `n` cards are already on top of `waste`, drawn at `at` (ms), and are down and playable at `at + n * 170`. `holding`: the id of a card in their hand, or null.
- `slots`: the middle. Four slots a player, each a pile `{ cards, at }` or null. A pile is one suit, Ace up to King, and keeps its slot's index until it is cleared. `at` is where it lies on the table.
- `tray`: finished piles cleared off the middle. They still score.
- `reshuffles`: times the whole table was stuck and had its stocks turned over.
- `status`: where the round is: `{ at: 'play' }` as it opens. `roomy`: only how large the middle is drawn.

How full the middle is at any moment: the share of `slots` that are not null.

### Events

Each is `[t, seat, did, refused?, from?]`.

- `t`: ms on the round's clock, which stops while the round is paused. It is when the thing reached the server, not when it was done: about half that seat's latest `lag` later.
- `seat`: whose it is, or null for the table's.
- `did`: what, by its `k` (below).
- `refused`: the reason, in words, if the server did not take it. Missing or null: it was taken.
- `from`: on a `move`, where its card was: `{k:'nertz'}`, `{k:'waste'}` or `{k:'work',i}` (null for a card in none of them, which is always refused).

What a player did:

| `k` | Meaning |
|---|---|
| `hold` | Took `cardId` up (a drag began). |
| `move` | Put `cardId` on `to`, with the `count - 1` cards on top of it. `to` is `{k:'work',i}` (their own work pile), `{k:'slot',i}` (a pile in the middle), or `{k:'felt',x,y}` (an Ace starting a pile on bare table). |
| `release` | Put the card back without moving it. |
| `draw` | Three off the stock onto the waste; on an empty stock, the waste turned back over. |
| `clear` | Carried the finished pile in `slot` to the tray. |
| `stuck` | Said they were stuck (`on`), or not. |
| `end` | Voted to end the round (`on`), or took it back. |
| `nertz` | Called Nertz. `unheard`: the seats whose windows had not got the call yet. |
| `heard` | Their window got the call. |

`callsOff` on a `hold` or `move` (a number, that draw's `at`): the card was under a group still landing on the player's screen, and taking it sent that draw back to the stock.

What the server noted:

| `k` | Meaning |
|---|---|
| `lag` | A round trip to that seat's window and back took `ms`. |
| `tried` | A window gave up a play to the middle: the card it `held`, and the tops of the middle (`seen`) as it took the card up. |
| `judged` | Whether the card that seat `held` was sniped: `took` (the tops as the server had them when it was taken up), `at` (the slot), and `snipe`: null, or `{ by, sniperCard }`, the seat that got there first and the card it put down. |
| `settled` | The table was checked, and something came of it: a jam (asked only if `jam`), everyone `here` being stuck (the stocks are turned over), or a vote to end by all the `people` with a say. `played`: the seats still playing. |
| `expired`, `unheard` | After a Nertz call: the last moves' time ran out; the wait for every window to hear it did. |
| `paused`, `resumed` | The round's clock stopped and started. |
| `up` | That seat got up: `how` is `stood`, `left`, `kicked`, or `standing` (for now). `back`: they sat again. |
| `away`, `here` | Their window went and came back. |

## Reading one

There is no state between events in the log: what was playable at any moment has to be worked out by playing it through from `dealt`.

- An event that was not refused is applied as it says.
- A refused `move` still ends the hold: the card stays where it was and `holding` is null again. Any other refused event changes nothing.
- Before each event, a draw whose time has come (`t >= at + n * 170`) is down: `draw` is null.
- `settled` can turn every stock over or end the round.

This is enough to study play. To get every card exactly as the server had it, use the game's own `replay` (`server/roundlog.ts`) at the build `engine` names. The middle takes a card that is one rank above the top of a pile of its suit; a work pile takes one a rank below its top and of the other colour, or anything when empty.

Useful measures, all of them derivable:

- How long a playable card waited before it was played, by kind: nertz card to the middle, nertz card to a work pile, top card to the middle, a run between work piles, waste to a work pile.
- Time from `hold` to `move`: how fast the hand is.
- Time between `draw`s, with and without something to play.
- Any of these against how full the middle was.
- `move`s refused, and `snipes`: races lost and won.
