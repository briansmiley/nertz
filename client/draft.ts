// The feedback slip's draft (Feedback.tsx): the words and screenshots not yet sent, however the slip was closed. In
// sessionStorage too, so that a page loaded anew has it: the pictures apart, so that a key typed does not write them again.
import type { Posted } from './outbox';
import { store } from './store';

export type Draft = { text: string; images: string[] };
const TEXT_KEY = 'nertz.draft';
const IMAGES_KEY = 'nertz.draft.images';
const EMPTY: Draft = { text: '', images: [] };

function kept(): Draft {
  try {
    return { text: sessionStorage.getItem(TEXT_KEY) ?? '', images: JSON.parse(sessionStorage.getItem(IMAGES_KEY) ?? '[]') as string[] };
  } catch {
    return EMPTY;
  }
}

function keep(key: string, value: string): void {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // (no storage, or no room for it, as for four large pictures: what was there before stays, and the rest lasts as long as the page)
  }
}

export const draft = store<Draft>(kept());
/** A report from the draft is on its way: a slip opened meanwhile must not send it again. */
export const onItsWay = store(false);

export function writeDraft(change: (was: Draft) => Partial<Draft>): void {
  const was = draft.get();
  const next = { ...was, ...change(was) };
  draft.set(next);
  if (next.text !== was.text) keep(TEXT_KEY, next.text);
  if (next.images !== was.images) keep(IMAGES_KEY, next.images.length ? JSON.stringify(next.images) : '');
}

/**
 * Sends the draft by `post`, whether or not the slip stays open for the answer. Once sent, or kept to be, the draft is
 * gone, unless it was changed meanwhile: what was written since is not lost.
 */
export async function sendDraft(post: (sent: Draft) => Promise<Posted>): Promise<Posted> {
  const sent = draft.get();
  onItsWay.set(true);
  try {
    const posted = await post(sent);
    const now = draft.get();
    const unchanged = now.text === sent.text && now.images.length === sent.images.length && now.images.every((src, i) => src === sent.images[i]);
    if (posted.k !== 'error' && unchanged) writeDraft(() => EMPTY);
    return posted;
  } finally {
    onItsWay.set(false);
  }
}
