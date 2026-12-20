// Rounds played offline, on their way to the record of whoever played them (`POST /stats`, server/stats.ts). A window
// playing offline asks nothing of the server, so it cannot know who is signed in: it goes by who was last (client/who.ts,
// remembered by this browser until the server says nobody is). Its rounds are kept for that account, in localStorage
// (client/local.ts keeps them, if the settings say Save stats), and sent as soon as there is a network to send them on,
// the window still playing offline or not: as each is kept, when the page loads, when the network comes back, as the
// server says who is signed in, and a minute after a try the server put off. Whose they are is the server's to say: sent
// for the account remembered while it is not known who is signed in, one the server will not take for whoever is signed
// in there (nobody, or someone else) waits for its own account.
//
// As for feedback (client/outbox.ts), what is kept is every window's of this browser, and goes once (client/queue.ts);
// the server keeps a round sent twice once besides.
import type { RoundRecord } from '../server/rounds';
import { STATS_PATH } from '../shared/paths';
import { newId, queue, send as sent } from './queue';
import { onWho, remembered, shown } from './who';

/** A round as it is kept: an id of its own, whose it is, and when it was played. */
export interface Waiting {
  id: string;
  account: string;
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
 * A round played offline, kept for whoever was last signed in here: for nobody, if nobody was. Where the browser has no
 * room for every round kept with its log, the oldest log there is gives way, and the next, until there is: a round
 * itself never does.
 */
export function keep(round: RoundRecord, at = Date.now()): void {
  const account = remembered()?.id;
  if (!account) return;
  const all = [...kept().slice(-(MOST - 1)), { id: newId(), account, at, round }];
  for (let i = 0; !write(all); i++) {
    i = all.findIndex((w, j) => j >= i && w.round.log);
    if (i < 0) return; // (no storage at all)
    all[i] = { ...all[i]!, round: { ...all[i]!.round, log: undefined } };
  }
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
  );

/** Whose rounds go: whoever the server says is signed in; while it has not said (a window playing offline never asks), whoever is remembered, nobody if it said nobody. */
const sending = (): string | undefined => shown() ?? remembered()?.id;
/** What is kept for whoever is signed in is sent, the oldest first, until one does not get there (it and the rest wait for next time). One the server refuses for good is dropped. */
const { kept, write, settle, again, flush } = queue<Waiting>(KEY, AGAIN_MS, (all) => all.find((r) => r.account === sending()), async (round) => {
  const answer = await send(round);
  if (answer === 'theirs') return false;
  if (typeof answer === 'object') {
    if (answer.again) again();
    return false;
  }
  settle(round.id);
  return true;
});
export { flush };
onWho(({ now }) => void (now && flush()));

/** Account `id` is gone for good: what is kept for it is on its way to no record. */
export const dropRounds = (id: string): void => void write(kept().filter((r) => r.account !== id));

/** From now on what is kept is sent whenever it may be: now, as each round is kept, as soon as the server says who is signed in (`onWho`), when the network is back, and a while after the server put it off. */
export function startRecord(): void {
  window.addEventListener('online', () => void flush());
  void flush();
}
