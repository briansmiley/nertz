// The rounds played to the end, kept (server/db.ts): what a room hands over when a round is scored, and what is
// asked of them after: one person's record, how they have done against someone else, and how much the game is played. A hand someone played signed
// in is theirs; every hand, theirs or not, is kept with the name it was played under. And the games played with real
// cards and written down after (`saveReal`): kept apart from the rounds played here, with a record of their own.
import { levelsFor } from '../shared/protocol';
import { MAX_REAL_GAMES, REAL_LISTED, RECORD_SPANS, type Among, type BotLevel, type BotMatchups, type Page, type Played, type RealGame, type RealGameSent, type RealLine, type RealPlayer, type RealRounds, type RecordAmong, type RecordSpan, type Results, type RoundEnd, type RoundLine, type RoundResult, type RoundScore, type Stats, type Usage, type Versus } from '../shared/types';
import { transaction, type Db } from './db';
import { forget } from './forget';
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

/** A real game as its writer sent it (shared/types.ts `RealGameSent`), each player said by the word its writer has for them (`who`): whose it is is asked only once the sheet is one to keep. */
export type RealSheet = Omit<RealGameSent, 'by'>;

/** Whose a writer's word for someone is: an account, one of those already in the game (`there`) or one they can put in it; else nobody's (`lost`), or that of an account since deleted (`gone`). */
export type Named = (who: string, there: string[]) => { account: string } | 'lost' | 'gone';

/** The name on a sheet of an account since deleted. */
const NOBODY = '—';

/**
 * What came of sending one: the game as it is kept now; `stale`, it was made from another revision than the one kept,
 * which is as it was (null: its writer deleted it, the one way a game goes); it cannot be kept with the people in the
 * columns of those ids (`off`: the name each is left as a guest's under); or its writer has as many as are kept. (Here as everywhere in this file, who someone in a game is (`RealPlayer.who`) is their account.)
 */
export type RealSaved = { game: RealGame } | { stale: RealGame | null } | { off: Record<string, string> } | { full: true };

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
   * Keeps `round`, played at `at`, once: by sitting and round number here, by the id its browser gave it (`offline`) otherwise.
   * Its log is kept with it, and where the logs would then come to more than they may (LOGS_BYTES), the oldest kept go
   * first until they would not: a log only, its round and hands stay as they are.
   */
  keep(round: RoundRecord, at?: number, offline?: string): void;
  /** The id `account`'s sitting `game`, played offline, is kept under: drawn the first time, the same after, and forgotten with the account. */
  offline(account: string, game: string): string;
  /** The record of whoever `account` is, over the rounds `among` says, as far back from `now` as `span` says: all noughts for someone who has played none. */
  stats(account: string, among?: RecordAmong, span?: RecordSpan, now?: number): Stats;
  /**
   * A page's figures together, the owner's and (on someone else's page) the visitor's against them. A `span` of rounds
   * is the owner's latest for theirs (against bots, for each level apart: `BotMatchups`), and for the visitor's against
   * them the latest that both played.
   */
  record(account: string, viewer: string, among?: RecordAmong, span?: RecordSpan, now?: number): Pick<Page, 'stats' | 'versus'>;
  /** You against each other person you played here, over all rounds together. */
  comparisons(account: string): Map<string, Results>;
  /**
   * Keeps `by`'s real game as it is written now, at `at`: the one way a sheet is kept, as it is being written, finished
   * and edited. It takes the place of the game kept of its draft, or (unfinished, and there is none) of `by`'s unfinished
   * one, there being one at most: only if it was made from that game's
   * revision (`was`), and never an unfinished one a finished game's. Else it is `stale`, and nothing is touched. With
   * none there, it is kept, whatever it was made from. One kept already (its `rev`) is answered as it was, whoever its players are by now: they are looked up (`named`) only after that. They are in the
   * sheet's order, each column under the name it was first kept with and, for one with an account, theirs (no account
   * twice, nor one that took itself off the game); a round with no score in it is none. Unfinished, it counts for nobody
   * and is seen by `by` alone, and with no players it is kept still, but not listed, and begun as it next has some. One
   * deleted (`dropReal`) is not made again.
   */
  saveReal(by: string, sheet: RealSheet, named: Named, at?: number): RealSaved;
  /**
   * The finished real games `by` wrote down that have a guest of this name (in any case) in them, and not `account`, nor
   * were left by them: the revision of each, by its id. One with two such guests is not among them, nor one whose guest is
   * from before it was kept who left: nothing says which of them it is, or that they did not.
   */
  realGuests(by: string, name: string, account: string): Record<string, string>;
  /** Makes the guest in those of `games` that are still as they were (`realGuests`) `account`, all or none of them, under the name they have: how many. */
  linkReal(by: string, name: string, account: string, games: Record<string, unknown>): number;
  /**
   * The real games `account` wrote down, or is in and are finished: its unfinished one first, then the latest;
   * REAL_LISTED at most. Or those after the finished one begun `at` and of that `id`, whether or not it is there still.
   */
  real(account: string, after?: { at: number; id: string }): RealLine[];
  /** The real game `id`, if it is one of them; and the one `account` is writing. */
  realGame(account: string, id: string): RealGame | null;
  realWriting(account: string): RealGame | null;
  /** Deletes the real game `id` for good, for whoever wrote it down, if it is still the revision `rev`: else it is as it was (`stale`). Null for no such game of theirs. */
  dropReal(account: string, id: string, rev: unknown): { stale: RealGame } | { gone: true } | null;
  /** Takes `account` off the real game `id`, for good: their scores are left under the name they were written with, as a guest's. False for its writer, or a game they are not in. */
  leaveReal(account: string, id: string): boolean;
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

/** A score against one of the others, over the rounds `of` says: a round only one of them has a score in counts for none of the three. */
const results = (score: string, against: string, prefix = '', of = 'true') => `
  count(*) filter (where ${of} and ${score} is not null and ${against} is not null) as ${prefix}contested,
  count(*) filter (where ${of} and ${score} > ${against}) as ${prefix}won,
  count(*) filter (where ${of} and ${score} = ${against}) as ${prefix}tied`;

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

// (Only the recent ones: those since $since (with $both, only what the visitor played too), and the latest $most of
// them, any number at -1. Of two played at the same time the later kept is the later; every round of a real game is
// played as its game is, in their order, and two games begun at the same time are in the order they are listed in
// (`realLines`). Asked apart from all of them, which then need no times looked up nor sorting.)
const together = 'and (v.seat is not null or not $both)';
const playedAt = '(select r.created_at from round r where r.id = h.round)';
const here = (recent: boolean) => places(
  `hand h left join hand v on v.account = $viewer and v.round = h.round
   join hand o on o.round = h.round
   where h.account = $account ${recent ? `and ${playedAt} >= $since ${together}` : ''} and ${counted('h.round')}`,
  `h.round ${recent ? `order by ${playedAt} desc, h.round desc limit $most` : ''}`,
);
// Start with the owner's games in order, then their rounds. CROSS JOIN keeps SQLite from looking up both
// players again for every other score in the round, and grouping all those rows in a temporary table.
const real = (recent: boolean) => places(
  `real_player a join real_game g on g.id = a.game and g.finished_at is not null
   left join real_player p on p.account = $viewer and p.game = a.game
   join real_score h on h.game = a.game and h.seat = a.seat
   left join real_score v on v.game = h.game and v.round = h.round and v.seat = p.seat
   cross join real_score o on o.game = h.game and o.round = h.round
   where a.account = $account ${recent ? `and g.created_at >= $since ${together}` : ''}`,
  `a.game, h.round ${recent ? 'order by g.created_at desc, a.game, h.round desc limit $most' : ''}`,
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
  ${results('score', 'delta', 'alone_', 'others = 1')},
  coalesce(avg((visitorPlace - ownerPlace) / others), 0) as edge,
  coalesce(sum(score), 0) as yours, coalesce(sum(delta) filter (where score is not null), 0) as theirs,
  ${s.onThem} as onThem, ${s.onYou} as onYou`;
const figures = (source: string, s: typeof playedHere) => `${source}
  select count(*) as rounds, count(best) as contested, count(*) filter (where delta >= best) as won,
         coalesce(sum(nertz), 0) as nertz, coalesce(sum(delta), 0) as points, max(delta) as bestPoints,
         coalesce(sum(played), 0) as cards, coalesce(sum(nertz_left), 0) as nertzLeft,
         avg(ownerPlace / others) as ahead, ${s.made} as snipes, ${s.suffered} as sniped,
         ${against(s)}
    from placed`;

/** The levels a record says matchups against. */
const LEVELS = levelsFor(false);
/**
 * The owner's hand m against each bot b of those levels, a line for each two (`BotMatchups`), and every score o of their round.
 * The latest so many rounds are numbered for each level apart, so m is then a round and a level met in it, and b of that level.
 */
const matchups = (recent: boolean) => {
  const met = `k.bot in (${LEVELS.map((l) => `'${l}'`).join()})`;
  const mine = recent
    ? `select round, delta, level from (
         select h.round, h.delta, k.bot as level, row_number() over (partition by k.bot order by ${playedAt} desc, h.round desc) as nth
           from hand h join hand k on k.round = h.round and ${met}
          where h.account = $account and ${playedAt} >= $since
          group by h.round, k.bot)
        where $most < 0 or nth <= $most`
    : `select h.round, h.delta from hand h
        where h.account = $account and exists (select 1 from hand k where k.round = h.round and ${met})`;
  return `with mine as (${mine}),
  paired as (
    select b.bot as level, m.delta, b.delta as theirs, count(*) - 1 as others, ${below('m.delta')} as place, ${below('b.delta')} as botPlace
      from mine m join hand b on b.round = m.round and ${recent ? 'b.bot = m.level' : 'b.bot is not null'} join hand o on o.round = m.round
     group by m.round, b.seat)
  select level, ${results('delta', 'theirs')}, avg((place - botPlace) / others) as edge from paired group by level`;
};

/** The visitor against the owner, from the same row as the record. */
type Comparison = { vs_contested: number; vs_won: number; vs_tied: number; alone_contested: number; alone_won: number; alone_tied: number; edge: number; yours: number; theirs: number; onThem: number; onYou: number };
const comparison = (v: Comparison): Versus => ({
  contested: v.vs_contested, won: v.vs_won, tied: v.vs_tied,
  alone: { contested: v.alone_contested, won: v.alone_won, tied: v.alone_tied },
  edge: v.edge, points: v.yours, theirs: v.theirs, snipes: v.onThem, sniped: v.onYou,
});

/** The rounds kept in `db`; `logsBytes`, the most their logs may come to (LOGS_BYTES, but to a test). */
export function openRounds(db: Db, logsBytes = LOGS_BYTES): Rounds {
  // A crash after recording a round but before keeping its table can bring the same round back into play.
  const recorded = db.prepare('select 1 from round where game = ? and number = ? and offline is null');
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
  const asked = (recent: boolean) => ({ played: db.prepare(figures(here(recent), playedHere)), written: db.prepare(figures(real(recent), playedAway)), bots: db.prepare(matchups(recent)) });
  const [allTime, recent] = [asked(false), asked(true)];
  const record: Rounds['record'] = (account, viewer, among = 'all', span = 'all', now = Date.now()) => {
    const { days, rounds: most } = RECORD_SPANS[span];
    const { played, written, bots } = span === 'all' ? allTime : recent;
    const back = span !== 'all' && { $since: days === null ? 0 : now - days * DAY_MS, $most: most ?? -1 };
    const figuresOf = (both: 0 | 1): Omit<Stats, 'bots'> & Comparison => {
      const who = { $account: account, $viewer: viewer === account ? null : viewer, ...(back && { ...back, $both: both }) };
      return (among === 'real' ? written.get(who) : played.get({ ...who, $among: among })) as unknown as Omit<Stats, 'bots'> & Comparison;
    };
    const againstBots = (): BotMatchups[] => {
      const met = bots.all({ $account: account, ...back }) as unknown as BotMatchups[];
      return LEVELS.map((level) => ({ level, contested: 0, won: 0, tied: 0, edge: 0, ...met.find((m) => m.level === level) }));
    };
    const s = figuresOf(0);
    const { rounds, contested, won, nertz, points, bestPoints, cards, nertzLeft, ahead, snipes, sniped } = s;
    return { stats: { rounds, contested, won, nertz, points, bestPoints, cards, nertzLeft, ahead, snipes, sniped, bots: among === 'humans' || among === 'real' ? [] : againstBots() }, versus: viewer === account ? null : comparison(most === null ? s : figuresOf(1)) };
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
  // Another revision of a real game: any change to its sheet but a save (which draws its own).
  const REV = 'lower(hex(randomblob(16)))';
  const realOfDraft = db.prepare('select id, rev, finished_at is not null as finished from real_game where logged_by = ? and draft = ?');
  const realUnfinished = db.prepare('select id, rev, 0 as finished from real_game where logged_by = ? and finished_at is null');
  const realCount = db.prepare('select count(*) as n from real_game where logged_by = ?');
  const realMade = db.prepare(`insert into real_game (id, created_at, logged_by, draft, finished_at, rev) values (${REV}, ?, ?, ?, ?, ?) returning id`);
  const realRevised = db.prepare('update real_game set rev = ?, finished_at = coalesce(finished_at, ?), created_at = coalesce(?, created_at) where id = ?');
  const realColumns = db.prepare('select id, name, account from real_player where game = ?');
  const realLeft = db.prepare('select account from real_left where game = ?');
  const realGone = db.prepare('select 1 from real_gone where logged_by = ? and draft = ?');
  const realClear = ['delete from real_score where game = ?', 'delete from real_player where game = ?'].map((sql) => db.prepare(sql));
  // Those deleted, remembered: of each writer's, the latest, as many as they can have games.
  const realDeleted = db.prepare('insert into real_gone select logged_by, draft from real_game where id = ?');
  const realForgot = db.prepare('delete from real_gone where logged_by = $by and rowid <= (select rowid from real_gone where logged_by = $by order by rowid desc limit 1 offset $most)');
  const realNone = db.prepare('delete from real_game where id = ?');
  const realPlayer = db.prepare('insert into real_player (game, seat, id, name, account) values (?, ?, ?, ?, ?)');
  const realScore = db.prepare('insert into real_score (game, round, seat, delta) values (?, ?, ?, ?)');
  /** Those `$account` wrote down, or is in and are finished. */
  const ITS = `(g.logged_by = $account or g.finished_at is not null) and g.id in (select id from real_game where logged_by = $account union select game from real_player where account = $account)`;
  const realOf = db.prepare(
    `select g.id, g.created_at as at, g.finished_at is not null as finished, case when g.logged_by = $account then g.draft end as draft, g.rev from real_game g where g.id = $id and ${ITS}`,
  );
  const realLines = db.prepare(
    `select g.id, g.created_at as at, g.finished_at is not null as finished, g.logged_by is $account as mine,
            (select coalesce(sum(s.delta), 0) from real_player p left join real_score s on s.game = p.game and s.seat = p.seat where p.game = g.id and p.account = $account group by p.seat) as total
       from real_game g
      where ${ITS} and (g.finished_at is not null or exists (select 1 from real_player p where p.game = g.id)) and ($at is null or (g.finished_at is not null and (g.created_at < $at or (g.created_at = $at and g.id > $past))))
      order by g.finished_at is null desc, g.created_at desc, g.id limit ${REAL_LISTED}`,
  );
  const realPlayers = db.prepare('select p.id, p.name, p.account, f.handle, f.private from real_player p left join profile f on f.account = p.account where p.game = ? order by p.seat');
  const realScores = db.prepare('select round, seat, delta from real_score where game = ? order by round, seat');
  const realYours = db.prepare('select rev from real_game where id = ? and logged_by = ?');
  const realGuests = db.prepare(
    `select p.game, g.rev, p.id, p.seat, p.name from real_player p join real_game g on g.id = p.game
      where g.logged_by = $by and g.finished_at is not null and p.account is null
        and not exists (select 1 from real_player o where o.game = p.game and o.account = $account)
        and not exists (select 1 from real_left l where l.game = p.game and l.account = $account)
      order by p.game`,
  );
  const linkReal = db.prepare('update real_player set account = ? where game = ? and seat = ?');
  const reviseReal = db.prepare(`update real_game set rev = ${REV} where id = ?`);
  // (Names compared here: SQLite's lower() knows only ASCII's letters.)
  const guestsOf = (by: string, name: string, account: string): { game: string; rev: string; seat: number }[] =>
    (realGuests.all({ $by: by, $account: account }) as { game: string; rev: string; id: string; seat: number; name: string }[])
      .filter((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase())
      .filter((p, i, all) => all[i - 1]?.game !== p.game && all[i + 1]?.game !== p.game && !p.id.startsWith('-')); // (a dash: server/db.ts)
  const realIn = db.prepare('select 1 from real_player p join real_game g on g.id = p.game where p.game = $id and p.account = $account and g.finished_at is not null and g.logged_by is not $account');
  const leaveReal = [`update real_game set rev = ${REV} where id = $id`, 'update real_player set account = null where game = $id and account = $account', 'insert into real_left values ($id, $account)'].map((sql) => db.prepare(sql));
  /** A real game's players, as `account` is told of them: a private page's handle to nobody else but whoever wrote the game down (`mine`), as it is who they said it is. (An account gone leaves its scores with no name.) */
  const playersOf = (game: string, account: string, mine: boolean): RealPlayer[] =>
    (realPlayers.all(game) as { id: string; name: string; account: string | null; handle: string | null; private: number | null }[]).map((p) => ({
      id: p.id,
      name: p.name || NOBODY,
      you: p.account === account,
      handle: p.private && !mine && p.account !== account ? null : p.handle,
      who: mine ? p.account : null,
    }));
  const realGame = (account: string, id: string): RealGame | null => {
    const g = realOf.get({ $account: account, $id: id }) as { id: string; at: number; finished: number; draft: string | null; rev: string } | undefined;
    if (!g) return null;
    const players = playersOf(g.id, account, g.draft !== null);
    const rounds: RealRounds = [];
    for (const { round, seat, delta } of realScores.all(g.id) as { round: number; seat: number; delta: number }[]) (rounds[round - 1] ??= players.map(() => null))[seat] = delta;
    // (A round's number is its place: none is kept without a score.)
    return { id: g.id, at: g.at, yours: g.draft === null ? null : { draft: g.draft, rev: g.rev }, finished: g.finished === 1, players, rounds };
  };
  const offline = db.prepare('insert into offline_sitting (account, game, id) values (?, ?, lower(hex(randomblob(16)))) on conflict (account, game) do update set id = id returning id');
  const sitting = db.prepare('select id, number, ending, ms, voters, created_at as at from round where game = ? order by number, id');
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
      // (A round has one hand of an account at most, and the table sees to that. Should one ever come with two, the second
      // is kept as nobody's: the database would refuse the round, and everyone else's hand with it.)
      const second = new Set(r.hands.filter((h, i) => h.account !== null && r.hands.findIndex((o) => o.account === h.account) < i).map((h) => h.seat));
      const whose = <T extends { seat: number; account: string | null }>(h: T): string | null => (second.has(h.seat) ? null : h.account);
      let logs = logsKept;
      transaction(db, () => {
        if (offline === undefined && recorded.get(r.game, r.number)) return;
        const made = round.run(at, r.game, r.code, r.number, r.end.by, Math.round(r.ms), offline ?? null, r.end.by === 'vote' ? r.end.voters : null, r.reshuffles);
        if (!made.changes) return;
        const id = made.lastInsertRowid;
        for (const h of r.hands) hand.run(id, h.seat, h.player, h.name, whose(h), h.bot, h.out, h.played, h.nertzLeft, h.delta, r.end.by === 'nertz' && r.end.out.includes(h.seat) ? 1 : 0);
        if (r.log) {
          const { events, ...said } = r.log;
          const header = { ...said, seats: said.seats.map((s) => ({ ...s, account: whose(s) })) };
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
      }, true); // hold the write from the check for a round already recorded through to its last hand and snipe
      logsKept = logs; // (once it is kept: a round that was not has left the logs as they were)
    },
    offline: (account, game) => (offline.get(account, game) as { id: string }).id,
    record,
    stats: (account, among, span, now) => record(account, account, among, span, now).stats,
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
      return (sitting.all(game) as { id: number; number: number; ending: RoundEnd['by']; ms: number; voters: number | null; at: number }[]).map((r): RoundResult => {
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
        return { round: r.number, ms: r.ms, at: r.at, end, scores, ...(sniped.length ? { snipes: sniped } : {}) };
      });
    },
    saveReal: (by, sheet, named, at = Date.now()) =>
      transaction(
        db,
        (): RealSaved => {
          if (realGone.get(by, sheet.draft)) return { stale: null };
          type Kept = { id: string; rev: string; finished: number } | undefined;
          const own = realOfDraft.get(by, sheet.draft) as Kept;
          const there = own ?? (sheet.finished ? undefined : (realUnfinished.get(by) as Kept));
          if (there?.rev === sheet.rev) return { game: realGame(by, there.id)! };
          if (there && (there.rev !== sheet.was || (there.finished && !sheet.finished))) return { stale: realGame(by, there.id) };
          const had = there ? (realColumns.all(there.id) as { id: string; name: string; account: string | null }[]) : [];
          const left = there ? (realLeft.all(there.id) as { account: string }[]).map((l) => l.account) : [];
          const off: Record<string, string> = {};
          const players = sheet.players.map(({ id, name, who }) => {
            const is = who === null ? null : named(who, had.flatMap((p) => p.account ?? []));
            if (typeof is === 'string' || (is && left.includes(is.account))) off[id] = is === 'gone' ? NOBODY : name;
            return { id, name: had.find((p) => p.id === id)?.name ?? name, account: is && typeof is === 'object' ? is.account : null };
          });
          players.forEach((p, i) => p.account !== null && players.findIndex((q) => q.account === p.account) < i && (off[p.id] ??= p.name || NOBODY));
          if (Object.keys(off).length) return { off };
          if (!there && (realCount.get(by) as { n: number }).n >= MAX_REAL_GAMES) return { full: true };
          if (there && !own) realNone.run(there.id);
          const finished = sheet.finished ? at : null;
          const id = own ? own.id : (realMade.get(at, by, sheet.draft, finished, sheet.rev) as { id: string }).id;
          if (own) realRevised.run(sheet.rev, finished, had.length || !players.length ? null : at, id);
          for (const c of realClear) c.run(id);
          players.forEach((p, seat) => realPlayer.run(id, seat, p.id, p.name, p.account));
          sheet.rounds.filter((r) => r.some((n) => n !== null)).forEach((scores, i) => scores.forEach((delta, seat) => delta !== null && realScore.run(id, i + 1, seat, delta)));
          return { game: realGame(by, id)! };
        },
        true,
      ),
    realGuests: (by, name, account) => Object.fromEntries(guestsOf(by, name, account).map((g) => [g.game, g.rev])),
    linkReal: (by, name, account, games) =>
      transaction(
        db,
        () => {
          const guests = guestsOf(by, name, account).filter((g) => games[g.game] === g.rev);
          for (const { game, seat } of guests) (linkReal.run(account, game, seat), reviseReal.run(game));
          return guests.length;
        },
        true,
      ),
    real: (account, after) =>
      (realLines.all({ $account: account, $at: after?.at ?? null, $past: after?.id ?? null }) as { id: string; at: number; finished: number; mine: number; total: number | null }[]).map((g) => ({
        id: g.id,
        at: g.at,
        finished: g.finished === 1,
        players: playersOf(g.id, account, g.mine === 1).map(({ name, you, handle }) => ({ name, you, handle })),
        total: g.total,
      })),
    realGame,
    realWriting: (account) => {
      const g = realUnfinished.get(account) as { id: string } | undefined;
      return g ? realGame(account, g.id) : null;
    },
    dropReal: (account, id, rev) =>
      transaction(
        db,
        () => {
          const g = realYours.get(id, account) as { rev: string } | undefined;
          if (!g) return null;
          if (g.rev !== rev) return { stale: realGame(account, id)! };
          realDeleted.run(id);
          realForgot.run({ $by: account, $most: MAX_REAL_GAMES });
          realNone.run(id);
          return { gone: true };
        },
        true,
      ),
    leaveReal: (account, id) =>
      transaction(
        db,
        () => {
          if (!realIn.get({ $id: id, $account: account })) return false;
          leaveReal[0]!.run({ $id: id });
          for (const l of leaveReal.slice(1)) l.run({ $id: id, $account: account });
          return true;
        },
        true,
      ),
    forget(account) {
      forget(db, 'rounds', account);
      logsKept = null;
    },
  };
}
