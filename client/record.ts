// Rounds played offline, on their way to the record of whoever played them (`POST /stats`, server/stats.ts). A window
// playing offline asks nothing of the server, so it cannot know who is signed in: its hand is whoever's was last (client/who.ts,
// remembered by this browser until the server says nobody is), or a guest's. Its rounds are kept for that account, or as a
// guest's, in localStorage (client/local.ts keeps them, if the settings say Save stats), and sent as soon as there is a network to send them on,
// the window still playing offline or not: as each is kept, when the page loads, when the network comes back, as the
// server says who is signed in, and a minute after a try the server put off. Whose they are is the server's to say: sent
// for the account remembered while it is not known who is signed in, one the server will not take for whoever is signed
// in there (nobody, or someone else) waits for its own account. A guest's is sent as nobody's, whoever is signed in by
// then: whose a round is was settled as it was kept.
//
// As for feedback (client/outbox.ts), what is kept is every window's of this browser, and goes once (client/queue.ts);
// the server keeps a round sent twice once besides.
import type { RoundRecord } from '../server/rounds';
import { STATS_PATH } from '../shared/paths';
import { newId, queue, send as sent } from './queue';
import { onWho, remembered, shown } from './who';

/** A round as it is kept: an id of its own, whose it is (null: a guest's), and when it was played. */
export interface Waiting {
  id: string;
  account: string | null;
  at: number;
  round: RoundRecord;
}

const KEY = 'nertz.rounds';
/** No more than this many are kept: the oldest go first. */
const MOST = 500;
const PATIENCE_MS = 60_000;
/** How long after the server put a round off what is kept is tried again. */
const AGAIN_MS = 60_000;

/**
 * A round played offline, kept for `account`, who holds its hand (client/local.ts): null for a guest. Where the
 * browser has no room for every round kept with its log, the oldest log there is gives way, and the next, until there is:
 * a round itself never does.
 */
export async function keep(round: RoundRecord, account: string | null, at = Date.now()): Promise<void> {
  const mine: Waiting = { id: newId(), account, at, round };
  await change((kept, bare) => {
    const all = [...kept.slice(-(MOST - 1)), mine];
    const logs = all.filter((w) => w.round.log).slice(0, bare);
    if (logs.length < bare) return null; // (no storage at all)
    return all.map((w) => (logs.includes(w) ? { ...w, round: { ...w.round, log: undefined } } : w));
  });
  void flush(); // (playing offline with a network all the same: it goes now)
}

/**
 * What the server made of a round: taken (or had it already); refused for good (a 4xx); not for whoever is signed in
 * there now (401 for nobody, 409 for someone else: it waits for its own account); or not now, and whether it is worth
 * trying again in a while (not so with no network to send on, which says when it is back).
 */
type Answer = 'taken' | 'refused' | 'theirs' | { again: boolean };
const send = (round: Waiting): Promise<Answer> =>
  sent<Answer>(
    STATS_PATH,
    round,
    PATIENCE_MS,
    async (res) => {
      if (res.ok) return 'taken';
      if (res.status === 401 || res.status === 409) return 'theirs';
      return res.status >= 400 && res.status < 500 && res.status !== 429 ? 'refused' : { again: true };
    },
    (worth) => ({ again: worth }),
    round.account ?? undefined,
  );

/** Whose rounds go: whoever the server says is signed in; while it has not said (a window playing offline never asks), whoever is remembered, nobody if it said nobody. */
const sending = (): string | undefined => shown() ?? remembered()?.id;
/** What `next` picks of what is kept is sent, one after another, until one does not get there (it and the rest wait for next time). One the server refuses for good is dropped. */
function sender(next: (all: Waiting[]) => Waiting | undefined) {
  const line = queue<Waiting>(KEY, AGAIN_MS, next, async (round) => {
    const answer = await send(round);
    if (answer === 'theirs') return false;
    if (typeof answer === 'object') {
      if (answer.again) line.again();
      return false;
    }
    await line.settle(round.id);
    return true;
  });
  return line;
}
/** Guests' rounds, and those of whoever is signed in, each the oldest first: apart, so that neither waits for what holds the other up (an account not signed in, an address that has sent its share). */
const guests = sender((all) => all.find((r) => r.account === null));
const theirs = sender((all) => all.find((r) => r.account === sending()));
const { change } = guests; // (what is kept is one list, whichever changes it)
export const flush = async (): Promise<void> => void (await Promise.all([guests.flush(), theirs.flush()]));
onWho((you) => void (you && flush()));

/** Account `id` is gone for good: what is kept for it is on its way to no record. */
export const dropRounds = (id: string): Promise<boolean> => change((kept, tries) => (tries ? null : kept.filter((r) => r.account !== id)));

/** From now on what is kept is sent whenever it may be: now, as each round is kept, as soon as the server says who is signed in (`onWho`), when the network is back, and a while after the server put it off. */
export function startRecord(): void {
  window.addEventListener('online', () => void flush());
  void flush();
}
