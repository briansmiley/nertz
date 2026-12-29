# Nertz round logs

Rounds played online since December 2026 are recorded move by move. Older rounds, and rounds played offline, have only their result. This page explains how to download those records and how to read them. It is written for a person or an AI model that wants to study how someone plays.

## The game in brief

Nertz is played by two or more people at once, with no turns. Each player has their own 52-card deck and their own piles. Everyone shares the piles in the middle of the table.

- **Nertz pile:** 13 of your cards, top one face-up. Emptying it is the goal.
- **Work piles:** four piles in front of you, built downward in alternating colors, like in solitaire (e.g. a red 6 on a black 7).
- **Stock and waste:** the rest of your deck. You draw three cards at a time from the stock onto the waste and may play the waste's top card.
- **The middle:** shared piles, each one suit, built upward from Ace to King. Anyone can play on any of them, so players race for the same pile.
- **Scoring:** each of your cards in the middle is +1. Each card left in your Nertz pile is -2.
- **Finished piles:** whoever plays the King on a middle pile finishes it, and must carry it off to the tray before doing anything else.
- **Getting stuck:** a player with nothing to play can say they are stuck. When every player has, and nobody is holding a card, the table is reshuffled so that draws bring up different cards. If no reshuffle could ever help, the round ends (a jam).
- **Ending:** a player whose Nertz pile is empty calls "Nertz" and the round stops after a moment. A round can also end because nobody can play (a jam) or because the players agree to stop.

Words used below: a **seat** is a player's number within one round. A **hand** is one player's cards and score for a round. A **snipe** is losing a race: you reach for a middle pile with a card, and another player's identical card (same rank and suit) gets there first.

## Downloading

There are three download addresses. Each one needs you to be signed in to the site, so open it in the browser you are signed in with (or send that browser's session cookie with a GET request). Signed out, each returns a 401.

| Address | What you get | Who can use it |
|---|---|---|
| `/logs` | Every recorded round you have ever played on this server, in any session. | Anyone signed in. |
| `/logs/<handle>` | Every recorded round one player has ever played. `<handle>` is the name in the address of that player's profile page (`/u/<handle>`). | That player, or an admin. Anyone else signed in gets a 404. |
| `/logs/everyone` | Every recorded round on the server. | Admins only. Anyone else signed in gets a 404. |

`/logs/readme.md` is this page. It needs no sign-in.

A round is recorded for you if you were signed in and did something in it (played a card, drew, picked a card up). Rounds you played offline are included once your browser has uploaded them. Those have the round's result (`hands`, `snipes` and the rest) but `log` is null.

### What the download is

Each download is a text file in NDJSON format: one line per round, and each line is a complete JSON object. Rounds are in the order they were played, oldest first.

- You always get the whole history. There is no paging and no date filter.
- Every line (the record of one round) can be parsed on its own, without the lines around it.
- If the server could not read a stored round, that round's line is `{ "round": <id>, "error": "..." }` and the other rounds are unaffected.

To process a download: parse each line separately and skip any line with an `error` field. Every other line holds one round's result and, for rounds since December 2026, its moves. Both are described next. Expect most of a long history to be result-only: the record and the snipes can be studied from every round, but hand speed, drawing, waits and how full the middle was need a round with a `log`.

The file does not say whose download it is. If you are not an admin, you are the only player in it with an account id (see `account` below). If you are an admin, every download, your own `/logs` included, shows every signed-in player's account id, so you have to know which account you are studying.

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
| `ending` | How the round ended: `nertz` (someone called Nertz), `jam` (nobody could play, or the last person at the table left), or `vote` (the players agreed to stop). |
| `ms` | How long the round was played, in milliseconds, not counting time paused. |
| `reshuffles` | How many times every player said they were stuck and the table was reshuffled (explained under `settled`, further down). Null if unknown: an older round saved before this was recorded, where no log could be replayed to count them. |
| `hands` | One entry per player who did something in the round, in seat order. A player who was dealt in and never acted is not listed. See below. |
| `snipes` | Each time one player beat another to a pile. See below. |
| `log` | The move-by-move record. See "The log". Null if none was kept: a round from before December 2026 (when logging began), a round played offline, a round the server restarted during, a round whose events grew past about 2 MB, a table rearranged with the developers' testing tools, or an older round whose log was dropped to make room (the logs kept come to about 300 MB at most, and the oldest go first). |

### `hands`

Each hand is `{ seat, name, account, bot, out, played, nertzLeft, delta, nertz }`.

| Field | Meaning |
|---|---|
| `seat` | The player's seat number. Seats identify players everywhere else in the round. Seat numbers can have gaps. |
| `name` | The name the player used in that round, as everyone at the table saw it. Other players are named, not anonymous; only their account ids are hidden from you. Names can change between rounds. It is blank for a player whose account has since been deleted. |
| `account` | The player's account id. Null for a guest or a bot. If you are not an admin, it is also null for every player except you, so **your hand is the only one with an `account`**. An admin sees every signed-in player's account id, and can follow one player across rounds by it. |
| `bot` | The bot's speed (`slow`, `medium`, `fast`, `faster`, `insane`), or null for a person. |
| `out` | Why the player gave the hand up for good before the round ended: `stood` (stood up to watch), `left` (left the table) or `kicked` (removed by whoever runs the table). Null otherwise, including for a player who only stepped away or lost their connection. |
| `played` | How many of their cards ended up in the middle. |
| `nertzLeft` | How many cards were left in their Nertz pile. |
| `delta` | Their score for the round: `played - 2 * nertzLeft`. The highest `delta` wins the round; equal highest scores share it. |
| `nertz` | True if the round ended on a Nertz call and their Nertz pile was empty. More than one hand can be true: another player may empty their pile with their last allowed move. Who made the call is only in the log (the `nertz` event). |

### `snipes`

Each snipe is `{ by, of, sniperCard }`. Seat `of` tried to play a card on a middle pile, but seat `by` had just played the identical card (same rank and suit, from their own deck) there first. `sniperCard` is the card seat `by` played. Each lost race is listed once. Aces are never counted, because a beaten Ace can start a pile elsewhere. In a round with no `log`, `sniperCard` is a random string, not a readable card name.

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
- `id` names the card and stays the same for the whole round. It is the owner's seat, a colon, then the rank and suit: `0:7H` is seat 0's 7 of hearts, `2:10D` is seat 2's 10 of diamonds, `1:AS` is seat 1's Ace of spades, `0:QC` is seat 0's Queen of clubs. Ranks are written `A`, `2` to `10`, `J`, `Q`, `K`; the card's `rank` and `suit` fields save you parsing it.

Events and snipes refer to a card by its `id` string, never by the whole card object.

### `dealt`

`dealt` is the starting position: `{ players, status, slots, tray, reshuffles }`. Pile and slot numbers count from 0.

**In every pile, the top card is the last element of the array.**

Every card in `dealt` has its full suit and rank, including cards that were face-down. Hearts and diamonds are red; spades and clubs are black. A player could see only: the top card of their Nertz pile, the face-up cards of their work piles, the top of their waste, and the middle. A card can be played only from the player's own Nertz top, waste top, or face-up work cards. Nothing comes back out of the middle.

`players` has one entry per hand dealt. Find a player by their `seat` field, not by position in the array. Each player is `{ seat, nertz, work, stock, waste, draw, stuck, holding }`:

| Field | Meaning |
|---|---|
| `nertz` | The Nertz pile: 13 cards, only the top one face-up. |
| `work` | Four work piles. Each is `{ cards, down }`. The bottom `down` cards are face-down. The rest are a face-up run going down in rank with alternating colors. |
| `stock` | The face-down stock. |
| `waste` | The face-up waste. Only the top card can be played. |
| `draw` | Null, or `{ n, at }`: the player's latest draw, while its cards are the top of `waste`. The `n` cards (up to three) go onto `waste` as they are drawn, at `at` (a time on the round's clock, like an event's `t`), and land at `at + n * 170` ms: until then they cannot be played. The card that was the waste's top before the draw can still be taken, which cancels the draw (see "Cancelled draws" below). In `dealt` it is null. |
| `stuck` | Whether the player has said they are stuck. |
| `holding` | The `id` of the card in the player's hand, or null. |

The other fields of `dealt`:

| Field | Meaning |
|---|---|
| `slots` | The middle of the table. There are four slots per player dealt in (16 for four players). Each slot is null or a pile `{ cards, at }`. A pile is one suit, built from Ace up to King. A pile keeps its slot number until it is cleared. Here `at` is the pile's position on the table (`x`, `y` and a tilt `r`). In `dealt` every slot is null and `tray` is empty. |
| `tray` | Finished piles that were cleared off the middle, oldest first. Each is a plain array of 13 cards. They still count toward scores. |
| `reshuffles` | The reshuffle count so far (0 at the start). |
| `status` | The state of the round: `{ at: 'play' }` when play opens, `grace` after a Nertz call. |

To measure how full the middle is at any moment, take the share of `slots` that are not null.

### `events`

Each event is an array: `[t, seat, did, refused, from]`. The last two may be missing, so check the length. Only `hold`, `move`, `release`, `draw`, `clear`, `stuck`, `end`, `nertz`, `heard`, `settled` and `expired` change the table; a replay can skip the rest. Events are recorded for every seat, not only yours, so filter by `seat` when studying one player.

To follow the table through a round you apply the events in order; "Working out the table at any moment", further down, gives the steps.

| Position | Meaning |
|---|---|
| `t` | Time in milliseconds since play opened. The clock stops while the round is paused. This is when the action **reached the server**. The player did it earlier, by about half that seat's network round-trip time (the most recent `lag` event for the seat, described below). Bots run on the server and have no lag. |
| `seat` | The seat that did it, or null for something the table did. |
| `did` | What happened. An object whose `k` field says which kind (tables below). |
| `refused` | If the server rejected the action, the reason as text (for example `Does not fit there` or `No room for a pile there`). Missing or null means the action was accepted. |
| `from` | On a `move` only: where the card was before the move. `{k:'nertz'}`, `{k:'waste'}` or `{k:'work',i}`. Null if the card was in none of those (such a move is always refused). |

Things a player did:

| `k` | Meaning |
|---|---|
| `hold` | Picked up the card `cardId` (started dragging it). If cards lie on top of it in a work pile, they are lifted with it. The cards stay in their pile until a `move` succeeds. May cancel a draw (see "Cancelled draws" below). |
| `move` | Put the card `cardId` on the pile `to`, along with the `count - 1` cards lying on top of it. `to` is `{k:'work',i}` (one of their own work piles), `{k:'pile',ace}` (a pile in the middle, by the `id` of the Ace at its bottom; in older rounds `{k:'slot',i}`, the pile in slot `i`), or `{k:'felt',x,y}` (an Ace let go at that point of the table; it starts a new pile at the nearest free place, in the first empty slot). `count` is always present. An accepted move also clears the seat's `stuck` and `holding`. May cancel a draw too. |
| `release` | Put the held card back without moving it. The server also writes this for a player whose card it takes out of their hand (a pause, a lost connection, or a reshuffle that has waited 4 seconds for it). |
| `draw` | Drew up to three cards. They come off the end of `stock` one at a time and are added to the end of `waste`, so the last one drawn is the new top. With one or two cards left in the stock, it draws those. If the stock was empty, the event draws nothing: instead the whole `waste` array is reversed and becomes the `stock`, and `waste` is empty. If the player was holding the waste's top card, `holding` becomes null. |
| `clear` | Carried a finished pile to the tray: the one that starts with the Ace `ace` (in older rounds, the one in slot `slot`). Also clears the seat's `stuck`. |
| `stuck` | Said they were stuck (`on: true`) or took it back (`on: false`). |
| `end` | Voted to end the round (`on: true`) or took the vote back (`on: false`). |
| `nertz` | Called Nertz. `unheard` lists the seats whose browsers had not received the call yet. |
| `heard` | Their browser had shown the Nertz call for 0.1 s, or the server stopped waiting for it to. Not every seat gets one before the round ends. |

**Cancelled draws.** Taking the card that lies under a drawn group cancels that draw. The group's `n` cards are removed from the end of `waste`, reversed, and added to the end of `stock`, which puts the stock back as it was, and `draw` becomes null. Any accepted `hold` or `move` of that card does this, while the group is still landing (`t < at + n * 170`) and, if the round is still in play, for up to 1000 ms after: the group was still landing on the player's own screen. A `hold` and the `move` after it can both name that card; only the first cancels. (In older rounds such an event may also carry `callsOff`, the draw's `at`. It says nothing more.)

Things the server recorded:

| `k` | Meaning |
|---|---|
| `lag` | A network round trip to that seat's browser and back took `ms` milliseconds. Half of it is an estimate of how late that seat's actions reach the server. |
| `tried` | The player gave up a drag and put the card back, and their browser reported it so the server could check whether they had been sniped. A `judged` follows (a `judged` also appears on its own after a refused move onto a middle pile). `held` is that card. `seen` is an array with one entry per middle slot: the `id` of that slot's top card (or null for an empty slot), as their browser showed it just before they picked the card up. It does not say where they meant to play it. |
| `judged` | The server's ruling on whether the card the seat `held` was sniped. `took` is the same kind of array as `seen`, as the server had it just before the card was picked up. `at`, present when a move onto an existing middle pile (`to.k` is `pile`, or `slot` in older rounds) was refused, is that pile's slot number. `snipe` is null, or `{ by, sniperCard }`: the seat that got there first and the card it played. To count lost races, use the round's `snipes` list, which has each one once; one lost race can produce more than one `judged`. |
| `settled` | The server checked the table and something changed. **For replaying, this is all you need:** `settled` is only written when something changed, and nothing is written after a round ends, so a `settled` followed by more events was a reshuffle, and a final `settled` in a round whose `ending` is `jam` or `vote` ended the round. A reshuffle does this for every player: `waste` is reversed and added to the end of `stock`, then the last card of `stock` is moved to the front (so the next draws bring up different cards), `waste` is empty, any draw in progress is cancelled, `stuck` is cleared, a held waste card is no longer held, and the round's `reshuffles` goes up by one. The details, if you want them: the event is `{ k: 'settled', jam, played, here, people, waits }`, where `jam` is true or false, `waits` is true or missing, and the other three are lists of seat numbers. The server makes three checks in order. First, if `jam` is true or `played` is empty (everyone has left), whether the table is jammed (no hand in `played` can ever get a card to the middle or off its Nertz pile), which ends the round. Second, if `here` (the connected seats, bots included) is not empty and every seat in it has said it is stuck: the round ends if the table is jammed, and otherwise the table is reshuffled. If the event has `waits: true`, a reshuffle does not happen while any seat in `here` is holding a card: the server waits up to 4 seconds for it, then writes a `release` for the seat and checks again. Older rounds have no `waits`, and were reshuffled anyway. Third, if `people` (the connected humans) is not empty and every seat in it has voted to end the round, the round ends. |
| `expired` | After a Nertz call, the time allowed for last moves ran out. The round is over. |
| `unheard` | After a Nertz call, the wait for every browser to receive the call ran out. It changes nothing itself; the server then writes a `heard` for each seat it was waiting on. |
| `paused`, `resumed` | The round's clock stopped and started again. |
| `up` | The seat's player got up. `how` is `stood`, `left`, `kicked`, or `standing` (temporarily). |
| `back` | The seat's player sat down again. |
| `away`, `here` | The seat's browser disconnected and reconnected. |

## Working out the table at any moment

The log does not store the table after each event. To know what was playable at some moment, start from `dealt` and apply the events in order:

1. A `draw` event sets the player's `draw` to `{ n, at: t }`, where `n` is how many cards came off the stock. It has landed for every event whose `t` is at or past `at + n * 170`. Set `draw` to null when the waste's top card is played, the waste is turned over, or the draw is cancelled; another draw replaces it.
2. An accepted event changes the table as its description says.
3. A refused `move` still ends the hold, exactly as a `release` would: the card stays where it was and `holding` becomes null. Any other refused event changes nothing.
4. A `settled` event can reshuffle the table or end the round, as described above.

The end of a round is not an event. The log simply stops after the last thing that happened, so applying every accepted event in order is all a replay needs.

The placement rules:

- Only single cards go to the middle. A middle pile takes the card one rank above its top card, in the same suit. An Ace starts a new pile.
- A work pile takes a card one rank below its top card and of the opposite color. An empty work pile takes any card, except that a whole work pile with nothing face-down under it cannot be moved onto an empty one (it would change nothing).
- A face-up card in a work pile moves together with every card on top of it. When the last face-up card leaves a work pile, the next face-down card turns up.
- A player who puts a King on a middle pile must `clear` that pile before doing anything else, except voting to end or calling Nertz.
- When Nertz is called, the caller's `holding` is cleared and the round's `status` becomes `grace`. A draw that has not landed by then no longer will. A player already holding a card that has somewhere to go may still make one `move` with it (a refused one counts) or `release` it. A seat in the call's `unheard` list may still pick a card up until it is `heard`; its `move` or `release` during grace counts as hearing the call, with no `heard` event. The round is over once nobody holds a playable card and no seat is unheard, or at `expired`.
- When a round ends, every `holding` is cleared and any draw still landing goes back on the stock.

That is enough to study how someone plays. Check any replay against the round's `ending` and each hand's `played` and `nertzLeft` before relying on it. (The game's own replay function is `replay` in `server/roundlog.ts`, if you have its source.)

The log records actions, not hand movement: there are no pointer or drag positions in it.

## What you can measure

- How long a playable card waited before it was played, split by kind of move: Nertz card to the middle, Nertz card to a work pile, a top card to the middle, a run between work piles, waste to a work pile. A card is **playable** when one of the placement rules above lets it go somewhere: the player's Nertz top, their waste top once its draw has landed, or a face-up work card. Start the clock when the card becomes playable while the player is holding nothing and has no finished pile to clear. Stop it at the accepted `hold` of that card (or its `move`, if there was no `hold`). A move between the player's own piles may be left on purpose, so treat an unmade one as a choice, not a miss.
- Hand speed: the time from an accepted `hold` to the same seat's `move` of the same card.
- Drawing rhythm: the time between `draw`s, with and without something to play. A player **drew past** a card when they made a `draw` while it was playable; say whether you count per draw or per card.
- Any of the above against how full the middle was.
- Races: refused `move`s, `judged` events and `snipes` show which were lost and won.
