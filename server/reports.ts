// The reports players send with the bug button, kept: each a row of `report` (server/db.ts) as it came, and once it
// has been passed on (server/feedback.ts), what became of it. Each screenshot is a file in the reports directory beside
// the database, `<id>.jpg` and then `<id>-2.jpg` and on, named by the report's id and its place alone: nothing a sender
// says goes into a path, and nothing serves these files.
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Db } from './db';
import type { Heading, Report } from './feedback';

/**
 * How much the screenshots kept may come to in all, bytes. Past it a report is kept without its picture (which is
 * still passed on): what anyone at all can send must not be able to fill the volume the accounts live on.
 */
export const MAX_KEPT_IMAGE_BYTES = 200 << 20;

/** How many screenshots a report may carry. */
export const MAX_IMAGES = 4;

/** A report's id, as the server makes it (and nothing else does): twelve hex digits. */
export const REPORT_ID = /^[0-9a-f]{12}$/;

/** A new report's id. (Made whether or not there is anywhere to keep it: the logs, Discord and Linear name it too.) */
export const newReportId = (): string => randomUUID().replaceAll('-', '').slice(0, 12);

/** Writes a screenshot: false, said in the log and with nothing left behind, if it cannot be. */
function write(file: string, data: Buffer): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data, { flag: 'wx' });
    return true;
  } catch (err) {
    console.error('reports: a screenshot could not be kept', file, err);
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(file, { force: true });
    return false;
  }
}

/** Screenshot `n` (from 0) of report `id` in `dir` (always a JPEG: feedback.ts accepts no other): its name is made here from the id and `n`, never taken from anyone. */
export function imageFile(dir: string, id: string, n = 0): string {
  if (!REPORT_ID.test(id) || !Number.isInteger(n) || n < 0 || n >= MAX_IMAGES) throw new Error(`no such report image: ${JSON.stringify(id)} ${n}`);
  return join(dir, n ? `${id}-${n + 1}.jpg` : `${id}.jpg`);
}

/** What became of a report once it was passed on (server/feedback.ts). */
export interface Passed {
  /** What it was titled, whether a bug or an idea, and how much it was judged to matter (if it was judged). */
  heading: Heading;
  /** The address of the issue filed for it, if one was. */
  issue: string | null;
  /** The id of the Discord message it was posted as, if it was: where BinaryBot opens a thread once a PR for it is ready. */
  post: string | null;
}

export interface Reports {
  /** Keeps a report as it came, and who sent it if they were signed in; a bug until Claude says otherwise (`passedOn`). Throws if it cannot, and then keeps nothing. */
  add(id: string, at: number, report: Report, account: string | null): void;
  /** What became of it once it was passed on. */
  passedOn(id: string, passed: Passed): void;
  /** Keeps `account`'s reports, but as nobody's, with no name to them. */
  forget(account: string): void;
}

export interface ReportsOptions {
  /** Where screenshots are kept. Without it (a database in memory), a report is kept without its picture. */
  dir: string | null;
  maxImageBytes?: number;
}

export function openReports(db: Db, { dir, maxImageBytes = MAX_KEPT_IMAGE_BYTES }: ReportsOptions): Reports {
  const add = db.prepare('insert into report (id, created_at, kind, text, name, room, context, account, image_bytes) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const pictures = db.prepare('select coalesce(sum(image_bytes), 0) as bytes from report');
  const passedOn = db.prepare('update report set title = ?, kind = ?, priority = ?, issue = ?, post = ? where id = ?');
  const forget = db.prepare('update report set account = null, name = null where account = ?');
  return {
    add(id, at, r, account) {
      const images = r.images ?? [];
      const bytes = images.reduce((n, image) => n + image.length, 0);
      const fits = dir && images.length && (pictures.get() as { bytes: number }).bytes + bytes <= maxImageBytes;
      // The pictures first, then the row: a row never names a file that is not there. ('wx': never over a file already
      // there.) If one cannot be written, none is kept: the report is kept without them, as past the cap.
      const files = fits ? images.map((_, n) => imageFile(dir!, id, n)) : [];
      const written: string[] = [];
      for (const [n, file] of files.entries()) {
        if (!write(file, images[n]!)) break;
        written.push(file);
      }
      const whole = files.length > 0 && written.length === files.length;
      if (!whole) for (const file of written) rmSync(file, { force: true });
      try {
        add.run(id, at, 'bug', r.text, r.name ?? null, r.room ?? null, r.context ?? null, account, whole ? bytes : null);
      } catch (err) {
        for (const file of written) rmSync(file, { force: true });
        throw err;
      }
    },
    passedOn: (id, { heading, issue, post }) => void passedOn.run(heading.title, heading.kind, heading.priority ?? null, issue, post, id),
    forget: (account) => void forget.run(account),
  };
}
