// `npx tsx scripts/seed-rounds.ts`: plays the rounds the made-up accounts have behind them (server/seed.ts), each person
// a bot of about their strength (server/simulate.ts), and the real games they wrote down, and writes how they came out to server/seed-rounds.json. Kept
// there, not played at each boot: it is some seconds' work, and more on staging's machine. The same rounds every time.
import { writeFileSync } from 'node:fs';
import { scoreRound } from '../shared/engine';
import type { BotLevel, GameState } from '../shared/types';
import type { SeededReal, SeededSitting } from '../server/seed';
import { round, seeded } from '../server/simulate';

const STRENGTH: Record<string, BotLevel> = {
  main: 'fast', rosie: 'faster', aella: 'fast', drake: 'medium', becca: 'medium', manish: 'slow', jen: 'fast', kai: 'medium', yuki: 'faster', priya: 'fast', bartholomew: 'slow',
};
const OTHERS = Object.keys(STRENGTH).filter((h) => h !== 'main');
const SITTINGS = 100;
const DAYS = 150;

const rng = seeded(2026);
/** How many days ago: more of them lately than long ago. */
const ago = (): number => Number((0.05 + DAYS * rng() ** 2).toFixed(2));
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
  return { ago: ago(), who, rounds };
}).sort((a, b) => b.ago - a.ago);

// Games with real cards, whoever wrote each down first in it: Main nearly always, with people who follow Main back (the
// only ones Main could put in one) and guests, who are only a name. Now and then someone sits a round out.
const GUESTS = ['Jo', 'Grandma', 'Uncle Pete', 'Sam', 'Theo', 'Maximiliana Fernández'];
const REAL_TABLES: string[][] = [
  ['main', 'rosie'],
  ['main', 'rosie', 'guest:Jo'],
  ['main', 'guest:Grandma', 'guest:Uncle Pete'],
  ['main', 'aella', 'drake', 'guest:Sam'],
  ['main', 'rosie', 'aella', 'becca', 'guest:Jo'],
  ['main', 'guest:Theo'],
  ['main', 'manish', 'yuki', 'guest:Jo', 'guest:Sam', 'guest:Theo'],
  ['rosie', 'main', 'aella', 'guest:Jo'],
  ['main', 'rosie', 'drake', 'becca', 'manish', 'yuki', ...GUESTS.slice(0, 4).map((g) => `guest:${g}`)],
  ['rosie', 'aella', 'guest:Sam'],
  ['main', 'becca', 'guest:Grandma', 'guest:Maximiliana Fernández'],
];
const REAL_GAMES = 22;
const real: SeededReal[] = Array.from({ length: REAL_GAMES }, (_, g) => {
  const who = REAL_TABLES[g % REAL_TABLES.length]!;
  const rounds: SeededReal['rounds'] = [];
  for (const most = 3 + upTo(8); rounds.length < most; ) {
    let last: GameState | null = null;
    round(who.map((w) => STRENGTH[w] ?? 'medium'), ++seed, (state) => (last = state));
    const over = last as GameState | null;
    if (over?.status.at !== 'over') continue;
    const out = who.length > 2 && rng() < 0.12 ? upTo(who.length) : -1;
    rounds.push(scoreRound(over).map((s, seat) => (seat === out ? null : s.delta)));
  }
  return { ago: ago(), who, rounds };
}).sort((a, b) => b.ago - a.ago);

const lines = (all: unknown[]): string => `[\n${all.map((s) => JSON.stringify(s)).join(',\n')}\n]`;
writeFileSync(new URL('../server/seed-rounds.json', import.meta.url), `{"sittings": ${lines(sittings)},\n"real": ${lines(real)}}\n`);
const count = (all: { rounds: unknown[] }[]): number => all.reduce((n, s) => n + s.rounds.length, 0);
console.log(`${sittings.length} sittings, ${count(sittings)} rounds; ${real.length} real games, ${count(real)} rounds`);
