// A snapshot as what changed since the one before it. The whole table is some 12 to 16 KB as text and a move changes
// a card or two of it, so a connection is sent the whole of it once (`state`) and from then on only the difference
// from the last it was sent (`patch`): the same snapshot, said in fewer words. The table (server/room.ts) knows
// nothing of this, and neither does the store but to put each patch back into its snapshot (client/net.ts): it is how
// a snapshot goes down a wire (server/index.ts), one connection at a time, so each is told only of its own view.
import type { RoomView } from './types';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * How a value differs from the one before it:
 * - `s`: it is now this, whatever it was;
 * - `o`: an object, these of its keys changed (each by its own patch), and the keys in `x` gone;
 * - `a`: an array, these of its elements changed (by index); then it is cut to `n` long, if that is said; then `p` are put on its end.
 * A pile's top is its last element, so a card played or drawn is one `n` and one `p`.
 */
export type Patch = { s: Json } | { o: { [key: string]: Patch }; x?: string[] } | { a: { [index: string]: Patch }; n?: number; p?: Json[] };

/** A snapshot as a connection is sent it. */
export type StateMsg = { t: 'state'; rev: number; ack: number; room: RoomView };
/** The snapshot `rev`, as how its room differs from that of the snapshot `from`, the one this connection was sent last. */
export type PatchMsg = { t: 'patch'; rev: number; ack: number; from: number; room: Patch | null };

const isObject = (v: Json): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);

/** How `now` differs from `was` (both as JSON has them: no key without a value); null if it does not. */
export function diff(was: Json, now: Json): Patch | null {
  if (was === now) return null;
  if (Array.isArray(was) && Array.isArray(now)) {
    const a: { [index: string]: Patch } = {};
    const both = Math.min(was.length, now.length);
    for (let i = 0; i < both; i++) {
      const d = diff(was[i]!, now[i]!);
      if (d) a[i] = d;
    }
    if (was.length === now.length && !Object.keys(a).length) return null;
    return { a, ...(now.length < was.length && { n: now.length }), ...(now.length > was.length && { p: now.slice(was.length) }) };
  }
  if (isObject(was) && isObject(now)) {
    const o: { [key: string]: Patch } = {};
    let same = 0;
    for (const key of Object.keys(now)) {
      const d = Object.hasOwn(was, key) ? diff(was[key]!, now[key]!) : { s: now[key]! };
      if (d) o[key] = d;
      else same++;
    }
    const x = Object.keys(was).filter((key) => !Object.hasOwn(now, key));
    if (!x.length && !Object.keys(o).length) return null;
    if (!same) return { s: now }; // (nothing of it is as it was: another thing altogether, said whole)
    return { o, ...(x.length && { x }) };
  }
  return { s: now };
}

/** A patch that does not fit what it is put on: the two ends are not at the same snapshot. */
class Misfit extends Error {}

/** `was` with `patch` put on it. Nothing of `was` is changed; what the patch leaves alone is shared with it. */
function patched(was: Json, patch: Patch): Json {
  if ('s' in patch) return patch.s;
  if ('o' in patch) {
    if (!isObject(was)) throw new Misfit();
    const now = { ...was };
    for (const key of patch.x ?? []) delete now[key];
    for (const [key, p] of Object.entries(patch.o)) {
      if ('s' in p) now[key] = p.s;
      else if (Object.hasOwn(was, key)) now[key] = patched(was[key]!, p);
      else throw new Misfit();
    }
    return now;
  }
  if (!Array.isArray(was)) throw new Misfit();
  const now = [...was];
  for (const [index, p] of Object.entries(patch.a)) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= was.length) throw new Misfit();
    now[i] = patched(was[i]!, p);
  }
  if (patch.n !== undefined) {
    if (patch.n > now.length) throw new Misfit();
    now.length = patch.n;
  }
  if (patch.p) now.push(...patch.p);
  return now;
}

/** `value` as the other end of a wire has it: a copy that shares nothing with it. */
const asSent = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * The sending end, for one connection: each snapshot the table has for it (`state`), as what goes down the wire. The
 * first whole; each after it as a patch on the one before, which is kept as it was sent (a copy: whatever the table
 * does with its own since). A snapshot of another table is sent whole too. `again`: the last one, whole once more, for
 * a window that says a patch did not fit (`resync`).
 */
export function sender(): { state(msg: StateMsg): StateMsg | PatchMsg; again(): StateMsg | null } {
  let last: StateMsg | null = null;
  return {
    state(msg) {
      const was = last;
      last = asSent(msg);
      if (!was || was.room.code !== last.room.code) return last;
      return { t: 'patch', rev: last.rev, ack: last.ack, from: was.rev, room: diff(was.room as unknown as Json, last.room as unknown as Json) };
    },
    again: () => last,
  };
}

/**
 * The receiving end, for one connection: the snapshot each `state` or `patch` comes to, or null for a patch that is
 * not on the snapshot this end has (it has none, missed one, or was sent them out of order) or does not fit it: then
 * nothing is changed here, and the window asks for the whole snapshot again (`resync`). The snapshot handed back is a
 * copy, as one read off the wire is: this end's own is never anyone else's to change.
 */
export function receiver(): (msg: StateMsg | PatchMsg) => StateMsg | null {
  let last: StateMsg | null = null;
  return (msg) => {
    if (msg.t === 'state') return (last = msg), asSent(msg);
    if (!last || msg.from !== last.rev) return null;
    try {
      const room = msg.room ? (patched(last.room as unknown as Json, msg.room) as unknown as RoomView) : last.room;
      last = { t: 'state', rev: msg.rev, ack: msg.ack, room };
    } catch (e) {
      if (e instanceof Misfit) return null;
      throw e;
    }
    return asSent(last);
  };
}
