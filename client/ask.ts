// Asking the game server for something to show, or to change, as whoever this window shows as signed in, written once:
// what it answered (`askJson`), whether that signing in is over (`onRefused`), and asking again as what is
// wanted changes, with an answer that came too late never heard (`asking`, `useAnswer`). What an answer comes to is its
// reader's to say, field by field (client/account.ts, client/tables.ts): nothing the server sends is taken on trust.
import { useEffect } from 'react';
import { AS_HEADER } from '../shared/paths';
import { signal } from './store';
import { shown } from './who';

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

const refused = signal<string>();
/**
 * Calls `l` for each thing asked as someone signed in that was refused as nobody's, or someone else's (401): their
 * signing in is over (signed out in another window, or run out), and this window has not heard. Said with who that was (an account's id).
 */
export const onRefused = refused.on;

/** What is asked besides a question: the `method` (GET, unless said), what it carries (a picture as it is, anything else as JSON), and how long its answer is waited for. */
export interface Asking {
  method?: 'GET' | 'PUT' | 'POST' | 'DELETE';
  body?: object;
  /** Who it is asked as (an account's id): whoever this window shows, unless said. The server does it only if that is who is signed in. */
  as?: string | null;
  patience?: number;
}

/**
 * Asks the server `url`, as whoever this window shows as signed in, and never of the browser's own copy. A change is
 * waited out, not given up on, unless its `patience` is said: one taken late is still taken, and giving up
 * would say it was not.
 */
export async function askJson(url: string, { method = 'GET', body: says, as = shown(), patience = method === 'GET' ? PATIENCE_MS : undefined }: Asking = {}): Promise<Answer> {
  const waiting = new AbortController();
  const late = patience === undefined ? undefined : setTimeout(() => waiting.abort(), patience);
  const sent = says instanceof Blob ? { type: says.type, body: says } : says && { type: 'application/json', body: JSON.stringify(says) };
  try {
    const res = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store', signal: waiting.signal, headers: { ...(sent && { 'content-type': sent.type }), ...(as && { [AS_HEADER]: as }) }, ...(sent && { body: sent.body }) });
    const body = await res.json().catch(() => null);
    if (res.status === 401 && as) refused.tell(as);
    return waiting.signal.aborted ? { status: 0, body: null } : { status: res.status, body }; // (cut off mid-body: still no answer)
  } catch {
    return { status: 0, body: null };
  } finally {
    clearTimeout(late);
  }
}

/**
 * Asks `url` now (as whoever `Asking` would have it, unless `as` says), and every `every` ms after if that is said: `heard` is told what `read` makes of each answer. Returns
 * the way to stop, after which nothing more is asked, and an answer still on its way is not heard.
 */
export function asking<T>(url: string, read: Read<T>, heard: (value: T) => void, every?: number, as?: string | null): () => void {
  let stale = false;
  const ask = (): void =>
    void askJson(url, as ? { as } : {}).then(({ status, body }) => {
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
 * `asking`, for as long as what shows it is up: afresh each time `url`, `again` or `as` changes (and every `every` ms), what
 * was asked before then never heard. Nothing is asked for a null `url`.
 */
export function useAnswer<T>(url: string | null, read: Read<T>, heard: (value: T) => void, { again, every, as }: { again?: unknown; every?: number; as?: string | null } = {}): void {
  useEffect(() => (url === null ? undefined : asking(url, read, heard, every, as)), [url, again, every, as]);
}
