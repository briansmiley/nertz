// What outlives the process: one SQLite file (on a volume, in production), opened with Node's own `node:sqlite`.
// Each part of the server that keeps something has its tables here, in `MIGRATIONS`; Better Auth's own (user,
// session, account, verification) it makes and looks after itself (server/accounts.ts), in the same file.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** `newer`: the file is from a newer version of the game (`openDb`), which may keep what we clear away somewhere we do not know of. */
export type Db = DatabaseSync & { newer?: boolean };

/**
 * Each entry is run once, in order, on a database that has not had it: the file's `user_version` is how many it has
 * had. Never change an entry that has shipped: add one.
 */
const MIGRATIONS: string[] = [
  // Rounds played to the end, each hand in them, and each snipe (server/rounds.ts). `game` is one sitting at a table:
  // the rounds from its opening (or its last start-over) on, whose totals add up on the score sheet; codes are reused,
  // so it is what tells two sittings at one code apart. `player` is who played a hand within its sitting (the room's
  // id for them: a seat, a name, can change hands between rounds), and `out` whether they had stood up, left the table, or been
  // sent away, before the round was over.
  // A hand is one person's play of one round, and within a round a seat is one hand: the engine's own identity for it,
  // held by one player from the deal to the score. So a snipe names its two hands by seat, and the database holds it to
  // two hands of that round. `name` is the name the hand was played under, guest or not.
  // `account` is who played it, if they were signed in: the id of a row of Better Auth's `user`. (Not declared as one:
  // that table is there only where there are accounts, and rounds are kept without.)
  `create table round (
     id integer primary key,
     created_at integer not null,
     game text not null,
     code text not null,
     number integer not null,
     ending text not null check (ending in ('nertz', 'jam', 'vote')),
     ms integer not null
   ) strict;
   create index round_game on round (game);
   create table hand (
     round integer not null references round (id) on delete cascade,
     seat integer not null,
     player integer not null,
     name text not null,
     account text,
     bot text check (bot in ('slow', 'medium', 'fast')),
     out text check (out in ('stood', 'left', 'kicked')),
     played integer not null,
     nertz_left integer not null,
     delta integer not null,
     nertz integer not null check (nertz in (0, 1)),
     primary key (round, seat),
     unique (round, player),
     check (bot is null or account is null)
   ) strict, without rowid;
   create table snipe (
     round integer not null,
     by_seat integer not null,
     of_seat integer not null,
     card text not null,
     check (by_seat <> of_seat),
     primary key (round, of_seat, card),
     foreign key (round, by_seat) references hand (round, seat) on delete cascade,
     foreign key (round, of_seat) references hand (round, seat) on delete cascade
   ) strict, without rowid;
   create unique index hand_account on hand (account, round) where account is not null;`,
  // What players send with the bug button (server/reports.ts): the report as it came, who sent it if they were
  // signed in, and once it has been passed on, what it was titled, how much it was judged to matter (if it was
  // judged: Linear's 2 high to 4 low) and the address of the issue filed for it. The screenshot is a file beside the
  // database (reports/<id>.jpg, server/reports.ts); the row says only how big it is, null for none.
  `create table report (
     id text primary key,
     created_at integer not null,
     kind text not null check (kind in ('bug', 'idea')),
     text text not null,
     name text,
     room text,
     context text,
     account text,
     image_bytes integer,
     title text,
     priority integer check (priority between 0 and 4),
     issue text
   ) strict;`,
  // Who someone is at the table, theirs to change (server/profile.ts): for now the name they go by, null for none
  // chosen yet. `account` is a row of Better Auth's `user`, as for `hand` (and not declared as one, for the same reason).
  // A profile is made with its account (server/accounts.ts), and goes with it.
  `create table profile (
     account text primary key,
     name text
   ) strict, without rowid;`,
  // The picture they put up of themselves, null for none: its id, the name of a file in the pictures directory beside the
  // database (server/pictures.ts). Without one they are shown by their initial.
  `alter table profile add column picture text;`,
  // The Discord message a report was posted as (server/feedback.ts): its id, null where it was not posted (or was
  // before this).
  `alter table report add column post text;`,
  // Where someone's page is (/u/<handle>, server/stats.ts): made with the profile from the name it goes by (server/accounts.ts),
  // `ada`, `ada-2` on a clash, or six letters and digits drawn at random for a profile with no name; theirs to change for one of their own, nobody else's. It
  // is what the others at a table are shown, as the account's id never is; and it goes with the profile.
  // Profiles already there are given theirs when the server starts, by server/accounts.ts, made the way a new one's
  // is: SQL could not try the next on a clash, and a clash here would stop the server starting. (Until then they have
  // none: a unique index lets any number of rows have none.)
  `alter table profile add column handle text;
   create unique index profile_handle on profile (handle);`,
  // Whether their page is theirs alone (server/stats.ts): to anyone else it is not there, and nobody at a table is told
  // where it is (server/room.ts). Off unless they say.
  `alter table profile add column private integer not null default 0 check (private in (0, 1));`,
  // Whether they chose their handle themselves (PUT /profile). Until they do it is the one made for them, from their
  // name, and a profile made with no name has its handle follow the first name it is given (server/accounts.ts).
  `alter table profile add column handle_chosen integer not null default 0 check (handle_chosen in (0, 1));`,
  // Who someone follows (server/profile.ts): one way, theirs alone to follow and unfollow, and nothing the one followed
  // is asked; they see who follows them, as names, in their Followers. Both are rows of Better Auth's `user`, as for `hand`, and go with either account
  // (server/forget.ts).
  `create table follow (
     account text not null,
     followed text not null,
     primary key (account, followed),
     check (account <> followed)
   ) strict, without rowid;`,
  // The open tables, to come back after the server is started anew (server/index.ts): each as its room says it is
  // (server/room.ts, `Kept`), as JSON, under its code. There until the table is forgotten, between rounds too.
  `create table room (
     code text primary key,
     kept text not null
   ) strict, without rowid;`,
  // A round played offline, in a browser, and sent once it was back (POST /stats, server/stats.ts): the id that browser
  // gave it, so that one sent twice is kept once. Null for a round played here.
  `alter table round add column offline text;
   create unique index round_offline on round (offline);`,
  // Rounds by when they were played, for how much the game is played a window of days at a time (server/rounds.ts `usage`).
  `create index round_created on round (created_at);`,
  // A report on its way (server/reports.ts): `status` is 'kept' until every place it goes has it, then 'passed on' (or,
  // tried for a day and still not, 'given up');
  // each step is noted as it is taken, so that a server started anew carries it on from there and does none twice.
  // `kind` is null until it is judged (with its title and priority); `issue_id` is Linear's id for the issue filed for
  // it, noted the moment it is filed. `sent` is the browser's own id for it, so that one sent twice is kept once.
  // A report from before this that was never titled was never passed on: it is kept, to be.
  `create table report_new (
     id text primary key,
     created_at integer not null,
     status text not null check (status in ('kept', 'passed on', 'given up')),
     sent text unique,
     kind text check (kind in ('bug', 'idea')),
     text text not null,
     name text,
     room text,
     context text,
     account text,
     image_bytes integer,
     title text,
     priority integer check (priority between 0 and 4),
     issue text,
     issue_id text,
     post text
   ) strict;
   insert into report_new (id, created_at, status, kind, text, name, room, context, account, image_bytes, title, priority, issue, post)
     select id, created_at, iif(title is null, 'kept', 'passed on'), iif(title is null, null, kind), text, name, room, context, account, image_bytes, title, priority, issue, post from report;
   drop table report;
   alter table report_new rename to report;
   create index report_kept on report (created_at) where status = 'kept';`,
  // Whether a report's sender was signed in as an admin (server/accounts.ts, ADMIN_EMAILS) when they sent it: then its
  // issue is labelled `auto` too (server/feedback.ts).
  `alter table report add column admin integer not null default 0 check (admin in (0, 1));`,
  // How many had a say in a round ended by vote (`RoundEnd`): more than one is an end by agreement, a stalemate. Null for
  // any round that was not ended by vote, and for one before this, whose voters were not kept.
  `alter table round add column voters integer;`,
  // What a report's sender had set, and how their line and their screen were going (shared/feedback.ts `FeedbackSetup`),
  // as JSON; null where they said nothing of it (a browser from before this).
  `alter table report add column setup text;`,
  // A round as it was played, to play back (server/roundlog.ts `RoundLog`, as JSON): `header`, who played it and every
  // card as play opened; `events`, everything done since, in order. Every measure of how anyone plays is taken from
  // these afterwards (lab/noticesim.ts), so none is kept (`notice`, which kept one, was only ever in
  // a preview of this, and goes where it is). A round played offline has one only if it plays back here
  // (server/stats.ts); none has one the server was started anew in the middle of. An account deleted is taken out of
  // its headers (server/forget.ts).
  `drop table if exists notice;
   create table round_log (
     round integer primary key references round (id) on delete cascade,
     header text not null,
     events text not null
   ) strict;`,
  // A bot's speed is whatever the game says one can be (shared/protocol.ts `BOT_LEVELS`), and no longer listed here:
  // the list was three speeds long when a fourth came, and every round with a bot of it failed to be kept. So `hand`
  // is made again without it, every row as it was.
  `create table hand_new (
     round integer not null references round (id) on delete cascade,
     seat integer not null,
     player integer not null,
     name text not null,
     account text,
     bot text,
     out text check (out in ('stood', 'left', 'kicked')),
     played integer not null,
     nertz_left integer not null,
     delta integer not null,
     nertz integer not null check (nertz in (0, 1)),
     primary key (round, seat),
     unique (round, player),
     check (bot is null or account is null)
   ) strict, without rowid;
   insert into hand_new select round, seat, player, name, account, bot, out, played, nertz_left, delta, nertz from hand;
   drop table hand;
   alter table hand_new rename to hand;
   create unique index hand_account on hand (account, round) where account is not null;`,
  // How many times a round's table was stuck and had its stocks turned over (`GameState.reshuffles` as it ended). Null
  // where it is not known: a round from before this with no log, or one whose log no longer plays back, or one played
  // offline in a browser from before this.
  `alter table round add column reshuffles integer;`,
  // Whether the picture Google has for them has been taken up as theirs (server/accounts.ts, `takeGooglePicture`): once,
  // so that one they take down stays down. Not yet, for an account with no picture from Google (one made by email).
  `alter table profile add column google_picture integer not null default 0 check (google_picture in (0, 1));`,
  // A sitting played offline (server/stats.ts `offlineRound`) is kept under an id drawn for it, not one made from its
  // account's: here, which account's and which of its browser's sittings each is, until the account goes (server/forget.ts).
  // Those kept before (`<account>/<the browser's id>`) are given theirs now. And what an account deleted
  // before this left behind (its id in a round log's header, or a hand's or a report's, or the name of a sitting of its)
  // is let go of: an account kept anywhere that has no profile is one deleted. (Not where there are no profiles at all:
  // a database kept without accounts.)
  `create table offline_sitting (
     account text not null,
     game text not null,
     id text not null,
     primary key (account, game)
   ) strict, without rowid;
   insert into offline_sitting (account, game, id)
     select distinct substr(game, 1, instr(game, '/') - 1), substr(game, instr(game, '/') + 1), '' from round where instr(game, '/') > 0;
   update offline_sitting set id = lower(hex(randomblob(16)));
   update round set game = (select s.id from offline_sitting s where s.account = substr(round.game, 1, instr(round.game, '/') - 1) and s.game = substr(round.game, instr(round.game, '/') + 1))
    where instr(game, '/') > 0;
   delete from offline_sitting where account not in (select account from profile) and exists (select 1 from profile);
   update hand set account = null, name = '' where account not in (select account from profile) and exists (select 1 from profile);
   update report set account = null, admin = 0, name = null where account not in (select account from profile) and exists (select 1 from profile);
   update round_log
      set header = json_set(header, '$.seats', json((select json_group_array(iif(s.value ->> 'account' in (select account from profile), json(s.value), json_set(s.value, '$.account', null)))
                                                       from json_each(header, '$.seats') s)))
    where exists (select 1 from json_each(header, '$.seats') s where s.value ->> 'account' not in (select account from profile))
      and exists (select 1 from profile);`,
  // The deck style they chose (shared/protocol.ts `DeckStyle`), as JSON: null for none chosen yet.
  `alter table profile add column back_look text;`,
  `alter table profile rename column back_look to deck_style;`,
  // Beacon (server/beacon.ts). `beacon`: who of their followers is pinged when they sit down at a public table, nobody
  // unless they say. `device`: a browser that takes the pings of those its account follows (web push), as it gave itself
  // to be reached, and whose it is. A browser is one account's
  // at a time, and its row goes with the account (server/forget.ts), or when its push service says it is gone.
  `alter table profile add column beacon text not null default 'off' check (beacon in ('off', 'mutuals', 'followers'));
   create table device (
     endpoint text primary key,
     account text not null,
     p256dh text not null,
     auth text not null
   ) strict, without rowid;
   create index device_account on device (account);`,
  // `added`: a browser's place in the order they were last heard from (the oldest go first: `MAX_DEVICES`, server/accounts.ts).
  `alter table device add column added integer not null default 0;`,
  // Games played with real cards, written down afterwards (server/rounds.ts `saveReal`): who wrote it down (`logged_by`,
  // an account, as for `hand`: nobody once that account is gone), its players in the order of the sheet's columns
  // (`seat`), each by the name they were written under and, for one with an account, whose, and what each scored in
  // each round (no row for a round someone sat out). Kept apart from `hand`: of a score written down there is nothing
  // but the points, and no round played here is among them. `real_hand` is each as a hand, for a record to be taken
  // over them as it is over hands (`played`, `nertz_left` and `nertz` not known).
  `create table real_game (
     id text primary key,
     created_at integer not null,
     logged_by text
   ) strict, without rowid;
   create table real_player (
     game text not null references real_game (id) on delete cascade,
     seat integer not null,
     name text not null,
     account text,
     primary key (game, seat)
   ) strict, without rowid;
   create unique index real_player_account on real_player (account, game) where account is not null;
   create table real_score (
     game text not null,
     round integer not null,
     seat integer not null,
     delta integer not null,
     primary key (game, round, seat),
     foreign key (game, seat) references real_player (game, seat) on delete cascade
   ) strict, without rowid;
   create view real_hand as
     select s.game, s.round, s.seat, p.account, s.delta, null as played, null as nertz_left, null as nertz
       from real_score s join real_player p on p.game = s.game and p.seat = s.seat;`,
  // A real game is kept once however often it is sent: `draft` is what its writer's browser drew for the sheet it was
  // written on, and no writer has two games of one draft (none, for a game kept before there was one).
  `alter table real_game add column draft text;
   create unique index real_game_draft on real_game (logged_by, draft);`,
  // A real game is kept as it is written, round by round, and counts for nobody until it is finished (`finished_at`):
  // a writer has one unfinished at most. Every game has a draft, its writer's to send it again by (an edit).
  `alter table real_game add column finished_at integer;
   update real_game set finished_at = created_at, draft = coalesce(draft, id);
   create unique index real_game_writing on real_game (logged_by) where finished_at is null;
   drop view real_hand;
   create view real_hand as
     select s.game, s.round, s.seat, p.account, s.delta, null as played, null as nertz_left, null as nertz
       from real_score s join real_player p on p.game = s.game and p.seat = s.seat join real_game g on g.id = s.game
      where g.finished_at is not null;`,
  // A browser takes pings for as long as the signing in it was told of by stands (`session`, Better Auth's): signed out,
  // none go to it, whatever became of its own word that it takes no more. One told of before has none said, and takes
  // none until it is told of again, as the game is next opened in it (client/push.ts). Who follows someone is looked up
  // each time they sit down, and the last heard from each time a browser is told of. What a Beacon may be is written
  // once, in shared/types.ts `BEACONS`, and no longer here too.
  `alter table device add column session text;
   create index device_added on device (added);
   create index follow_followed on follow (followed);
   alter table profile rename column beacon to was;
   alter table profile add column beacon text not null default 'off';
   update profile set beacon = was;
   alter table profile drop column was;`,
  // `rev`: which revision of a real game is kept, another at every change to its sheet, so that nothing made from an older
  // one is written over it (server/rounds.ts `saveReal`). Each column of its sheet has an id of its own, its writer's
  // browser's to draw, the same through every change; those from before have one that starts with a dash, as none drawn
  // does: nothing says which of their guests were someone who took themselves off. `real_left`: who has since, for its
  // writer not to put them back. `real_gone`: the drafts of those its writer deleted, in that order, for no window left
  // open to make them again.
  `alter table real_game add column rev text not null default '';
   update real_game set rev = lower(hex(randomblob(16)));
   alter table real_player add column id text not null default '';
   update real_player set id = '-' || lower(hex(randomblob(16)));
   create unique index real_player_id on real_player (game, id);
   create table real_left (
     game text not null references real_game (id) on delete cascade,
     account text not null,
     primary key (game, account)
   ) strict, without rowid;
   create table real_gone (
     logged_by text not null,
     draft text not null,
     primary key (logged_by, draft)
   ) strict;`,
  // Existing follows keep receiving pings. An explicit bell belongs to the follow and goes with it on unfollow.
  `alter table profile add column beacon_all integer not null default 1 check (beacon_all in (0, 1));
   alter table follow add column bell integer check (bell in (0, 1));`,
  // Resolve the old default once, preserving every effective bell. New follows always start on.
  `alter table follow add column notify integer not null default 1 check (notify in (0, 1));
   update follow set notify = 0 where coalesce(bell, (select beacon_all from profile where profile.account = follow.account)) = 0;
   alter table follow drop column bell;
   alter table follow rename column notify to bell;
   alter table profile drop column beacon_all;`,
  // The least time between the pings someone is sent, in minutes (shared/types.ts `PING_GAPS`): none, until they say.
  `alter table profile add column ping_gap integer not null default 0;`,
];

/** The file the environment asks for: `nertz.db` in DATA_DIR, which outside production is ./data unless said; null for none. */
export function dataFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env.DATA_DIR || (env.NODE_ENV !== 'production' ? 'data' : null);
  return dir ? join(dir, 'nertz.db') : null;
}

/**
 * Runs `does` in a transaction of its own: committed if it returns, undone if it throws. Only what it began is undone
 * (Better Auth runs transactions of its own on this connection), and a failure to begin is a throw like any other.
 * `writing`: it holds the file to write from its first word (BEGIN IMMEDIATE), so what it reads is what it writes over.
 */
export function transaction<T>(db: Db, does: () => T, writing = false): T {
  db.exec(writing ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const done = does();
    db.exec('COMMIT');
    return done;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK'); // (SQLite may have undone it already: then this would hide why)
    throw err;
  }
}

/** Which rows point at nothing, by table, foreign key and row. SQLite's check alone gives the very same
 * answer for every broken row of a WITHOUT ROWID table (rowid null). For a key that fails, look up the
 * rows by their own keys, so that mending one and breaking another cannot pass for no change.
 * A table with no key of its own goes by rowid, so rebuilding one that has broken rows is refused: give it a key. */
function brokenReferences(db: Db): Map<string, string> {
  const broken = new Map<string, string>();
  const keys = db.prepare('select distinct "table", parent, fkid from pragma_foreign_key_check').all() as { table: string; parent: string; fkid: number }[];
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const primary = (table: string) => db.prepare('select name from pragma_table_info(?) where pk > 0 order by pk').all(table).map((c) => quote(String(c.name)));
  for (const { table, parent, fkid } of keys) {
    const parts = db.prepare('select "from", "to" from pragma_foreign_key_list(?) where id = ? order by seq').all(table, fkid);
    const child = parts.map((p) => `c.${quote(String(p.from))}`);
    const target = parts[0]!.to === null ? primary(parent) : parts.map((p) => quote(String(p.to)));
    const present = child.map((col) => `${col} is not null`).join(' and ');
    // SQLite compares with the parent's affinity. Unary + leaves the child value as it is, without its column's affinity.
    const match = child.map((col, i) => `p.${target[i]} = +${col}`).join(' and ');
    const id = primary(table);
    const fields = [...(id.length ? id : ['rowid']), ...child].join(', ');
    const rows = db.prepare(`select ${fields} from ${quote(table)} c
                              where ${present} and not exists (select 1 from ${quote(parent)} p where ${match})`);
    // Compare the keys, but keep account and session ids out of the log.
    for (const row of rows.iterate()) broken.set(JSON.stringify({ table, parent, child, target, row }), `${table} to ${parent}`);
  }
  return broken;
}

/** Opens the file (or ':memory:'), making its directory if need be, and brings its tables up to date. */
export function openDb(file: string): Db & { newer: boolean } {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    // (A short wait for the file: the game's own loop writes to it, and a round not kept is better than every table held up.)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 250;');
    const had = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    const newer = had > MIGRATIONS.length;
    if (newer) console.warn(`the database is from a newer version of the game (${had} migrations, this one knows ${MIGRATIONS.length})`);
    // Migrations run with foreign keys off (they cannot be turned off inside a transaction): a table rebuilt by one,
    // dropped and made again, must not take every row that points at it with it. What they leave is checked instead.
    db.exec('PRAGMA foreign_keys = OFF');
    for (let i = had; i < MIGRATIONS.length; i++) {
      transaction(db, () => {
        // A sign-in left by an account deleted by hand, for one, can only be cleared after we open.
        const before = brokenReferences(db);
        db.exec(MIGRATIONS[i]!);
        for (const [row, key] of brokenReferences(db)) {
          if (!before.has(row)) throw new Error(`migration ${i + 1} leaves rows pointing at nothing: ${key}`);
        }
        db.exec(`PRAGMA user_version = ${i + 1}`);
      });
    }
    db.exec('PRAGMA foreign_keys = ON');
    return Object.assign(db, { newer });
  } catch (err) {
    db.close();
    throw err;
  }
}
