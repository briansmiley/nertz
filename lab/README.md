# Lab

Code the game never runs: hand-run tools, measurements and work in progress. Lab code may import from `server/`,
`client/` and `shared/`; nothing there may import from `lab/` (`server/lab.test.ts` keeps to it), so deleting `lab/`
can never break the game. Its tests run apart: `npm run test:lab`. It is not in the production image.

## botsim

Bots against bots, for tuning `BOTS` (server/bot.ts): per level, how long a round of four takes, who calls Nertz at a
table of one of each, and how often each level beats the one below. Run it before and after a change; seeded, so the
same code gives the same numbers. The rounds are played by server/simulate.ts, which the server's tests use too.

`npx tsx lab/botsim.ts [rounds]` (default 100; about a minute per 100 on one core).

Status: live

## noticesim

How people notice their moves beside the bots, for tuning `BOTS` against people: the one measure (`notice.ts`, its
tests `notice.test.ts`) taken of the rounds a copy of the database has the logs of, and of rounds of each bot level
simulated. A level plays like people where its line reads like theirs (SMI-634).

`npx tsx lab/noticesim.ts [rounds] [nertz.db] [who]` (`nertz.db` a copy of the database, only read; `who` one person,
by handle or account id).

Status: live

## roomsim

Rounds played at the real table (`server/room.ts`) rather than at server/simulate.ts's copy of its bot loop: headless,
on a fake clock, seeded (the same seed, the same round). Per seat it prints the mean score ± its standard error, the
mean less the table's that round, the share of wins (ties split), and how the rounds ended, timeouts included. For a
seat edge, and for checking that server/simulate.ts still plays as the table does (`--sim`, side by side).

```sh
npx tsx lab/roomsim.ts --rounds 4000 --host fast faster faster faster faster
```

The bots' levels in seat order. `--host`: nobody in the host's seat (`out`, the default: an all-bot table), a hand
nobody plays (`idle`: such a round can wait for ever on that hand, and is called off at 20 minutes), or a player of a
level's speed and eye who plays through a window's messages. `--seconds` instead of `--rounds`; `--seed` the first.
About 3 to 5 rounds a second on one core.

Status: live

## sizes

How big cards come out in various windows, for the table in the README's "The table".

`npx tsx lab/sizes.ts`

Status: live

## stats

Numbers about how the game is played that are worth having now and then, but not worth a place in it. Asked of the prod
database over `fly ssh`, which is opened read-only. What comes back has people's names in it, and this repo is public:
keep results out of it.

```sh
lab/stats/run hours            # everyone with an hour or more
lab/stats/run hours --signal   # the same as a plain list, to paste into a chat
lab/stats/run codes            # every table code that has come up (--who: and who played there)
lab/stats/run codes | tr -d '\r' | grep -xiFf /usr/share/dict/words   # those that are words
```

`LAB_APP=nertz-staging` asks another app, `LAB_DB=data/nertz.db` a file here. A new stat is a `lab/stats/<name>.cjs`,
with `db`, `flag(name, default)` and `has(name)` there to use.

Of `hours`: rounds less than 10 minutes apart (the end of one to the start of the next) are one session, counted from
its first round's start to its last one's end, and `online` is the sum of those. `in rounds` is the rounds alone, `between %` the
share of online that is not in them, `avg gap s` the time between two rounds of a session. `offline` is rounds played
offline, without the breaks between them, and `total` is it and `online` together. The lobby, watching, and rounds never
finished are not counted. A guest counts with the account of the same name, and so do two accounts of one name: a guess,
for these numbers only. `--split` keeps them apart; `--gap 5` (minutes), `--min 0` (hours) and `--since 2026-12-01` too.

The record starts on 2026-11-20 (the game on 2026-11-10), and lacks some rounds with a "faster" bot from 2026-12-13 to
12-15, which the database refused.

Status: live

## Drops

Why a card did not land where it was let go (SMI-676). The game as `npm run dev` serves it, but for client/hand.ts,
which is wrapped to write down every card let go: where the pointer was, then and at the last move, where the card was
drawn, every pile and how far off it was, whether it would have taken the card, what the window did, and what changed
just after. The game itself knows nothing of it. Kept in `data/drops.jsonl`, on this machine only.

```sh
npx tsx watch server/index.ts                 # as ever
npx vite --config lab/drops/vite.config.ts    # and play at the address it says
npx tsx lab/drops/show.ts 3C                  # the 3 of clubs; `back`: those put back; nothing: all; then how many
```

`/lab/drops/hitboxes.html`, at the same address: a card to drag about one pile, to see where letting go of it counts under
a mouse. The game's own `dropTarget` decides. How the card is held and how far off it may be can be changed there. It
leaves out the pile the card came from, which wins if it is nearer.

Status: kept, for the next time a drop feels wrong. It wraps `decide` and reads `Hand` and `Scene`: a change to those may
need one here.

## Language-model benchmark

Plays bots driven by language models against each other and against the built-in bots, headless, on the engine, to
see how a model plays Nertz. A model is shown only what a person in its seat would see, writes the move it makes, and
the engine takes it or not, as anyone's. Bots played by models were in the game until SMI-626 took them out; this is
what was kept of them.

```sh
npx tsx --env-file-if-exists=.env lab/llmsim.ts 20 openai:gpt-x anthropic:claude-y stub:first fast
```

plays 20 rounds with the seats rotated and prints, per seat, its mean score, cards played, share of Nertz calls and,
for a model, how many answers were illegal, late or errors, its time to answer and its tokens. A seat is a built-in
level or a model's code, `provider:model`; a provider asks with its key from the environment (`BOTS_OPENAI_KEY`,
`BOTS_ANTHROPIC_KEY`, …: `PROVIDERS` in `models.ts`). `stub:first` and `stub:random` ask nobody and need no key.
`llm.ts` is the harness (what a model is shown, how its answer is read), `models.ts` the providers.

Status: parked.
