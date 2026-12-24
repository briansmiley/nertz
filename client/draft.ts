// The feedback slip's draft (Feedback.tsx): the words and screenshots not yet sent, however the slip was closed. In
// sessionStorage too, so that a page loaded anew has it; where there is no room for the pictures, the words alone.
import type { Posted } from './outbox';
import { store } from './store';

export type Draft = { text: string; images: string[] };
const KEY = 'nertz.draft';
const EMPTY: Draft = { text: '', images: [] };

function kept(): Draft {
  try {
    return { ...EMPTY, ...(JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<Draft> | null) };
  } catch {
    return EMPTY;
  }
}

function keep({ text, images }: Draft): void {
  try {
    if (!text && !images.length) return sessionStorage.removeItem(KEY);
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ text, images }));
    } catch {
      sessionStorage.setItem(KEY, JSON.stringify({ text }));
    }
  } catch {
    // (no storage, or no room even for the words: it lasts as long as the page)
  }
}

export const draft = store<Draft>(kept());
/** A report from the draft is on its way: a slip opened meanwhile must not send it again. */
export const onItsWay = store(false);

export function writeDraft(change: (was: Draft) => Partial<Draft>): void {
  const next = { ...draft.get(), ...change(draft.get()) };
  draft.set(next);
  keep(next);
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
