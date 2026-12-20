// The rounds played to the end, kept (server/db.ts): what a room hands over when a round is scored, and what is
// asked of them after: one person's record, how they have done against someone else, and how much the game is played. A hand someone played signed
// in is theirs; every hand, theirs or not, is kept with the name it was played under. And the games played with real
// cards and written down after (`saveReal`): kept apart from the rounds played here, with a record of their own.
import { lost } from '../shared/numbers';
import { REAL_LISTED, type Among, type BotLevel, type Page, type Person, type Played, type RealGame, type RealRounds, type RecordAmong, type Results, type RoundEnd, type RoundLine, type RoundResult, type RoundScore, type Stats, type Usage, type Versus } from '../shared/types';
import { transaction, type Db } from './db';
import type { RoundLog } from './roundlog';

/** A round as it ended, as a room tells it (server/room.ts, `settle`). */
export interface RoundRecord {
  /** The sitting it was played in (server/room.ts): the same for every round from a table's opening or start-over on. */
  game: string;
  /** The table's code, and which of its rounds this was (from 1). */
  code: string;
  number: number;
  end: RoundEnd;
  /** How long it was played, ms: from the word NERTZ! to its end, not counting time paused. */
  ms: number;
  /**
   * Each hand someone played (server/room.ts `acted`): its score, with who played it if they were signed in (`account`),
   * and for a bot's hand how quick it was. A hand nobody played is not here; a round with none is not kept (`keep`).
   */
  hands: (RoundScore & { player: number; name: string; account: string | null; bot: BotLevel | null; out: 'stood' | 'left' | 'kicked' | null })[];
  /**
   * Each snipe in it: the seat that sniped, the seat sniped, and the sniper's card. From a room (server/room.ts), online
   * or in a browser of today, the card is by its face (`0:7H`: server/roundlog.ts `faces`). Not every one kept is: a
   * round played offline in a browser from before that still sends the round's random id (server/stats.ts takes any
   * short text), and so do the snipes of rounds kept before it that have no log to name them from.
   */
  snipes: { by: number; of: number; card: string }[];
  /** How many times the table was stuck and had its stocks turned over (`GameState.reshuffles` as it ended): null where it is not known (a round played offline in a browser from before this). */
  reshuffles: number | null;
  /** The round to play back (server/roundlog.ts), where the room has all of it: of one played offline, only if it plays back here (server/stats.ts). Which build played it is said where it is kept. */
  log?: Omit<RoundLog, 'engine'>;
}

/** How many days `usage` counts day by day: a window of them, the latest ending today. */
export const USAGE_DAYS = 14;
/** The most sittings `usage` lists, the latest: its days count every one. */
export const USAGE_LISTED = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * The most the logs kept may come to, all of them together (each its header and events as they are kept, in bytes):
 * past it the oldest go (`keep`). They are in the one file everything kept is in, on a volume of 1 GB (fly.toml) that
 * the accounts and the pictures are on too, and anyone at all can have a round's log kept (server/room.ts
 * `LOG_BYTES`, each): so what they come to is this at most, however many rounds are played. Some 6,000 ordinary rounds.
 */
export const LOGS_BYTES = 300_000_000;

/** A date (`2026-11-22`) as UTC has it at `t`. */
const date = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** The clocks of `zone` (an IANA name): the date they say at `t`, and the time a date's midnight is by them. */
function clocks(zone: string): { date: (t: number) => string; midnight: (day: string) => number } {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  /** What they say at `t`, as if it were UTC's. */
  const wall = (t: number): number => {
    const p = Object.fromEntries(format.formatToParts(t).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  };
  return {
    date: (t) => date(wall(t)),
    // (Their offset from UTC at midnight, which across a change of the clocks is not the one at UTC's midnight.)
    midnight: (day) => {
      const utc = Date.parse(day);
      const near = utc - (wall(utc) - utc);
      return utc - (wall(near) - near);
    },
  };
}

/** Whether `zone` is a time zone's IANA name (`America/New_York`). */
export function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export interface Rounds {
  /**
   * Keeps `round`, played at `at`; one played offline with the id its browser gave it (`offline`), unless one of that id is kept already.
   * Its log is kept with it, and where the logs would then come to more than they may (LOGS_BYTES), the oldest kept go
   * first until they would not: a log only, its round and hands stay as they are.
   */
  keep(round: RoundRecord, at?: number, offline?: string): void;
  /** The id `account`'s sitting `game`, played offline, is kept under: drawn the first time, the same after, and forgotten with the account. */
  offline(account: string, game: string): string;
  /** The record of whoever `account` is, over the rounds `among` says: all noughts for someone who has played none. */
  stats(account: string, among?: RecordAmong): Stats;
  /** A page's figures together, the owner's and (on someone else's page) the visitor's against them. */
  record(account: string, viewer: string, among?: RecordAmong): Pick<Page, 'stats' | 'versus'>;
  /** You against each other person you played here, over all rounds together. */
  comparisons(account: string): Map<string, Results>;
  /**
   * Keeps `by`'s real game of `draft` (the browser's, for the sheet) as it is written now, at `at`: its players in the
   * sheet's order, each under a name and, for one with an account, theirs (no account twice), and its rounds (one with
   * no score in it is none). Its id. Unfinished, it counts for nobody and is seen by `by` alone, and `by` has one at
   * most: a new draft takes the place of the last. Sent `finished`, it is finished from then on, and sent again it is
   * edited. An unfinished one with no players is none: null.
   */
  saveReal(by: string, draft: string, players: { name: string; account: string | null }[], rounds: RealRounds, finished: boolean, at?: number): string | null;
  /** `by`'s game of `draft`, as it is kept: whether it is finished, and its players with an account (each as they are now). Null for none. */
  realDraft(by: string, draft: string): { finished: boolean; accounts: { id: string; handle: string | null }[] } | null;
  /**
   * How many of the finished real games `by` wrote down have a guest of this name (in any case) in them, and not
   * `account`. One with two such guests is not counted: nothing says which of them it is.
   */
  realGuests(by: string, name: string, account: string): number;
  /** Makes the guest in every one of those (`realGuests`) `account`, all or none of them, under the name they have: how many. */
  linkReal(by: string, name: string, account: string): number;
  /**
   * The real games `account` wrote down, or is in and are finished: its unfinished one first, then the latest; REAL_LISTED
   * at most, past the first `skip`. Or (`id`) that one alone, if it is one of them.
   */
  real(account: string, skip?: number, id?: string): RealGame[];
  /**
   * Takes the real game `id` off `account`'s record: the game itself goes, for whoever wrote it down; anyone else in
   * it is taken off it, their scores left under the name they were written with, as a guest's. False for a game that
   * is neither.
   */
  unreal(account: string, id: string): boolean;
  /**
   * How much the game is played: each of USAGE_DAYS days, the window `back` windows before the one ending the day of
   * `now`, and the latest USAGE_LISTED sittings ended in it. A day is a date in the asker's `zone` (an IANA name, as
   * their browser says); a sitting is on one day, its last round's, in its bar as in the list. `among` picks sittings: one
   * is there if any of its rounds is of that kind, and counts whole, with every round of it and whoever played them.
   */
  usage(zone?: string, among?: Among, now?: number, back?: number): Omit<Usage, 'total'>;
  /** How much the game has been played all told: every sitting `among` picks, whole, as for `usage`. */
  total(among?: Among): Played;
  /** The score sheet of the sitting `game`, round by round as at its table, from what was kept of them: none for a sitting not kept, or not among those `among` picks. */
  sitting(game: string, among?: Among): RoundResult[];
  /** The rounds kept, by id, oldest first (by when each was played: one played offline is kept later than it was played): those `account` has a hand in, or every one (null). */
  logs(account: string | null): number[];
  /**
   * The round `id` as one line of JSON, for whoever wants to look over how it was played (server/stats.ts, `/logs`):
   * `{ round, at, game, code, number, ending, ms, reshuffles, hands, snipes, log }`, with `log` the round to play back
   * (server/roundlog.ts `RoundLog`), or null where none was kept. Whose a hand is (`account`) is said of `shown` alone,
   * or of everyone ('all'). Null for a round not kept.
   */
  logged(id: number, shown: string): string | null;
  /**
   * Leaves `account`'s hands as they were played, but nobody's and with no name: the rounds stay whole for everyone else
   * who played them. Every log that names it stays too, its seat nobody's (one it was dealt in at and never played
   * too); and its sittings played offline stay, but nothing says whose they were. In real games likewise: their scores
   * stay, nobody's and with no name, and so does a game they wrote down, which is then nobody's to delete.
   */
  forget(account: string): void;
}

/**
 * Whether the round `id` (an SQL expression) is among those `$among` says: every one, or those of one kind
 * (`GAME_KINDS`), by its hands. No bot: humans; two people or more and a bot: mixed; one person or none: bots. (A round
 * of one hand, a person's, has no bot: humans. A record counts it, but no one is beaten in it: see `stats`.)
 */
const counted = (id: string): string =>
  `($among = 'all' or $among = (select case when sum(k.bot is not null) = 0 then 'humans' when sum(k.bot is null) >= 2 then 'mixed' else 'bots' end
                                  from hand k where k.round = ${id}))`;

/**
 * A score against the best of the others (a record), or against one of them (you against them).
 * With nobody to beat one of the scores is null, and the round counts for none of the three.
 */
const results = (score: string, against: string, prefix = '') => `
  count(*) filter (where ${score} is not null and ${against} is not null) as ${prefix}contested,
  count(*) filter (where ${score} > ${against}) as ${prefix}won,
  count(*) filter (where ${score} = ${against}) as ${prefix}tied`;

/** How many finished below this score, a tie counting half (less the half for the hand itself). */
const below = (score: string) => `sum((o.delta < ${score}) + (o.delta = ${score}) * 0.5) - 0.5`;

/**
 * One line per round on the page: its owner's hand h, the visitor's v if they played, and every score o.
 * Count both places on the same pass. A real game's other scores need no names or accounts looked up.
 */
const places = (from: string, group: string, hand = 'h.account, h.played, h.nertz_left, h.nertz') => `with placed as (
  select h.round, h.seat, h.delta, ${hand},
         v.seat as visitor, v.delta as score, max(o.delta) filter (where o.seat <> h.seat) as best,
         count(*) - 1 as others, ${below('h.delta')} as ownerPlace, ${below('v.delta')} as visitorPlace
    from ${from}
   group by ${group})`;

const here = places(
  `hand h left join hand v on v.account = $viewer and v.round = h.round
   join hand o on o.round = h.round
   where h.account = $account and ${counted('h.round')}`,
  'h.round',
);
// Start with the owner's games in order, then their rounds. CROSS JOIN keeps SQLite from looking up both
// players again for every other score in the round, and grouping all those rows in a temporary table.
const real = places(
  `real_player a join real_game g on g.id = a.game and g.finished_at is not null
   left join real_player p on p.account = $viewer and p.game = a.game
   join real_score h on h.game = a.game and h.seat = a.seat
   left join real_score v on v.game = h.game and v.round = h.round and v.seat = p.seat
   cross join real_score o on o.game = h.game and o.round = h.round
   where a.account = $account`,
  'a.game, h.round',
  'a.account, null as played, null as nertz_left, null as nertz',
);

const snipes = (which: string) => `coalesce(sum((select count(*) from snipe s where s.round = placed.round and ${which})), 0)`;
const playedHere = {
  made: snipes('s.by_seat = seat'),
  suffered: snipes('s.of_seat = seat'),
  onThem: snipes('s.by_seat = visitor and s.of_seat = seat'),
  onYou: snipes('s.by_seat = seat and s.of_seat = visitor'),
};
const playedAway = { made: '0', suffered: '0', onThem: '0', onYou: '0' };

// Edge: the places between the two over the size of the table less one, averaged over their rounds together.
const against = (s: typeof playedHere) => `${results('score', 'delta', 'vs_')},
  coalesce(avg((visitorPlace - ownerPlace) / others), 0) as edge,
  coalesce(sum(score), 0) as yours, coalesce(sum(delta) filter (where score is not null), 0) as theirs,
  ${s.onThem} as onThem, ${s.onYou} as onYou`;
const figures = (source: string, s: typeof playedHere) => `${source}
  select count(*) as rounds, ${results('delta', 'best')},
         coalesce(sum(nertz), 0) as nertz, coalesce(sum(delta), 0) as points, max(delta) as bestPoints,
         coalesce(sum(played), 0) as cards, max(played) as bestCards, coalesce(sum(nertz_left), 0) as nertzLeft,
         avg(ownerPlace / others) as ahead, ${s.made} as snipes, ${s.suffered} as sniped,
         ${against(s)}
    from placed`;

/** The visitor against the owner, from the same row as the record. */
type Comparison = { vs_contested: number; vs_won: number; vs_tied: number; edge: number; yours: number; theirs: number; onThem: number; onYou: number };
const comparison = (v: Comparison): Versus => ({
  contested: v.vs_contested, won: v.vs_won, tied: v.vs_tied,
  edge: v.edge, points: v.yours, theirs: v.theirs, snipes: v.onThem, sniped: v.onYou,
});

/** The rounds kept in `db`; `logsBytes`, the most their logs may come to (LOGS_BYTES, but to a test). */
export function openRounds(db: Db, logsBytes = LOGS_BYTES): Rounds {
  const round = db.prepare('insert into round (created_at, game, code, number, ending, ms, offline, voters, reshuffles) values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (offline) do nothing');
  const hand = db.prepare('insert into hand (round, seat, player, name, account, bot, out, played, nertz_left, delta, nertz) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const snipe = db.prepare('insert into snipe (round, by_seat, of_seat, card) values (?, ?, ?, ?)');
  const log = db.prepare('insert into round_log (round, header, events) values (?, ?, ?)');
  // What the logs kept come to, and the oldest of them: the one kept first (not the one played first: a round played
  // offline says itself when it was). Their lengths are read off each row's head, not from the text.
  const logsSize = db.prepare('select coalesce(sum(octet_length(header) + octet_length(events)), 0) as bytes from round_log');
  const oldestLog = db.prepare('select round, octet_length(header) + octet_length(events) as bytes from round_log order by round limit 1');
  const dropLog = db.prepare('delete from round_log where round = ?');
  /**
   * What the logs kept come to, bytes, so that keeping a round does not count them all again: null where it is not
   * known (not yet asked; after `forget`, which shortens some), and then counted from the table. (Nothing else writes
   * them while the server is up.)
   */
  let logsKept: number | null = null;
  const played = db.prepare(figures(here, playedHere));
  const written = db.prepare(figures(real, playedAway));
  const record: Rounds['record'] = (account, viewer, among = 'all') => {
    const who = { $account: account, $viewer: viewer === account ? null : viewer };
    const s = (among === 'real' ? written.get(who) : played.get({ ...who, $among: among })) as unknown as Stats & Comparison;
    const { rounds, contested, won, tied, nertz, points, bestPoints, cards, bestCards, nertzLeft, ahead, snipes, sniped } = s;
    return { stats: { rounds, contested, won, tied, nertz, points, bestPoints, cards, bestCards, nertzLeft, ahead, snipes, sniped }, versus: viewer === account ? null : comparison(s) };
  };
  const comparisons = db.prepare(`select h.account, ${results('v.delta', 'h.delta')}
    from hand v join hand h on h.round = v.round
    where v.account = $viewer and h.account is not null and h.seat <> v.seat group by h.account`);
  // The sittings `$among` picks (a sitting is one kind of game if any of its rounds is) whose last round was from
  // `$since` until `$until`, each with that round's code and time. Found by the rounds in that window, not by every one.
  const ended = `with ended as (
       select r.game, r.code, max(r.created_at) as at from round r
        where r.created_at >= $since and r.created_at < $until
        group by r.game
       having not exists (select 1 from round l where l.game = r.game and l.created_at >= $until)
          and ($among = 'all' or exists (select 1 from round k where k.game = r.game and ${counted('k.id')})))`;
  // Each, whole: its rounds, how long they were played, and its hands played as a guest (or by an account since gone) or by a bot.
  const sittings = db.prepare(
    `${ended}
     select e.game, e.code, e.at, count(*) as rounds, sum(r.ms) as ms,
            sum((select count(*) from hand h where h.round = r.id and h.account is null and h.bot is null)) as guests,
            sum((select count(*) from hand h where h.round = r.id and h.bot is not null)) as bots
       from ended e join round r on r.game = e.game
      group by e.game order by e.at desc`,
  );
  // Who played in each, in the order they came to it, each under the name and account of their last hand in it. (An
  // account gone leaves its hands with no name: it is not listed.)
  const players = db.prepare(
    `${ended}
     select r.game, h.name, h.account, h.bot is not null as bot, max(r.number)
       from ended e join round r on r.game = e.game join hand h on h.round = r.id
      where h.name <> ''
      group by r.game, h.player order by r.game, h.player`,
  );
  const earlier = db.prepare(`select exists (select 1 from round r where r.created_at < $since and ${counted('r.id')}) as earlier`);
  const total = db.prepare(
    `select count(distinct r.game) as games, count(distinct r.id) as rounds, count(distinct h.account) as players,
            coalesce(sum(h.account is null and h.bot is null), 0) as guests, coalesce(sum(h.bot is not null), 0) as bots
       from round r left join hand h on h.round = r.id
      where $among = 'all' or r.game in (select k.game from round k where ${counted('k.id')})`,
  );
  /** Whether the sitting `game` is among those `$among` picks. */
  const picked = db.prepare(`select $among = 'all' or exists (select 1 from round k where k.game = $game and ${counted('k.id')}) as picked`);
  const count = (p: Played): Played => ({ games: p.games, rounds: p.rounds, players: p.players, guests: p.guests, bots: p.bots });
  // (By the header itself: a seat dealt in that never played has no hand.)
  const logsOf = db.prepare('select round, header from round_log where instr(header, ?) > 0');
  const relog = db.prepare('update round_log set header = ? where round = ?');
  const forget = db.prepare("update hand set account = null, name = '' where account = ?");
  const unwrite = db.prepare('delete from real_game where logged_by = ? and finished_at is null and draft <> ?');
  const realGame = db.prepare(
    `insert into real_game (id, created_at, logged_by, draft, finished_at) values (lower(hex(randomblob(16))), $at, $by, $draft, $finished)
       on conflict (logged_by, draft) do update set finished_at = coalesce(finished_at, excluded.finished_at) returning id, finished_at is not null as finished`,
  );
  const realOfDraft = db.prepare('select id, finished_at is not null as finished from real_game where logged_by = ? and draft = ?');
  const realAccounts = db.prepare('select p.account as id, f.handle from real_player p join profile f on f.account = p.account where p.game = ?');
  const realClear = ['delete from real_score where game = ?', 'delete from real_player where game = ?'].map((sql) => db.prepare(sql));
  const realNone = db.prepare('delete from real_game where id = ?');
  const realPlayer = db.prepare('insert into real_player (game, seat, name, account) values (?, ?, ?, ?)');
  const realScore = db.prepare('insert into real_score (game, round, seat, delta) values (?, ?, ?, ?)');
  const realOf = db.prepare(
    `select g.id, g.created_at as at, g.logged_by is $account as mine, g.finished_at is not null as finished, g.draft from real_game g
      where (g.logged_by = $account or (g.finished_at is not null and exists (select 1 from real_player p where p.game = g.id and p.account = $account)))
        and ($id is null or g.id = $id)
      order by g.finished_at is null desc, g.created_at desc, g.id limit ${REAL_LISTED} offset $skip`,
  );
  const realPlayers = db.prepare('select p.seat, p.name, p.account, f.handle, f.private from real_player p left join profile f on f.account = p.account where p.game = ? order by p.seat');
  const realScores = db.prepare('select round, seat, delta from real_score where game = ? order by round, seat');
  const dropReal = db.prepare('delete from real_game where id = ? and logged_by = ?');
  const realGuests = db.prepare(
    `select p.game, p.seat, p.name from real_player p join real_game g on g.id = p.game
      where g.logged_by = $by and g.finished_at is not null and p.account is null
        and not exists (select 1 from real_player o where o.game = p.game and o.account = $account)
      order by p.game`,
  );
  const linkReal = db.prepare('update real_player set account = ? where game = ? and seat = ?');
  // (Names compared here: SQLite's lower() knows only ASCII's letters.)
  const guestsOf = (by: string, name: string, account: string): { game: string; seat: number }[] =>
    (realGuests.all({ $by: by, $account: account }) as { game: string; seat: number; name: string }[])
      .filter((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase())
      .filter((p, i, all) => all[i - 1]?.game !== p.game && all[i + 1]?.game !== p.game);
  const leaveReal = db.prepare('update real_player set account = null where game = ? and account = ?');
  // (Its unfinished game is nobody's to finish: it goes.)
  const forgetReal = ['delete from real_game where logged_by = ? and finished_at is null', "update real_player set account = null, name = '' where account = ?", 'update real_game set logged_by = null where logged_by = ?'].map((sql) => db.prepare(sql));
  const offline = db.prepare('insert into offline_sitting (account, game, id) values (?, ?, lower(hex(randomblob(16)))) on conflict (account, game) do update set id = id returning id');
  const unsat = db.prepare('delete from offline_sitting where account = ?');
  const sitting = db.prepare('select id, number, ending, ms, voters from round where game = ? order by number, id');
  const hands = db.prepare('select seat, player, name, played, nertz_left as nertzLeft, delta, nertz from hand where round = ? order by seat');
  const snipes = db.prepare('select by_seat as by, of_seat as of, count(*) as n from snipe where round = ? group by by_seat, of_seat order by n desc, by_seat, of_seat');
  const logsOfAll = db.prepare('select id from round order by created_at, id');
  const logsOfOne = db.prepare('select id from round where id in (select round from hand where account = ?) order by created_at, id');
  const loggedRound = db.prepare('select id as round, created_at as at, game, code, number, ending, ms, reshuffles from round where id = ?');
  const loggedHands = db.prepare('select seat, name, account, bot, out, played, nertz_left as nertzLeft, delta, nertz from hand where round = ? order by seat');
  const loggedSnipes = db.prepare('select by_seat as by, of_seat as of, card as sniperCard from snipe where round = ? order by by_seat, of_seat, card');
  const loggedLog = db.prepare('select header, events from round_log where round = ?');
  return {
    logs: (account) => (account === null ? logsOfAll.all() : logsOfOne.all(account)).map((r) => (r as { id: number }).id),
    logged(id, shown) {
      const round = loggedRound.get(id);
      if (!round) return null;
      const said = <T extends { account: string | null }>(h: T): T => (shown === 'all' || h.account === shown ? h : { ...h, account: null });
      const hands = (loggedHands.all(id) as unknown as { account: string | null; nertz: number }[]).map((h) => ({ ...said(h), nertz: h.nertz === 1 }));
      const kept = loggedLog.get(id) as { header: string; events: string } | undefined;
      const header = kept && (JSON.parse(kept.header) as Omit<RoundLog, 'events'>);
      // (The events, most of a round's bytes, go as they were kept, not read and written again.)
      const log = header ? `${JSON.stringify({ ...header, seats: header.seats.map(said) }).slice(0, -1)},"events":${kept.events}}` : 'null';
      return `${JSON.stringify({ ...round, hands, snipes: loggedSnipes.all(id) }).slice(0, -1)},"log":${log}}`;
    },
    keep(r, at = Date.now(), offline) {
      if (!r.hands.length) return; // (nobody played it)
      let logs = logsKept;
      transaction(db, () => {
        const made = round.run(at, r.game, r.code, r.number, r.end.by, Math.round(r.ms), offline ?? null, r.end.by === 'vote' ? r.end.voters : null, r.reshuffles);
        if (!made.changes) return;
        const id = made.lastInsertRowid;
        for (const h of r.hands) hand.run(id, h.seat, h.player, h.name, h.account, h.bot, h.out, h.played, h.nertzLeft, h.delta, r.end.by === 'nertz' && r.end.out.includes(h.seat) ? 1 : 0);
        if (r.log) {
          const { events, ...header } = r.log;
          const [head, done] = [JSON.stringify({ engine: process.env.FLY_IMAGE_REF ?? null, ...header }), JSON.stringify(events)];
          // Room is made before it is written, so that it takes the place the logs that go leave: the file need not grow.
          let bytes = (logs ?? (logsSize.get() as { bytes: number }).bytes) + Buffer.byteLength(head) + Buffer.byteLength(done);
          while (bytes > logsBytes) {
            const oldest = oldestLog.get() as { round: number; bytes: number } | undefined;
            if (!oldest) break;
            dropLog.run(oldest.round);
            bytes -= oldest.bytes;
          }
          log.run(id, head, done);
          logs = bytes;
        }
        for (const s of r.snipes) snipe.run(id, s.by, s.of, s.card);
      });
      logsKept = logs; // (once it is kept: a round that was not has left the logs as they were)
    },
    offline: (account, game) => (offline.get(account, game) as { id: string }).id,
    record,
    stats: (account, among) => record(account, account, among).stats,
    comparisons: (account) => {
      const rows = comparisons.all({ $viewer: account }) as unknown as (Results & { account: string })[];
      return new Map(rows.map(({ account, ...result }) => [account, result]));
    },
    usage: (zone = 'UTC', among = 'all', now = Date.now(), back = 0) => {
      const there = clocks(zone);
      /** Midnight (as if it were UTC's) on the window's last day there. */
      const last = Date.parse(there.date(now)) - back * USAGE_DAYS * DAY_MS;
      const dates = Array.from({ length: USAGE_DAYS }, (_, i) => date(last - (USAGE_DAYS - 1 - i) * DAY_MS));
      const window = { $since: there.midnight(dates[0]!), $until: there.midnight(date(last + DAY_MS)), $among: among };
      const who = new Map<string, { name: string; account: string | null; bot: number }[]>();
      for (const p of players.all(window) as { game: string; name: string; account: string | null; bot: number }[]) {
        if (!who.get(p.game)?.push(p)) who.set(p.game, [p]);
      }
      const days = new Map(dates.map((day) => [day, { day, games: 0, rounds: 0, players: new Set<string>(), guests: 0, bots: 0 }]));
      // (Where the clocks skip a midnight, the window can begin before its first day there: what ended then is not in it.)
      const games = (sittings.all(window) as { game: string; code: string; at: number; rounds: number; ms: number; guests: number; bots: number }[]).filter((g) => days.has(there.date(g.at)));
      for (const g of games) {
        const d = days.get(there.date(g.at))!;
        d.games++;
        d.rounds += g.rounds;
        d.guests += g.guests;
        d.bots += g.bots;
        for (const p of who.get(g.game) ?? []) if (p.account) d.players.add(p.account);
      }
      return {
        days: [...days.values()].map((d) => ({ ...d, players: d.players.size })),
        earlier: (earlier.get({ $since: window.$since, $among: among }) as { earlier: number }).earlier === 1,
        games: games.slice(0, USAGE_LISTED).map((g) => ({
          game: g.game,
          at: g.at,
          code: g.code,
          rounds: g.rounds,
          ms: g.ms,
          players: (who.get(g.game) ?? []).map((p) => ({ name: p.name, as: p.bot ? ('bot' as const) : p.account ? ('account' as const) : ('guest' as const) })),
        })),
      };
    },
    total: (among = 'all') => count(total.get({ $among: among }) as unknown as Played),
    sitting: (game, among = 'all') => {
      if (!(picked.get({ $game: game, $among: among }) as { picked: number }).picked) return [];
      /** Each player's running total, rounds and Nertz calls so far in the sitting. */
      const so = new Map<number, { total: number; rounds: number; calls: number }>();
      return (sitting.all(game) as { id: number; number: number; ending: RoundEnd['by']; ms: number; voters: number | null }[]).map((r): RoundResult => {
        const lines = hands.all(r.id) as unknown as (RoundScore & { player: number; name: string; nertz: number })[];
        const out = lines.filter((h) => h.nertz).map((h) => h.seat);
        const scores = lines.map((h): RoundLine => {
          const was = so.get(h.player) ?? { total: 0, rounds: 0, calls: 0 };
          const then = { total: was.total + h.delta, rounds: was.rounds + 1, calls: was.calls + h.nertz };
          so.set(h.player, then);
          // (An account gone leaves its hands with no name.)
          return { seat: h.seat, id: h.player, name: h.name || '—', played: h.played, nertzLeft: h.nertzLeft, delta: h.delta, ...then };
        });
        // (Which of those out called Nertz is not kept; nor, before `round.voters`, how many voted to end a round: one.)
        const end: RoundEnd = r.ending === 'nertz' ? { by: 'nertz', seat: out[0] ?? 0, out } : r.ending === 'jam' ? { by: 'jam' } : { by: 'vote', voters: r.voters ?? 1 };
        const sniped = snipes.all(r.id) as unknown as { by: number; of: number; n: number }[];
        return { round: r.number, ms: r.ms, end, scores, ...(sniped.length ? { snipes: sniped } : {}) };
      });
    },
    saveReal: (by, draft, players, rounds, finished, at = Date.now()) =>
      transaction(
        db,
        () => {
          // (Sent late by a browser that has not heard this one was finished, it takes the place of none begun since.)
          if (!finished && !(realOfDraft.get(by, draft) as { finished: number } | undefined)?.finished) unwrite.run(by, draft);
          const kept = realGame.get({ $at: at, $by: by, $draft: draft, $finished: finished ? at : null }) as { id: string; finished: number };
          for (const c of realClear) c.run(kept.id);
          if (!kept.finished && !players.length) {
            realNone.run(kept.id);
            return null;
          }
          players.forEach((p, seat) => realPlayer.run(kept.id, seat, p.name, p.account));
          rounds.filter((r) => r.some((n) => n !== null)).forEach((scores, i) => scores.forEach((delta, seat) => delta !== null && realScore.run(kept.id, i + 1, seat, delta)));
          return kept.id;
        },
        true,
      ),
    realDraft: (by, draft) => {
      const kept = realOfDraft.get(by, draft) as { id: string; finished: number } | undefined;
      return kept ? { finished: kept.finished === 1, accounts: realAccounts.all(kept.id) as { id: string; handle: string | null }[] } : null;
    },
    realGuests: (by, name, account) => guestsOf(by, name, account).length,
    linkReal: (by, name, account) =>
      transaction(
        db,
        () => {
          const guests = guestsOf(by, name, account);
          for (const { game, seat } of guests) linkReal.run(account, game, seat);
          return guests.length;
        },
        true,
      ),
    real: (account, skip = 0, id) =>
      (realOf.all({ $account: account, $skip: skip, $id: id ?? null }) as { id: string; at: number; mine: number; finished: number; draft: string }[]).map((g): RealGame => {
        const players = realPlayers.all(g.id) as { seat: number; name: string; account: string | null; handle: string | null; private: number | null }[];
        const rounds: RealRounds = [];
        for (const { round, seat, delta } of realScores.all(g.id) as { round: number; seat: number; delta: number }[]) (rounds[round - 1] ??= players.map(() => null))[seat] = delta;
        // (A round's number is its place: none is kept without a score. An account gone leaves its scores with no name.)
        // A private page's handle is told to nobody else but whoever wrote the game down: it is what keeps them in it as it is edited.
        return {
          id: g.id,
          at: g.at,
          mine: g.mine === 1,
          finished: g.finished === 1,
          ...(g.mine === 1 && { draft: g.draft }),
          players: players.map((p) => ({ name: p.name || '—', you: p.account === account, handle: p.private && g.mine !== 1 && p.account !== account ? null : p.handle })),
          rounds,
        };
      }),
    unreal: (account, id) => dropReal.run(id, account).changes > 0 || leaveReal.run(id, account).changes > 0,
    forget(account) {
      for (const { round, header } of logsOf.all(`"account":${JSON.stringify(account)}`) as { round: number; header: string }[]) {
        const h = JSON.parse(header) as Omit<RoundLog, 'events'>;
        relog.run(JSON.stringify({ ...h, seats: h.seats.map((s) => (s.account === account ? { ...s, account: null } : s)) }), round);
      }
      forget.run(account);
      for (const f of forgetReal) f.run(account);
      unsat.run(account);
      logsKept = null;
    },
  };
}

// Tabs opened before this release. Remove this block after the release, along with the calls for asks without
// ?list or &results. They count a shared first as a win, and read all of Versus even in a list showing only W–L.
export const oldStats = ({ contested, tied, won, ...stats }: Stats) => ({ ...stats, won: won + tied });
const oldCounts = ({ contested, won, tied, ...rest }: Versus) => ({ ...rest, rounds: contested, ahead: won, behind: lost({ contested, won, tied }) });
export const oldPage = ({ stats, versus, ...page }: Page) => ({ ...page, stats: oldStats(stats), versus: versus && oldCounts(versus) });

function opponents(db: Db, account: string) {
  const together = places(
    `hand v join hand h on h.round = v.round join hand o on o.round = h.round
     where v.account = $viewer and h.account is not null and h.seat <> v.seat`,
    'v.round, h.seat',
  );
  const query = db.prepare(`${together} select account, ${against(playedHere)} from placed group by account`);
  const rows = query.all({ $viewer: account }) as unknown as (Comparison & { account: string })[];
  return new Map(rows.map((row) => [row.account, comparison(row)]));
}

const NO_CONTEST: Versus = { contested: 0, won: 0, tied: 0, edge: 0, points: 0, theirs: 0, snipes: 0, sniped: 0 };

export function oldList(db: Db | null, account: string, list: (Person & { id: string })[]) {
  const both = db && list.some((p) => p.handle) ? opponents(db, account) : null;
  return list.flatMap(({ id, unfollow, ...person }) => {
    if (!person.handle && !person.name) return []; // (the older list would draw a blank line)
    return [{ ...person, versus: person.handle && both ? oldCounts(both.get(id) ?? NO_CONTEST) : null }];
  });
}
