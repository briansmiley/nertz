// The reports players send with the bug button, kept until they have been passed on (server/feedback.ts): each a row of
// `report` (server/db.ts) as it came, and how far it has got on its way. Each screenshot is a file in the reports
// directory beside the database, `<id>.jpg` and then `<id>-2.jpg` and on, named by the report's id and its place alone:
// nothing a sender says goes into a path, and nothing serves these files. They are there until the report is passed on.
// The row is kept a few weeks after it came (`KEEP_MS`), then deleted.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FEEDBACK_MAX_IMAGES, type FeedbackSetup } from '../shared/feedback';
import type { Account } from '../shared/types';
import type { Db } from './db';
import type { Heading, Report } from './feedback';

/**
 * How much the screenshots of reports not yet passed on may come to, bytes. Past it a report is kept without its
 * pictures: what anyone at all can send must not be able to fill the volume the accounts live on.
 */
export const MAX_WAITING_IMAGE_BYTES = 200 << 20;

/** How long a report is tried before it is given up on (its Linear issue deleted by hand, say): said in the log, and its pictures let go. */
export const GIVE_UP_MS = 24 * 60 * 60 * 1000;

/** How long a report passed on, or given up on, is kept after it came: then its row is deleted. */
export const KEEP_MS = 28 * 24 * 60 * 60 * 1000;

/** A report's id, as the server makes it (and nothing else does): twelve hex digits. */
export const REPORT_ID = /^[0-9a-f]{12}$/;

/** A new report's id. (Made whether or not there is anywhere to keep it: the logs, Discord and Linear name it too.) */
export const newReportId = (): string => randomUUID().replaceAll('-', '').slice(0, 12);

/** Screenshot `n` (from 0) of report `id` in `dir` (always a JPEG: feedback.ts accepts no other): its name is made here from the id and `n`, never taken from anyone. */
export function imageFile(dir: string, id: string, n = 0): string {
  if (!REPORT_ID.test(id) || !Number.isInteger(n) || n < 0 || n >= FEEDBACK_MAX_IMAGES) throw new Error(`no such report image: ${JSON.stringify(id)} ${n}`);
  return join(dir, n ? `${id}-${n + 1}.jpg` : `${id}.jpg`);
}

/** How far a report has got on its way: each step noted (`Reports.note`) as soon as it is taken. */
export interface Progress {
  /** What it was titled, whether a bug or an idea, and how much it was judged to matter (if it was judged). */
  heading: Heading | null;
  /** The issue filed for it: Linear's id for it, and its address. */
  issue: { id: string; url: string } | null;
  /** The id of the Discord message it was posted as: where BinaryBot opens a thread once a PR for it is ready. */
  post: string | null;
}

/**
 * Who sent a report, if they were signed in: their account, and whether it is an admin's (as the server's session says,
 * server/accounts.ts; never anything the report says). An admin's report is filed to be taken on at once (server/feedback.ts).
 */
export type Sender = Pick<Account, 'id' | 'admin'>;

/** A report kept and not yet passed on, with its pictures (those that were kept), who sent it, and how far it has got. */
export interface Waiting {
  id: string;
  report: Report;
  sender: Sender | null;
  progress: Progress;
}

export interface Reports {
  /**
   * Keeps a report as it came, and who sent it if they were signed in (and whether as an admin). False if it is one already kept (the same
   * `report.sent`), which is left as it was. Throws if it cannot, and then keeps nothing.
   */
  add(id: string, at: number, report: Report, sender: Sender | null): Promise<boolean>;
  /** Notes a step of its way, the moment it is taken. */
  note(id: string, step: Partial<Progress>): void;
  /** It has got everywhere it goes: it is passed on, and its pictures are let go. */
  passedOn(id: string): void;
  /** The reports not yet passed on, the oldest first. */
  waiting(): string[];
  /** Gives up on those still waiting that were kept before `before`, and lets their pictures go: their ids. */
  giveUp(before: number): string[];
  /** Deletes those passed on or given up on that were kept before `before`. */
  clear(before: number): void;
  /** Lets go of every picture in the directory that is not a waiting report's (those of reports passed on before pictures were let go). */
  tidy(): Promise<void>;
  /** One of them, its pictures read back; null if it is not waiting. */
  load(id: string): Promise<Waiting | null>;
  /** Keeps `account`'s reports, but as nobody's, with no name to them. */
  forget(account: string): void;
}

export interface ReportsOptions {
  /** Where screenshots are kept. Without it (a database in memory), a report is kept without its pictures. */
  dir: string | null;
  maxImageBytes?: number;
}

interface Row {
  id: string;
  text: string;
  name: string | null;
  room: string | null;
  context: string | null;
  setup: string | null;
  account: string | null;
  admin: number;
  image_bytes: number | null;
  title: string | null;
  kind: Heading['kind'] | null;
  priority: number | null;
  issue: string | null;
  issue_id: string | null;
  post: string | null;
}

export function openReports(db: Db, { dir, maxImageBytes = MAX_WAITING_IMAGE_BYTES }: ReportsOptions): Reports {
  const add = db.prepare(`insert into report (id, created_at, status, sent, text, name, room, context, setup, account, admin, image_bytes) values (?, ?, 'kept', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const had = db.prepare('select 1 from report where sent = ?');
  const pictures = db.prepare(`select coalesce(sum(image_bytes), 0) as bytes from report where status = 'kept'`);
  const judged = db.prepare('update report set title = ?, kind = ?, priority = ? where id = ?');
  const filed = db.prepare('update report set issue_id = ?, issue = ? where id = ?');
  const posted = db.prepare('update report set post = ? where id = ?');
  const passedOn = db.prepare(`update report set status = 'passed on' where id = ? and status = 'kept' returning image_bytes`);
  const waiting = db.prepare(`select id from report where status = 'kept' order by created_at, id`);
  const giveUp = db.prepare(`update report set status = 'given up' where status = 'kept' and created_at < ? returning id, image_bytes`);
  const clear = db.prepare(`delete from report where status <> 'kept' and created_at < ?`);
  const row = db.prepare(`select * from report where id = ? and status = 'kept'`);
  const forget = db.prepare('update report set account = null, admin = 0, name = null where account = ?');
  const files = (id: string, n: number): string[] => (dir ? Array.from({ length: n }, (_, i) => imageFile(dir, id, i)) : []);
  /** Lets the pictures go: any that cannot be is said in the log, and left. */
  const drop = (paths: string[]): Promise<unknown> => Promise.all(paths.map((file) => rm(file, { force: true }).catch((err: unknown) => console.error('reports: a screenshot could not be let go', file, err))));

  return {
    async add(id, at, r, sender) {
      if (r.sent && had.get(r.sent)) return false;
      const images = r.images ?? [];
      const bytes = images.reduce((n, image) => n + image.length, 0);
      const fits = images.length > 0 && (pictures.get() as { bytes: number }).bytes + bytes <= maxImageBytes;
      // The pictures first (written out of the game's way), then the row: a row never names a file that is not there.
      // ('wx': never over a file already there.) If one cannot be written, none is kept: the report is kept without them.
      const paths = fits ? files(id, images.length) : [];
      if (paths.length) await mkdir(dir!, { recursive: true }).catch(() => {});
      const wrote = await Promise.allSettled(paths.map((file, n) => writeFile(file, images[n]!, { flag: 'wx' })));
      for (const w of wrote) if (w.status === 'rejected') console.error('reports: a screenshot could not be kept', id, w.reason);
      const mine = paths.filter((_, n) => wrote[n]!.status === 'fulfilled');
      const whole = paths.length > 0 && mine.length === paths.length;
      if (!whole) await drop(mine);
      try {
        add.run(id, at, r.sent ?? null, r.text, r.name ?? null, r.room ?? null, r.context ?? null, r.setup ? JSON.stringify(r.setup) : null, sender?.id ?? null, sender?.admin ? 1 : 0, whole ? bytes : null);
        return true;
      } catch (err) {
        if (whole) await drop(mine);
        if (r.sent && had.get(r.sent)) return false; // (the same report, sent twice at once: the other was kept)
        throw err;
      }
    },
    note(id, { heading, issue, post }) {
      if (heading) judged.run(heading.title, heading.kind, heading.priority ?? null, id);
      if (issue) filed.run(issue.id, issue.url, id);
      if (post) posted.run(post, id);
    },
    passedOn(id) {
      const was = passedOn.get(id) as { image_bytes: number | null } | undefined;
      if (was?.image_bytes) void drop(files(id, FEEDBACK_MAX_IMAGES));
    },
    waiting: () => (waiting.all() as { id: string }[]).map((r) => r.id),
    giveUp(before) {
      const gone = giveUp.all(before) as { id: string; image_bytes: number | null }[];
      for (const r of gone) if (r.image_bytes) void drop(files(r.id, FEEDBACK_MAX_IMAGES));
      return gone.map((r) => r.id);
    },
    clear: (before) => void clear.run(before),
    async tidy() {
      if (!dir) return;
      const kept = new Set((waiting.all() as { id: string }[]).map((r) => r.id));
      const names = await readdir(dir).catch(() => [] as string[]);
      await drop(names.filter((name) => /^[0-9a-f]{12}(-\d)?\.jpg$/.test(name) && !kept.has(name.slice(0, 12))).map((name) => join(dir, name)));
    },
    async load(id) {
      const r = row.get(id) as Row | undefined;
      if (!r) return null;
      // (Pictures are written all or none, and the row says whether they were: so they are the files there, in order.)
      const images: Buffer[] = [];
      for (const file of r.image_bytes ? files(id, FEEDBACK_MAX_IMAGES) : []) {
        const image = await readFile(file).catch(() => null);
        if (!image) break;
        images.push(image);
      }
      const report: Report = { text: r.text, ...(r.name ? { name: r.name } : {}), ...(r.room ? { room: r.room } : {}), ...(r.context ? { context: r.context } : {}), ...(r.setup ? { setup: JSON.parse(r.setup) as FeedbackSetup } : {}), ...(images.length ? { images } : {}) };
      return {
        id,
        report,
        sender: r.account ? { id: r.account, ...(r.admin ? { admin: true as const } : {}) } : null,
        progress: {
          heading: r.title && r.kind ? { title: r.title, kind: r.kind, ...(r.priority === 2 || r.priority === 3 || r.priority === 4 ? { priority: r.priority } : {}) } : null,
          issue: r.issue_id && r.issue ? { id: r.issue_id, url: r.issue } : null,
          post: r.post,
        },
      };
    },
    forget: (account) => void forget.run(account),
  };
}
