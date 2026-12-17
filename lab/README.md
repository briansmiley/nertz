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

## sizes

How big cards come out in various windows, for the table in the README's "The table".

`npx tsx lab/sizes.ts`

Status: live
