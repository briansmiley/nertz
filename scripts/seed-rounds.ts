// `npx tsx scripts/seed-rounds.ts`: plays the rounds the made-up accounts have behind them (server/seed.ts), each person
// a bot of about their strength (server/simulate.ts), and writes how they came out to server/seed-rounds.json. Kept
// there, not played at each boot: it is some seconds' work, and more on staging's machine. The same rounds every time.
import { writeFileSync } from 'node:fs';
import { scoreRound } from '../shared/engine';
import type { BotLevel, GameState } from '../shared/types';
import type { SeededSitting } from '../server/seed';
import { round, seeded } from '../server/simulate';

const STRENGTH: Record<string, BotLevel> = {
  main: 'fast', rosie: 'faster', aella: 'fast', drake: 'medium', becca: 'medium', manish: 'slow', jen: 'fast', kai: 'medium', yuki: 'faster', priya: 'fast', bartholomew: 'slow',
};
const OTHERS = Object.keys(STRENGTH).filter((h) => h !== 'main');
const SITTINGS = 100;
const DAYS = 150;

const rng = seeded(2026);
const upTo = (n: number): number => Math.floor(rng() * n);
/** `n` of the others, Rosie the likeliest. */
const some = (n: number): string[] => {
  const left = [...OTHERS];
  return Array.from({ length: n }, () => left.splice(rng() < 0.4 && left[0] === 'rosie' ? 0 : upTo(left.length), 1)[0]!);
};
const bots = (n: number): string[] => Array.from({ length: n }, () => `bot:${(['medium', 'fast', 'faster'] as const)[upTo(3)]}`);

/** Who sits down: two people, more of them, people and bots, or Main alone with bots; now and then without Main. */
function table(): string[] {
  const kind = rng();
  if (kind >= 0.85) return ['main', ...bots(1 + upTo(3))];
  const main = rng() < 0.75 ? ['main'] : [];
  if (kind < 0.35) return [...main, ...some(2 - main.length)];
  const people = [...main, ...some((kind < 0.7 ? 3 + upTo(3) : 2 + upTo(2)) - main.length)];
  return kind < 0.7 ? people : [...people, ...bots(1 + upTo(2))];
}

let seed = 0;
const sittings: SeededSitting[] = Array.from({ length: SITTINGS }, () => {
  const who = table();
  const rounds: SeededSitting['rounds'] = [];
  for (const most = 2 + upTo(5); rounds.length < most; ) {
    let last: GameState | null = null;
    const { ms } = round(who.map((w) => STRENGTH[w] ?? (w.slice(4) as BotLevel)), ++seed, (state) => (last = state));
    const over = last as GameState | null;
    if (over?.status.at !== 'over') continue; // (called off: it went on too long)
    // Nobody simulated reaches for a pile just taken, so the snipes are made up: whose card, out of those they put down.
    const down = [...over.slots.flatMap((p) => p?.cards ?? []), ...over.tray.flat()];
    const snipes: [number, number, string][] = [];
    for (let n = upTo(who.length + 1); n > 0; n--) {
      const card = down[upTo(down.length)]!;
      const of = (card.owner + 1 + upTo(who.length - 1)) % who.length;
      const name = `${card.owner}:${'A23456789TJQK'[card.rank - 1]}${card.suit}`;
      if (!snipes.some((s) => s[1] === of && s[2] === name)) snipes.push([card.owner, of, name]);
    }
    rounds.push({ ms: Math.round(ms), end: over.status.end, reshuffles: over.reshuffles, hands: scoreRound(over).map((s) => [s.played, s.nertzLeft]), snipes });
  }
  // (More of them lately than long ago.)
  return { ago: Number((0.05 + DAYS * rng() ** 2).toFixed(2)), who, rounds };
}).sort((a, b) => b.ago - a.ago);

writeFileSync(new URL('../server/seed-rounds.json', import.meta.url), `[\n${sittings.map((s) => JSON.stringify(s)).join(',\n')}\n]\n`);
console.log(`${sittings.length} sittings, ${sittings.reduce((n, s) => n + s.rounds.length, 0)} rounds`);
