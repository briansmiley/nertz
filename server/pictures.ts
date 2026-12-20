// The pictures people put up of themselves (SMI-70). Each is two files under one id, kept and gone together: the square
// everyone sees, `<id>.webp` in the pictures directory beside the database, served at `/pictures/<id>.webp` to anyone
// who asks; and the original it was cut from, for its owner alone to cut another from (server/profile.ts), in a
// directory of its own, so that whatever serves or copies the pictures never has the originals.
//
// Nothing that was sent is kept or served as it came. The client shrinks a picture before sending it, but the server
// does not count on that: it decodes what came (a JPEG, PNG or WebP, and nothing else, of no more than so many pixels)
// and draws it afresh, no larger than ORIGINAL_SIDE, which leaves behind its metadata (where and on what it was taken)
// and anything else in the file that is not the picture; the square is cut from that. A picture's id is the server's,
// made new for each square cut (so the address of an old one is never another's, and a new one is never cached as the
// old), and is the only thing that goes into a path.
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { clamp } from '../shared/numbers';
import { PICTURES_PATH } from '../shared/paths';
import type { Crop } from '../shared/types';

/** The side of every square, px: twice the largest it is shown, for screens that draw two pixels to one. */
const PICTURE_SIDE = 128;
/** The longest side of an original, px: enough to cut a sharp square from well inside it. One smaller is not grown. */
const ORIGINAL_SIDE = 1024;
/** The most a picture sent may be: the client sends one shrunk to about ORIGINAL_SIDE, a few hundred KB. */
export const MAX_SENT_BYTES = 1 << 20;
/** The most pixels a picture sent may have before it is not even decoded. */
const MAX_SENT_PIXELS = 4096 * 4096;
/** The most an original kept may be, and a square. They come to a few hundred KB and a few; past this something is wrong with them. */
const MAX_ORIGINAL_BYTES = 1 << 20;
const MAX_SQUARE_BYTES = 64 << 10;
const ACCEPTED = new Set(['jpeg', 'png', 'webp']);

/** A picture's id, as the server makes it (and nothing else does): sixteen hex digits. */
const PICTURE_ID = /^[0-9a-f]{16}$/;

/** Where picture `id`'s square is served from. */
export const pictureUrl = (id: string): string => `${PICTURES_PATH}/${id}.webp`;
/** The id of the picture whose square is served from `path`: null for a path that is none's. */
export const pictureAt = (path: string): string | null => /^\/pictures\/([0-9a-f]{16})\.webp$/.exec(path)?.[1] ?? null;

/** The most pictures being sent or drawn at once, whoever's: what they come to is held in memory until its turn. */
const MOST_PICTURES = 16;

export interface Pictures {
  /** At boot, before any new picture is drawn: remove any square or original no profile names any more. */
  tidy(kept: ReadonlySet<string>): void;
  /** A place for one more picture to be sent and drawn, asked for before any of it is read: the way to give it up. Null for none (`MOST_PICTURES`): it is to come again. */
  place(): (() => void) | null;
  /** Draws what was sent afresh and keeps it, with the square `crop` of it (else its middle one): its id, or null for what is not a picture we take. Throws if it cannot be written. */
  put(sent: Buffer, crop?: Crop): Promise<string | null>;
  /** Cuts another square from picture `id`'s original, which is kept on as it is: the id of the two as a new picture, for `id` to be removed. Null if it is not there. */
  recut(id: string, crop: Crop): Promise<string | null>;
  /** Picture `id` gone, square and original (and none, for null). Never throws: a file that will not go is said in the log. */
  remove(id: string | null): void;
  /** Answers a GET for a path under PICTURES_PATH: a square. */
  serve(path: string, req: IncomingMessage, res: ServerResponse): void;
  /** Answers a GET from picture `id`'s owner with its original. */
  serveOriginal(id: string, req: IncomingMessage, res: ServerResponse): void;
}

/** The picture being drawn, if one is, is done (and held no longer): the next waits for it. */
let drawing: Promise<void> = Promise.resolve();
/** How many have a place (`Pictures.place`). */
let placed = 0;

/**
 * What `draw` draws: null for nothing it can. One at a time: the server has one CPU, and a share of
 * it (fly.toml), and several pictures drawn at once would take it from the game.
 */
function inTurn<T>(draw: () => Promise<T | null>): Promise<T | null> {
  const drawn = drawing.then(draw).catch(() => null); // (not a picture, or a broken one)
  drawing = drawn.then(() => {});
  return drawn;
}

/** What was sent, drawn afresh as a WebP no larger than ORIGINAL_SIDE: null for anything that is not a JPEG, PNG or WebP picture of a sensible size. */
async function redraw(sent: Buffer): Promise<Buffer | null> {
  const image = sharp(sent, { limitInputPixels: MAX_SENT_PIXELS, failOn: 'error', animated: false });
  const { format } = await image.metadata();
  if (!format || !ACCEPTED.has(format)) return null;
  // (Turned as its camera said it was held. No metadata goes with it: sharp keeps none unless asked.)
  const drawn = await image.rotate().resize(ORIGINAL_SIDE, ORIGINAL_SIDE, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).webp({ quality: 80 }).toBuffer();
  return drawn.length <= MAX_ORIGINAL_BYTES ? drawn : null;
}

/** The square `crop` of an original, at PICTURE_SIDE: held inside it, whatever was asked. */
async function cut(original: Buffer, crop?: Crop): Promise<Buffer | null> {
  const { width, height } = await sharp(original).metadata();
  const least = Math.min(width, height);
  const { x, y, side } = crop ?? { x: (width / least - 1) / 2, y: (height / least - 1) / 2, side: 1 };
  const px = clamp(Math.round(side * least), 1, least);
  const from = (at: number, size: number): number => clamp(Math.round(at * least), 0, size - px);
  const drawn = await sharp(original).extract({ left: from(x, width), top: from(y, height), width: px, height: px }).resize(PICTURE_SIDE, PICTURE_SIDE).webp({ quality: 80 }).toBuffer();
  return drawn.length <= MAX_SQUARE_BYTES ? drawn : null;
}

/** Opens the pictures kept in `dir`, and their originals in `originals` beside it. */
export function openPictures(dir: string): Pictures {
  const originals = join(dirname(dir), 'originals');
  const file = (id: string, of = dir): string => {
    if (!PICTURE_ID.test(id)) throw new Error(`no such picture: ${JSON.stringify(id)}`);
    return join(of, `${id}.webp`);
  };
  /** The most there is of picture `id`: its original, else (one put up before originals were kept) its square. */
  const fullest = (id: string): string => (existsSync(file(id, originals)) ? file(id, originals) : file(id));
  const remove = (id: string | null): void => {
    if (!id) return;
    for (const path of [file(id, originals), file(id)]) {
      try {
        rmSync(path, { force: true });
      } catch (err) {
        console.error('pictures: a picture could not be removed', path, err);
      }
    }
  };
  const keep = async (original: Buffer, square: Buffer): Promise<string> => {
    const id = randomBytes(8).toString('hex');
    for (const at of [originals, dir]) mkdirSync(at, { recursive: true });
    try {
      await writeFile(file(id, originals), original, { flag: 'wx' });
      await writeFile(file(id), square, { flag: 'wx' });
    } catch (err) {
      remove(id); // (never half of it, under an id nobody has)
      throw err;
    }
    return id;
  };
  const send = (path: string | null, cache: string, req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, { allow: 'GET, HEAD' }).end();
    let size = 0;
    try {
      size = path ? statSync(path).size : 0;
    } catch {
      // none such
    }
    if (!path || !size) return void res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end('Not found');
    res.writeHead(200, {
      'content-type': 'image/webp',
      'content-length': size,
      // A picture, and only ever a picture: never sniffed as anything else, never a page, never shown by another site.
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': cache,
    });
    if (req.method === 'HEAD') return void res.end();
    createReadStream(path)
      .on('error', () => res.destroy())
      .pipe(res);
  };
  return {
    tidy(kept) {
      for (const at of [dir, originals]) {
        if (!existsSync(at)) continue;
        for (const name of readdirSync(at)) {
          const id = pictureAt(`${PICTURES_PATH}/${name}`);
          if (id && !kept.has(id)) remove(id);
        }
      }
    },
    place() {
      if (placed >= MOST_PICTURES) return null;
      placed++;
      return () => void placed--;
    },
    async put(sent, crop) {
      const drawn = await inTurn(async () => {
        const original = await redraw(sent);
        const square = original && (await cut(original, crop));
        return square && { original, square };
      });
      return drawn && keep(drawn.original, drawn.square);
    },
    async recut(id, crop) {
      // (Read in its turn, not before: what waits holds nothing. Gone by then, its account has another picture or none.)
      const drawn = await inTurn(async () => {
        const original = await readFile(fullest(id));
        const square = await cut(original, crop);
        return square && { original, square };
      });
      return drawn && keep(drawn.original, drawn.square);
    },
    remove,
    serve(path, req, res) {
      const id = pictureAt(path);
      // (Its id is new for every square: what is at an address never changes.)
      send(id && file(id), 'public, max-age=31536000, immutable', req, res);
    },
    // (Its owner's alone: kept by no cache on the way, nor in a browser someone else may use next.)
    serveOriginal: (id, req, res) => send(fullest(id), 'private, no-store', req, res),
  };
}
