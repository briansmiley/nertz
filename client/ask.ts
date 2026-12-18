// Asking the game server for something to show, written once: what it answered (`askJson`), and asking again as what is
// wanted changes, with an answer that came too late never heard (`asking`, `useAnswer`). What an answer comes to is its
// reader's to say, field by field (client/account.ts, client/tables.ts): nothing the server sends is taken on trust.
import { useEffect } from 'react';

/** What the server answered: its status, and what it said as JSON (null for none that reads). Status 0 for no answer at all. */
export interface Answer {
  status: number;
  body: unknown;
}

/** What an answer comes to. */
export type Read<T> = (status: number, body: unknown) => T;

export const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/** Every one of a list as `read` has it: null for what is no list, or has in it something that does not read. */
export function each<T>(list: unknown, read: (v: unknown) => T | null): T[] | null {
  if (!Array.isArray(list)) return null;
  const all = list.map(read);
  return all.every((v) => v !== null) ? all : null;
}

/** How long an answer to a question (GET) is waited for: one not all in by then is no answer (a stalled one would hang as long as the browser lets it). */
const PATIENCE_MS = 5000;

/**
 * Asks the server `url`, as whoever is signed in here, and never of the browser's own copy. A change (a follow) is
 * waited out, not given up on: one taken late is still taken, and giving up would say it was not.
 */
export async function askJson(url: string, method = 'GET'): Promise<Answer> {
  const waiting = new AbortController();
  const late = method === 'GET' ? setTimeout(() => waiting.abort(), PATIENCE_MS) : undefined;
  try {
    const res = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store', signal: waiting.signal });
    const body = await res.json().catch(() => null);
    return waiting.signal.aborted ? { status: 0, body: null } : { status: res.status, body }; // (cut off mid-body: still no answer)
  } catch {
    return { status: 0, body: null };
  } finally {
    clearTimeout(late);
  }
}

/**
 * Asks `url` now, and every `every` ms after if that is said: `heard` is told what `read` makes of each answer. Returns
 * the way to stop, after which nothing more is asked, and an answer still on its way is not heard.
 */
export function asking<T>(url: string, read: Read<T>, heard: (value: T) => void, every?: number): () => void {
  let stale = false;
  const ask = (): void =>
    void askJson(url).then(({ status, body }) => {
      const value = read(status, body); // (read even when no longer heard: what a reader notes of it, as client/account.ts notes a sign-in ended, still counts)
      if (!stale) heard(value);
    });
  ask();
  const again = every ? setInterval(ask, every) : undefined;
  return () => {
    stale = true;
    clearInterval(again);
  };
}

/**
 * `asking`, for as long as what shows it is up: afresh each time `url` or `again` changes (and every `every` ms), what
 * was asked before then never heard. Nothing is asked for a null `url`.
 */
export function useAnswer<T>(url: string | null, read: Read<T>, heard: (value: T) => void, { again, every }: { again?: unknown; every?: number } = {}): void {
  useEffect(() => (url === null ? undefined : asking(url, read, heard, every)), [url, again, every]);
}
