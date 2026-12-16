# Nertz round logs

Rounds played online are recorded move by move (a few have only their result: see `log` below). This page explains how to download those records and how to read them. It is written for a person or an AI model that wants to study how someone plays.

## The game in brief

Nertz is played by two or more people at once, with no turns. Each player has their own 52-card deck and their own piles. Everyone shares the piles in the middle of the table.

- **Nertz pile:** 13 of your cards, top one face-up. Emptying it is the goal.
- **Work piles:** four piles in front of you, built downward in alternating colours (a red 6 on a black 7).
- **Stock and waste:** the rest of your deck. You draw three cards at a time from the stock onto the waste and may play the waste's top card.
- **The middle:** shared piles, each one suit, built upward from Ace to King. Anyone can play on any of them, so players race for the same pile.
- **Scoring:** each of your cards in the middle is +1. Each card left in your Nertz pile is -2.
- **Ending:** a player whose Nertz pile is empty calls "Nertz" and the round stops after a moment. A round can also end because nobody can play (a jam) or because the players agree to stop.

Words used below: a **seat** is a player's number within one round. A **hand** is one player's cards and score for a round. A **snipe** is losing a race: you reach for a middle pile with a card, and another player's identical card (same rank and suit) gets there first.

## Downloading

There are three download addresses. Each one needs you to be signed in to the site, so open it in the browser you are signed in with (or send that browser's session cookie with a GET request). Signed out, each returns a 401.

| Address | What you get | Who can use it |
|---|---|---|
| `/logs` | Every recorded round you have ever played on this server, in any session. | Anyone signed in. |
| `/logs/<handle>` | Every recorded round one other player has ever played. `<handle>` is the name in the address of that player's profile page (`/u/<handle>`). | That player, or an admin. Anyone else signed in gets a 404. |
| `/logs/everyone` | Every recorded round on the server. | Admins only. Anyone else signed in gets a 404. |

`/logs/readme.md` is this page. It needs no sign-in.

A round is recorded for you if you were signed in and did something in it (played a card, drew, picked a card up). Rounds you played offline are included once your browser has uploaded them, but those have scores only, no move-by-move log.

### What the download is

Each download is a text file in NDJSON format: one line per round, and each line is a complete JSON object. Rounds are in the order they were played, oldest first.

- You always get the whole history. There is no paging and no date filter.
- Every line can be parsed on its own, without the lines around it.
- If the server could not read a stored round, that round's line is `{ "round": <id>, "error": "..." }` and the other rounds are unaffected.

To process a download: parse each line separately and skip any line with an `error` field. Every other line holds one round's result and, usually, its moves. Both are described next.

The file does not say whose download it is. In your own download you are the only player with an account id (see `account` below). An admin's download shows everyone's account ids, so an admin has to know which account they are studying.

## One round

Each line has these fields:

```
{ round, at, game, code, number, ending, ms, reshuffles, hands, snipes, log }
```

| Field | Meaning |
|---|---|
| `round` | The round's id. |
| `at` | When the round ended, as a calendar time: milliseconds since 1970 (a JavaScript timestamp). Other fields named `at` inside the log mean different things and are described where they appear. |
| `game` | The id of the sitting the round belongs to. A sitting is all the rounds played at one table until the table starts over. |
| `code` | The table's four-letter code. |
| `number` | Which round of the sitting this was, counting from 1. |
| `ending` | How the round ended: `nertz` (someone called Nertz), `jam` (nobody could play), or `vote` (the players agreed to stop). |
| `ms` | How long the round was played, in milliseconds, not counting time paused. |
| `reshuffles` | How many times every player said they were stuck and the table was reshuffled (explained under `settled`, further down). Null if unknown (a round with no log to count them from). |
| `hands` | One entry per player who did something in the round. See below. |
| `snipes` | Each time one player beat another to a pile. See below. |
| `log` | The move-by-move record. See "The log". Null if none was kept: a round played offline, a round the server restarted during, a round whose events grew past about 2 MB, or a table rearranged with the developers' testing tools. |

### `hands`

Each hand is `{ seat, name, account, bot, out, played, nertzLeft, delta, nertz }`.

| Field | Meaning |
|---|---|
| `seat` | The player's seat number. Seats identify players everywhere else in the round. Seat numbers can have gaps. |
| `name` | The name the player used in that round. Names can change between rounds. It is blank for a player whose account has since been deleted. |
| `account` | The player's account id. Null for a guest or a bot. If you are not an admin, it is also null for every player except you, so **your hand is the only one with an `account`**. An admin sees every signed-in player's account id, and can follow one player across rounds by it. |
| `bot` | The bot's speed (`slow`, `medium`, `fast`, `faster`, `insane`), or null for a person. |
| `out` | Why the player stopped playing the hand before the round ended: `stood` (stood up), `left` (left the table) or `kicked` (removed by whoever runs the table). Null if they played to the end. |
| `played` | How many of their cards ended up in the middle. |
| `nertzLeft` | How many cards were left in their Nertz pile. |
| `delta` | Their score for the round: `played - 2 * nertzLeft`. |
| `nertz` | True if the round ended on a Nertz call and their Nertz pile was empty. |

### `snipes`

Each snipe is `{ by, of, sniperCard }`. Seat `of` tried to play a card on a middle pile, but seat `by` had just played the identical card (same rank and suit, from their own deck) there first. `sniperCard` is the card seat `by` played. Each lost race is listed once. Aces are never counted, because a beaten Ace can start a pile elsewhere.

## The log

`log` is `{ engine, size, seats, dealt, events }`.

| Field | Meaning |
|---|---|
| `engine` | Which build of the server played the round. May be null. |
| `size` | How many hands were dealt. |
| `seats` | `{ seat, account, bot }` for every hand dealt. Unlike `hands`, this includes a seat whose player never did anything. `account` is hidden the same way as in `hands`. |
| `dealt` | Where every card was at the moment play opened (time 0). |
| `events` | Everything that happened after that, in order. |

### Cards

A card is `{ id, owner, suit, rank }`.

- `suit` is `S`, `H`, `D` or `C`.
- `rank` is 1 (Ace) to 13 (King).
- `owner` is the seat whose deck the card came from. Every player has a full 52-card deck.
- `id` names the card and stays the same for the whole round. It is the owner's seat, a colon, then the rank and suit: `0:7H` is seat 0's 7 of hearts, `2:10D` is seat 2's 10 of diamonds, `1:AS` is seat 1's Ace of spades, `0:QC` is seat 0's Queen of clubs.

Events and snipes refer to a card by its `id` string, never by the whole card object.

### `dealt`

`dealt` is the starting position: `{ players, status, slots, tray, reshuffles, roomy }`. Pile and slot numbers count from 0.

**In every pile, the top card is the last element of the array.**

`players` has one entry per hand dealt. Find a player by their `seat` field, not by position in the array. Each player is `{ seat, nertz, work, stock, waste, draw, stuck, holding }`:

| Field | Meaning |
|---|---|
| `nertz` | The Nertz pile: 13 cards, only the top one face-up. |
| `work` | Four work piles. Each is `{ cards, down }`. The bottom `down` cards are face-down. The rest are a face-up run going down in rank with alternating colours. |
| `stock` | The face-down stock. |
| `waste` | The face-up waste. Only the top card can be played. |
| `draw` | Null, or `{ n, at }` while a drawn group is still landing. The group's `n` cards (up to three) are already on top of `waste`. They were drawn at `at` (a time on the round's clock, like an event's `t`) and become playable at `at + n * 170` ms. Until then the card that was the waste's top before the draw can still be taken, which cancels the draw. |
| `stuck` | Whether the player has said they are stuck. |
| `holding` | The `id` of the card in the player's hand, or null. |

The other fields of `dealt`:

| Field | Meaning |
|---|---|
| `slots` | The middle of the table. There are four slots per player. Each slot is null or a pile `{ cards, at }`. A pile is one suit, built from Ace up to King. A pile keeps its slot number until it is cleared. Here `at` is the pile's position on the table (`x`, `y` and a tilt `r`). |
| `tray` | Finished piles that were cleared off the middle. They still count toward scores. |
| `reshuffles` | The reshuffle count so far (0 at the start). |
| `status` | The state of the round: `{ at: 'play' }` when play opens, later `grace` (Nertz was called) and `over`. |
| `roomy` | Whether the middle's cards are still drawn at their larger size. It only affects whether a new pile fits at a given spot. |

To measure how full the middle is at any moment, take the share of `slots` that are not null.

### `events`

Each event is an array: `[t, seat, did, refused, from]`. The last two may be missing.

| Position | Meaning |
|---|---|
| `t` | Time in milliseconds since play opened. The clock stops while the round is paused. This is when the action **reached the server**. The player did it earlier, by about half that seat's network round-trip time (the most recent `lag` event for the seat, described below). |
| `seat` | The seat that did it, or null for something the table did. |
| `did` | What happened. An object whose `k` field says which kind (tables below). |
| `refused` | If the server rejected the action, the reason as text. Missing or null means the action was accepted. |
| `from` | On a `move` only: where the card was before the move. `{k:'nertz'}`, `{k:'waste'}` or `{k:'work',i}`. Null if the card was in none of those (such a move is always refused). Missing on a move in a log not yet converted to this format. |

Things a player did:

| `k` | Meaning |
|---|---|
| `hold` | Picked up the card `cardId` (started dragging it). If cards lie on top of it in a work pile, they are lifted with it. The cards stay in their pile until a `move` succeeds. |
| `move` | Put the card `cardId` on the pile `to`, along with the `count - 1` cards lying on top of it. `to` is `{k:'work',i}` (one of their own work piles), `{k:'slot',i}` (a pile in the middle), or `{k:'felt',x,y}` (an Ace starting a new pile on an empty spot of the table; it takes the first empty slot). `count` is always present. |
| `release` | Put the held card back without moving it. |
| `draw` | Drew up to three cards. They come off the end of `stock` one at a time and are added to the end of `waste`, so the last one drawn is the new top. If the stock was empty, the whole `waste` array is reversed and becomes the `stock`, and `waste` is empty. |
| `clear` | Carried the finished pile in slot `slot` to the tray. |
| `stuck` | Said they were stuck (`on: true`) or took it back (`on: false`). |
| `end` | Voted to end the round (`on: true`) or took the vote back (`on: false`). |
| `nertz` | Called Nertz. `unheard` lists the seats whose browsers had not received the call yet. |
| `heard` | Their browser received the Nertz call, or the server stopped waiting for it to. |

An accepted `hold` or `move` may carry `callsOff` (a number: the `at` of that player's latest draw). It means the player took the card that was under the drawn group while the group was still landing on their screen. This cancels the draw: the group's cards come off the end of `waste` and go back on the end of `stock` in the order they left it, and `draw` is null. Because of lag this can arrive up to a second after the group landed by the server's clock, so keep the size of each player's latest draw until their next action.

Things the server recorded:

| `k` | Meaning |
|---|---|
| `lag` | A network round trip to that seat's browser and back took `ms` milliseconds. Half of it is an estimate of how late that seat's actions reach the server. |
| `tried` | The player put a held card back, and their browser reported it. `held` is that card. `seen` is an array with one entry per middle slot: the `id` of that slot's top card (or null for an empty slot), as their browser showed it just before they picked the card up. It does not say where they meant to play it. |
| `judged` | The server's ruling on whether the card the seat `held` was sniped. `took` is the same kind of array as `seen`, as the server had it just before the card was picked up. `at`, present when a move to a middle pile was refused, is that pile's slot number. `snipe` is null, or `{ by, sniperCard }`: the seat that got there first and the card it played. To count lost races, use the round's `snipes` list. |
| `settled` | The server checked the table and something changed. The event is `{ k: 'settled', jam, played, here, people }`: `jam` is true or false, and the other three are lists of seat numbers. The event does not say what changed; work it out from these three checks, in order. First, if `jam` is true, whether the table is jammed (no hand in `played` can ever score again), which ends the round. Second, whether every seat in `here` (the connected seats, bots included) has said it is stuck: if so the round ends if the table is jammed, and otherwise the table is reshuffled. Third, whether every seat in `people` (the connected humans) has voted to end the round. A reshuffle does this for every player: `waste` is reversed and added to the end of `stock`, then the last card of `stock` is moved to the front (so the next draws bring up different cards), `waste` is empty, any draw in progress is cancelled, `stuck` is cleared, and the round's `reshuffles` goes up by one. |
| `expired` | After a Nertz call, the time allowed for last moves ran out. |
| `unheard` | After a Nertz call, the wait for every browser to receive the call ran out. |
| `paused`, `resumed` | The round's clock stopped and started again. |
| `up` | The seat's player got up. `how` is `stood`, `left`, `kicked`, or `standing` (temporarily). |
| `back` | The seat's player sat down again. |
| `away`, `here` | The seat's browser disconnected and reconnected. |

### Older logs

A log not yet converted to the format above differs in three ways:

- Every card `id` is a random string. Look each one up in `dealt`.
- A `move` has no `from`.
- In `tried` and `judged`, `held` is called `card`, and `snipe.sniperCard` is called `snipe.card`.

A snipe from a round with no log may also name its card with a random string.

## Working out the table at any moment

The log does not store the table after each event. To know what was playable at some moment, start from `dealt` and apply the events in order:

1. Before each event, while the round is in play, check every player's `draw`. If the event's `t` is at or past `at + n * 170`, that draw has landed: set `draw` to null.
2. An accepted event changes the table as its description says.
3. A refused `move` still ends the hold: the card stays where it was and `holding` becomes null. Any other refused event changes nothing.
4. A `settled` event can reshuffle the table or end the round, as described above.

The placement rules:

- Only single cards go to the middle. A middle pile takes the card one rank above its top card, in the same suit. An Ace starts a new pile.
- A work pile takes a card one rank below its top card and of the opposite colour. An empty work pile takes any card.
- A face-up card in a work pile moves together with every card on top of it. When the last face-up card leaves a work pile, the next face-down card turns up.
- A player who puts a King on a middle pile must `clear` that pile before doing anything else, except voting to end or calling Nertz.
- After a Nertz call, a player already holding a card may still make one move with it.

That is enough to study how someone plays. Check any replay against the round's `ending` and each hand's `played` and `nertzLeft` before relying on it. (The game's own replay function is `replay` in `server/roundlog.ts`, if you have its source.)

The log records actions, not hand movement: there are no pointer or drag positions in it.

## What you can measure

- How long a playable card waited before it was played, counting only from when the player could see it and was free to play it, split by kind of move: Nertz card to the middle, Nertz card to a work pile, a top card to the middle, a run between work piles, waste to a work pile.
- Hand speed: the time from an accepted `hold` to the same seat's `move` of the same card.
- Drawing rhythm: the time between `draw`s, with and without something to play.
- Any of the above against how full the middle was.
- Races: refused `move`s, `judged` events and `snipes` show which were lost and won.
