# Nertz round logs

How every round is recorded, for whoever (or whatever) wants to study how someone plays.

## Getting them

Sign in at the site, then ask with that session's cookie:

- `GET /logs`: every round you played.
- `GET /logs/<handle>`: that person's rounds. Yourself or an admin; 404 otherwise.
- `GET /logs/everyone`: every round kept. Admins only.
- `GET /logs/readme.md`: this page. Needs no sign-in.

The answer is NDJSON: one round a line, each a JSON object, oldest first. All of it comes every time.

## A round

```
{ round, at, game, code, number, ending, ms, hands, snipes, log }
```

- `round`: its id. `at`: when it ended, ms since 1970.
- `game`: the sitting it was part of (rounds at one table until it starts over). `code`: the table's code. `number`: which round of the sitting, from 1.
- `ending`: `nertz` (someone called it), `jam` (nobody could play), `vote` (everyone agreed to stop).
- `ms`: how long it was played, pauses left out.
- `hands`: one per seat that played:
  `{ seat, name, account, bot, out, played, nertzLeft, delta, nertz }`
  - `account`: the player's id. Null for a guest or a bot, and for anyone but you unless you are an admin. Your hand is the one whose `account` is not null.
  - `bot`: `slow`, `medium`, `fast`, `faster`, or null for a person.
  - `out`: `stood`, `left` or `kicked` if they gave the hand up mid-round, else null.
  - `played`: cards they got to the middle. `nertzLeft`: cards left in their nertz pile. `delta`: the score, `played - 2 * nertzLeft`. `nertz`: their nertz pile was empty at the end.
- `snipes`: `{ by, of, card }`: seat `by` put a card on a pile just before seat `of` got there with `card`.
- `log`: the round to play back (below), or null where none was kept (a round played offline, or one the server restarted during).

## The log

```
{ engine, size, seats, dealt, events }
```

- `engine`: the build of the server that played it. `size`: hands dealt.
- `seats`: `{ seat, account, bot }` for every hand dealt, played or not.
- `dealt`: every card as play opened, at time 0.
- `events`: everything done since, in order.

### Cards and piles

A card is `{ id, owner, suit, rank }`. `suit` is `S`, `H`, `D` or `C`; `rank` is 1 (Ace) to 13 (King); `owner` is the seat whose deck it is from. `id` is a random string, the same for the whole round: events name cards by id, so look them up in `dealt`.

**The top of every pile is the last element of its array.**

`dealt` is `{ players, status, slots, tray, reshuffles, roomy }`:

- `players[seat]`: `{ seat, nertz, work, stock, waste, draw, stuck, holding }`
  - `nertz`: the nertz pile, 13 cards, only the top face-up.
  - `work`: four piles, each `{ cards, down }`; the bottom `down` cards are face-down, the rest a face-up run going down in rank, colours alternating.
  - `stock`: face-down. `waste`: face-up, only the top playable.
  - `draw`: a group of three on its way from stock to waste, or null. `holding`: the id of a card in their hand, or null.
- `slots`: the middle. Four slots a player, each a pile `{ cards, at }` or null. A pile is one suit, Ace up to King, and keeps its slot's index until it is cleared. `at` is where it lies on the table.
- `tray`: finished piles cleared off the middle. They still score.
- `reshuffles`: times the whole table was stuck and had its stocks turned over.

How full the middle is at any moment: the share of `slots` that are not null.

### Events

Each is `[t, seat, did, refused?]`.

- `t`: ms on the round's clock, which stops while the round is paused. It is when the thing reached the server, not when it was done: about half that seat's latest `lag` later.
- `seat`: whose it is, or null for the table's.
- `did`: what, by its `k` (below).
- `refused`: present only if the server did not take it: the reason, in words.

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
| `nertz` | Called Nertz. |
| `heard` | Their window got the call. |

`callsOff` on a `hold` or `move`: the card was under a group still landing, and taking it sent that draw back.

What the server noted:

| `k` | Meaning |
|---|---|
| `lag` | A round trip to that seat's window and back took `ms`. |
| `tried` | A window gave up a play to the middle: its `card`, and the tops of the middle (`seen`) as it took the card up. |
| `judged` | Whether that card was sniped: `took` (the tops as the server had them when it was taken up), `at` (the slot), and `snipe` `{ by, card }` or null. |
| `settled` | The table was checked for a jam, for everyone being stuck, or for a vote to end. |
| `expired`, `unheard` | After a Nertz call: the last moves' time ran out; the wait for every window to hear it did. |
| `paused`, `resumed` | The round's clock stopped and started. |
| `up` | That seat got up: `how` is `stood`, `left`, `kicked`, or `standing` (for now). `back`: they sat again. |
| `away`, `here` | Their window went and came back. |

## Reading one

Start from `dealt` and apply each event that was not refused. There is no state between events in the log: what was playable at any moment has to be worked out by playing it through. The middle takes a card that is one rank above the top of a pile of its suit; a work pile takes one a rank below its top and of the other colour, or anything when empty.

Useful measures, all of them derivable:

- How long a playable card waited before it was played, by kind: nertz card to the middle, nertz card to a work pile, top card to the middle, a run between work piles, waste to a work pile.
- Time from `hold` to `move`: how fast the hand is.
- Time between `draw`s, with and without something to play.
- Any of these against how full the middle was.
- `move`s refused, and `snipes`: races lost and won.
