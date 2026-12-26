// Accounts to try things out with: in local development (`npm run seed`, scripts/seed.ts), and on staging, at each boot
// (`SEED=1`, server/index.ts), beside everyone real, and so on every preview, which starts from a copy of staging's
// database and pictures (.github/workflows/preview.yml): Main, and others around them,
// each with a picture or not, a page anyone's or theirs alone, a name short or as long as a name can be, or none, and
// who follows whom: Main follows most of them, and many follow Main, not all of them followed back; and some months of
// rounds between them, up to today (`playRounds`). Signed in as any of
// them at `/dev/as/<handle>` (server/index.ts), or on the sign-in screen with `<handle>@seed.test` and SEED_PASSWORD (Use a password): it is
// no secret, and is only ever these accounts' (shorter than anyone may set, so no real account can have it), given only
// where `/dev/as/` signs in as them. Made again from nothing each time: every account here, and only these,
// is `seed-<handle>`, as every sitting made here is `seed-<n>` (a round someone plays as one of them stays), and nothing else in the database is touched. A handle someone real has already is left theirs: the one made here is then `seed-<handle>`.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hashPassword } from 'better-auth/crypto';
import sharp from 'sharp';
import { transaction, type Db } from './db';
import { MAX_REAL_ROUNDS, type BotLevel, type Crop, type RoundEnd } from '../shared/types';
import type { Pictures } from './pictures';
import { openRounds, type Rounds } from './rounds';

/** Whose account `npm run seed` signs you in as first, and whom the follows are about. */
export const MAIN = 'main';

/** The password each account here signs in with, at `<handle>@seed.test`: shorter than MIN_PASSWORD_LENGTH, so no real account can be given it. */
export const SEED_PASSWORD = 'seed';

export interface Seeded {
  handle: string;
  /** The name they go by: null for none yet. */
  name: string | null;
  /** Without one, their initial (or colour, at a table). */
  picture: boolean;
  /** The square of it they show, if not the whole of it. */
  crop?: Crop;
  private?: boolean;
  /** Main follows them. */
  followed?: boolean;
  /** They follow Main. */
  follows?: boolean;
}

export const SEEDED: readonly Seeded[] = [
  { handle: MAIN, name: 'Main', picture: true, crop: { x: 0.2, y: 0.12, side: 0.6 } },
  { handle: 'rosie', name: 'Rosie', picture: true, followed: true, follows: true },
  { handle: 'aella', name: 'Aella', picture: true, followed: true, follows: true },
  { handle: 'drake', name: 'Drake', picture: true, followed: true, follows: true },
  { handle: 'manish', name: 'Manish', picture: false, followed: true, follows: true },
  { handle: 'seraphina', name: 'Seraphina', picture: true, followed: true },
  { handle: 'noah', name: 'Noah', picture: false, followed: true },
  { handle: 'becca', name: 'Becca', picture: true, followed: true, follows: true },
  { handle: 'jen', name: 'Jen', picture: true, private: true, follows: true },
  { handle: 'bartholomew', name: 'Bartholomew Fitzroy', picture: true, followed: true },
  { handle: 'maximiliano', name: 'Maximiliano Ferreira', picture: false, followed: true, follows: true },
  { handle: 'anastasia', name: 'Anastasia Wolkonsky', picture: true, private: true, followed: true, follows: true },
  { handle: 'kai', name: 'Kai', picture: true, followed: true },
  { handle: 'ola', name: 'Ola', picture: true, followed: true, follows: true },
  { handle: 'priya', name: 'Priya', picture: true, followed: true },
  { handle: 'tomas', name: 'Tomás', picture: false, followed: true },
  { handle: 'yuki', name: 'Yuki', picture: true, followed: true, follows: true },
  { handle: 'leo', name: 'Leo', picture: true, follows: true },
  { handle: 'zainab', name: 'Zainab', picture: true, followed: true },
  { handle: 'finn', name: 'Finn', picture: false, followed: true },
  { handle: 'imogen', name: 'Imogen', picture: true, followed: true, follows: true },
  { handle: 'oskar', name: 'Oskar', picture: true, followed: true },
  { handle: 'wren', name: 'Wren', picture: true, private: true },
  { handle: 'dmitri', name: 'Dmitri', picture: true, followed: true },
  { handle: 'gus', name: 'Gus', picture: false, follows: true },
  { handle: 'h7k2mq', name: null, picture: false, follows: true },
  { handle: 'ruth', name: 'Ruth', picture: true, followed: true },
];

const SKIN = ['#f3d2b4', '#e8b996', '#c68e65', '#8d5a3b', '#5c3a24'];
const HAIR = ['#1d1410', '#4a3020', '#8a5a2b', '#d8a24a', '#b8b8b8', '#a33a2a'];

/** A made-up portrait, the same each time for the same `n`: a backdrop, shoulders and a head. */
export function portrait(n: number): Promise<Buffer> {
  const bg = `hsl(${(n * 47) % 360} 45% 68%)`;
  const shirt = `hsl(${(n * 47 + 180) % 360} 35% 38%)`;
  const skin = SKIN[n % SKIN.length]!;
  const hair = HAIR[(n * 7) % HAIR.length]!;
  const long = n % 3 === 0 ? `<rect x="74" y="100" width="108" height="90" rx="30" fill="${hair}"/>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
    <rect width="256" height="256" fill="${bg}"/>${long}
    <ellipse cx="128" cy="272" rx="106" ry="86" fill="${shirt}"/>
    <rect x="110" y="150" width="36" height="40" fill="${skin}"/>
    <ellipse cx="128" cy="112" rx="50" ry="60" fill="${skin}"/>
    <path d="M76 108 Q78 44 128 44 Q180 44 180 108 Q170 70 128 68 Q88 70 76 108Z" fill="${hair}"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const idOf = (handle: string): string => `seed-${handle}`;

/** Whether `account` is one of the accounts made here. */
export const isSeeded = (account: string): boolean => account.startsWith('seed-');

/**
 * Makes the accounts of `SEEDED` afresh in `db` (one whose tables accounts have made: server/accounts.ts), their
 * pictures in `pictures`. Main's handle, as it came out.
 */
export async function seed(db: Db, pictures: Pictures): Promise<string> {
  const had = db.prepare("select picture from profile where account like 'seed-%' and picture is not null").all() as { picture: string }[];
  const drawn = new Map<string, string>();
  for (const [n, s] of SEEDED.entries()) if (s.picture) drawn.set(s.handle, (await pictures.put(await portrait(n), s.crop))!);
  const now = new Date().toISOString();
  transaction(db, () => {
    for (const sql of [
      "delete from follow where account like 'seed-%' or followed like 'seed-%'",
      "delete from session where userId like 'seed-%'",
      "delete from account where userId like 'seed-%'",
      "delete from profile where account like 'seed-%'",
      `delete from "user" where id like 'seed-%'`,
    ])
      db.prepare(sql).run();
    const user = db.prepare('insert into "user" (id, name, email, emailVerified, image, createdAt, updatedAt) values (?, ?, ?, 1, null, ?, ?)');
    const profile = db.prepare('insert into profile (account, name, handle, picture, private, handle_chosen) values (?, ?, ?, ?, ?, 1)');
    const follow = db.prepare('insert into follow (account, followed) values (?, ?)');
    const taken = db.prepare('select 1 from profile where handle = ?');
    for (const s of SEEDED) {
      const handle = taken.get(s.handle) ? idOf(s.handle) : s.handle;
      user.run(idOf(s.handle), s.name ?? '', `${s.handle}@seed.test`, now, now);
      profile.run(idOf(s.handle), s.name, handle, drawn.get(s.handle) ?? null, s.private ? 1 : 0);
    }
    for (const s of SEEDED) {
      if (s.followed) follow.run(idOf(MAIN), idOf(s.handle));
      if (s.follows) follow.run(idOf(s.handle), idOf(MAIN));
    }
    // And a few among the others, so that Main is not the only one anyone follows.
    for (const [a, b] of [['rosie', 'aella'], ['aella', 'rosie'], ['drake', 'becca'], ['jen', 'rosie'], ['kai', 'yuki']] as const) follow.run(idOf(a), idOf(b));
  });
  await givePasswords(db);
  playRounds(db);
  for (const { picture } of had) pictures.remove(picture);
  return (db.prepare('select handle from profile where account = ?').get(idOf(MAIN)) as { handle: string }).handle;
}

/** A sitting of theirs, played beforehand (scripts/seed-rounds.ts, which writes seed-rounds.json). */
export interface SeededSitting {
  /** How many days ago it ended. */
  ago: number;
  /** Who sat in each seat: a handle, or `bot:<level>`. */
  who: string[];
  /** `hands`: by seat, the cards they put in the middle and those left in their nertz pile. `snipes`: by whom, of whom, with which card. */
  rounds: { ms: number; end: RoundEnd; reshuffles: number; hands: [played: number, nertzLeft: number][]; snipes: [by: number, of: number, card: string][] }[];
}

/** A game of theirs with real cards, written down by whoever is first in it. */
export interface SeededReal {
  /** How many days ago it was. */
  ago: number;
  /** Its columns: a handle, or `guest:<name>`. */
  who: string[];
  /** By column, the score of each: null for one who sat it out. */
  rounds: (number | null)[][];
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Between the end of one round of a sitting and the start of the next. */
const BETWEEN_MS = 30_000;

/** Their rounds and real games afresh, dated back from `now`: with each other, with bots, two at a table and more, thicker on the ground lately. They have no log to play back. */
function playRounds(db: Db, now = Date.now()): void {
  const { sittings, real } = JSON.parse(readFileSync(new URL('seed-rounds.json', import.meta.url), 'utf8')) as { sittings: SeededSitting[]; real: SeededReal[] };
  const names = new Map(SEEDED.map((s) => [s.handle, s.name ?? '']));
  db.prepare("delete from round where game like 'seed-%'").run();
  const rounds = openRounds(db);
  for (const [n, { ago, who, rounds: played }] of sittings.entries()) {
    let at = now - ago * DAY_MS - played.reduce((ms, r) => ms + r.ms + BETWEEN_MS, 0);
    for (const [i, { ms, end, reshuffles, hands, snipes }] of played.entries()) {
      at += ms + BETWEEN_MS;
      rounds.keep(
        {
          game: `seed-${n}`,
          code: 'SEED',
          number: i + 1,
          end,
          ms,
          reshuffles,
          hands: hands.map(([put, nertzLeft], seat) => {
            const handle = who[seat]!;
            const bot = handle.startsWith('bot:') ? (handle.slice(4) as BotLevel) : null;
            return { seat, player: seat, name: bot ? BOT_NAMES[seat]! : names.get(handle)!, account: bot ? null : idOf(handle), bot, out: null, played: put, nertzLeft, delta: put - 2 * nertzLeft };
          }),
          snipes: snipes.map(([by, of, card]) => ({ by, of, card })),
        },
        Math.round(at),
      );
    }
  }
  keepReal(db, rounds, real, names, now);
}

/** The draft, revision and columns of each real game made here are drawn as a browser's are, so that it can be edited, and all start with this. */
const REAL_ID = '5eed0000-0000-4000-8000-';
const realId = (game: number, column = 0): string => REAL_ID + String(game * 100 + column).padStart(12, '0');

/** Their real games, afresh: also one edited or deleted since, or that someone took themselves off. One written down since stays. */
function keepReal(db: Db, rounds: Rounds, games: SeededReal[], names: Map<string, string>, now: number): void {
  for (const table of ['real_game', 'real_gone']) db.prepare(`delete from ${table} where logged_by like 'seed-%' and draft like '${REAL_ID}%'`).run();
  for (const [n, { ago, who, rounds: scores }] of games.entries()) {
    const players = who.map((w, column) => {
      const guest = w.startsWith('guest:');
      return { id: realId(n, column), name: guest ? w.slice(6) : names.get(w)!, who: guest ? null : idOf(w) };
    });
    rounds.saveReal(players[0]!.who!, { draft: realId(n), was: null, rev: realId(n), players, rounds: scores, finished: true }, (account) => ({ account }), Math.round(now - ago * DAY_MS));
  }
}

/** What the bots in those are called, by seat. */
const BOT_NAMES = ['🤖 Ada', '🤖 Ben', '🤖 Cleo', '🤖 Dot', '🤖 Ezra', '🤖 Fig', '🤖 Gem'];

/**
 * Gives each account made here, and nobody else, SEED_PASSWORD, afresh: by the seed, and at a preview's boot, whose copy
 * of them has had it taken with everyone's (.github/workflows/preview.yml).
 */
export async function givePasswords(db: Db): Promise<void> {
  const hash = await hashPassword(SEED_PASSWORD); // (as Better Auth hashes one set by anyone)
  const now = new Date().toISOString();
  transaction(db, () => {
    db.prepare("delete from account where userId like 'seed-%'").run();
    db.prepare(`insert into account (id, accountId, providerId, userId, password, createdAt, updatedAt) select id, id, 'credential', id, ?, ?, ? from "user" where id like 'seed-%'`).run(hash, now, now);
  });
}

/** A real game for whoever `by` is to go on writing (`/dev/as/<handle>?real=<n>`): `n` rounds of five players, them and four guests. None, if they are writing one already. */
export function writeReal(rounds: Rounds, by: { id: string; name: string | null }, n: number): void {
  if (!(n >= 1) || rounds.realWriting(by.id)) return;
  const players = [by.name ?? 'You', 'Rosie', 'Manish', 'Bartholomew Fitzroy', 'Jo'].map((name, i) => ({ id: randomUUID(), name, who: i ? null : by.id }));
  const scores = Array.from({ length: Math.min(Math.floor(n), MAX_REAL_ROUNDS) }, (_, r) => players.map((_, seat) => ((r * 7 + seat * 11) % 31) - 8));
  rounds.saveReal(by.id, { draft: randomUUID(), was: null, rev: randomUUID(), players, rounds: scores, finished: false }, (who) => ({ account: who }));
}
