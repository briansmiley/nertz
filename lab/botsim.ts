// Bots against bots, headless: `npx tsx lab/botsim.ts [rounds]` (default 100; about a minute per 100 on one core).
// Rounds simulated as server/simulate.ts plays them. Prints, per level, how long a round of four takes,
// who calls Nertz and scores what at a table of one of each, and how often each level beats the one below, two up.
// For tuning `BOTS` (server/bot.ts): run it before and after a change. Seeded, so the same code gives the same numbers.
import { fileURLToPath } from 'node:url';
import type { BotLevel } from '../shared/types';
import { LIMIT_MS, round } from '../server/simulate';

export const LEVELS: readonly BotLevel[] = ['slow', 'medium', 'fast', 'faster', 'sharp', 'insane'];

// (Only when run itself: lab/noticesim.ts takes `LEVELS` from here.)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const N = Number(process.argv[2] ?? 100);
  const f1 = (x: number) => x.toFixed(1);

  console.log(`== four of a level (${N} rounds each): round length, mean score, jams, rounds called off at ${LIMIT_MS / 60_000} min`);
  for (const l of LEVELS) {
    let ms = 0, score = 0, jams = 0, off = 0;
    for (let i = 0; i < N; i++) {
      const r = round([l, l, l, l], 1000 + i);
      ms += r.ms;
      score += r.scores.reduce((a, b) => a + b) / 4;
      jams += +r.jam;
      off += +r.timeout;
    }
    console.log(`${l.padEnd(7)} ${f1(ms / N / 1000).padStart(6)} s  score ${f1(score / N).padStart(5)}  jams ${jams}  off ${off}`);
  }

  console.log('== one of each level, seats rotated: share of Nertz calls, mean score');
  {
    const calls = LEVELS.map(() => 0);
    const score = LEVELS.map(() => 0);
    let ms = 0;
    for (let i = 0; i < N; i++) {
      const order = LEVELS.map((_, j) => LEVELS[(j + i) % LEVELS.length]!);
      const r = round(order, 5000 + i);
      ms += r.ms;
      order.forEach((l, s) => {
        const k = LEVELS.indexOf(l);
        score[k]! += r.scores[s]!;
        if (r.caller === s) calls[k]!++;
      });
    }
    LEVELS.forEach((l, k) => console.log(`${l.padEnd(7)} calls ${f1((100 * calls[k]!) / N).padStart(5)}%  score ${f1(score[k]! / N).padStart(6)}`));
    console.log(`round ${f1(ms / N / 1000)} s`);
  }

  console.log('== two up, each level against the one below: how often the higher scores more (a tie is half)');
  for (let j = 1; j < LEVELS.length; j++) {
    let wins = 0;
    for (let i = 0; i < N; i++) {
      const hi = i % 2; // the higher level's seat, alternating
      const r = round(hi ? [LEVELS[j - 1]!, LEVELS[j]!] : [LEVELS[j]!, LEVELS[j - 1]!], 9000 + j * 10_000 + i);
      const [mine, theirs] = [r.scores[hi]!, r.scores[1 - hi]!];
      wins += mine > theirs ? 1 : mine === theirs ? 0.5 : 0;
    }
    console.log(`${LEVELS[j]} over ${LEVELS[j - 1]}: ${f1((100 * wins) / N)}%`);
  }
}
