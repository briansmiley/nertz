// What this browser keeps to send the server later (feedback, client/outbox.ts; rounds played offline, client/record.ts):
// a list in localStorage, every window's of this browser. Each thing kept has an id, a window sends them one at a time
// under a lock the windows share (`navigator.locks`), and takes out exactly the one it sent. So each goes once, however
// many windows are open when it can.
import { randomHex } from '../shared/ids';
import { AS_HEADER } from '../shared/paths';

export const newId = (): string => randomHex(12);

/**
 * POSTs `body` to `path` as JSON, and what came back is what `read` makes of it; or, where nothing did, what `lost`
 * makes of whether it is worth trying again in a while: so if it was not answered within `patience`, or was cut off
 * while the browser says it is online; not so with no network to send on (which says when it is back). `as`: whose it is, if the server is to take it only from them.
 */
export async function send<A>(path: string, body: unknown, patience: number, read: (res: Response) => Promise<A>, lost: (again: boolean) => A, as?: string): Promise<A> {
  const waiting = new AbortController();
  const late = setTimeout(() => waiting.abort(), patience);
  try {
    return await read(await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...(as && { [AS_HEADER]: as }) }, body: JSON.stringify(body), signal: waiting.signal }));
  } catch {
    return lost(waiting.signal.aborted || (typeof navigator !== 'undefined' && navigator.onLine === true));
  } finally {
    clearTimeout(late);
  }
}

/** Runs `fn` while no other window of this browser is running one under `key`: under a lock they share, where the browser has such a thing. */
export const alone = <T>(key: string, fn: () => Promise<T>): Promise<T> => (typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks.request(key, fn) as Promise<T>) : fn());

/**
 * What is kept under `key`. `flush` sends it, under the lock, the one `next` picks of it each time (read anew: another
 * window may have sent some while this one waited its turn), as `go` does, until there is none or `go` says to stop
 * (false). One `go` passes over ('pass': not now, but go on) is left where it is, and not picked again in this flush.
 * `again` flushes it in `againMs`: once, however often that is asked; and if this window is still flushing then, in
 * `againMs` more (what it went on to send may have taken that long, and one put off before it is not to wait for ever).
 * Asked to flush while it is at it, it does so again once done: what `next` picks may be another by then (someone else signed in).
 */
export function queue<T extends { id: string }>(key: string, againMs: number, next: (kept: T[]) => T | undefined, go: (item: T) => Promise<boolean | 'pass'>) {
  function kept(): T[] {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(v) ? (v as T[]) : [];
    } catch {
      return [];
    }
  }

  function write(items: T[]): boolean {
    try {
      if (items.length) localStorage.setItem(key, JSON.stringify(items));
      else localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * What is kept is what `to` makes of it, or if the browser will not take that (no room), of what it next makes: whether
   * any was taken, before it made null. Under a lock of its own, held only for that: no two windows change it at once,
   * each undoing the other's, and none waits for what another is sending.
   */
  const change = (to: (kept: T[], tries: number) => T[] | null): Promise<boolean> =>
    alone(`${key}.kept`, async () => {
      const had = kept();
      for (let i = 0; ; i++) {
        const items = to(had, i);
        if (!items || write(items)) return !!items;
      }
    });

  /** Takes `id` out of what is kept, or puts `as` in its place: that one, wherever it is by now, and no other. */
  const settle = (id: string, as?: T): Promise<boolean> => change((all, tries) => (tries ? null : all.flatMap((r) => (r.id !== id ? [r] : as ? [as] : []))));

  let retry: ReturnType<typeof setTimeout> | undefined;
  function again(): void {
    clearTimeout(retry);
    retry = setTimeout(() => ((retry = undefined), flushing ? again() : void flush()), againMs);
  }

  let flushing = false;
  /** Asked to flush again while it was. */
  let more = false;
  async function flush(): Promise<void> {
    if (flushing) return void (more = true);
    [flushing, more] = [true, false];
    try {
      await alone(key, async () => {
        const passed = new Set<string>();
        const left = (): T | undefined => next(kept().filter((r) => !passed.has(r.id)));
        for (let item = left(); item; item = left()) {
          const went = await go(item);
          if (went === 'pass') passed.add(item.id);
          else if (!went) return;
        }
      });
    } finally {
      flushing = false;
    }
    if (more && retry === undefined) await flush(); // (put off by the server, it waits out its while)
  }

  return { kept, change, settle, again, flush };
}
