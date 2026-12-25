// The feedback slip's draft (client/draft.ts): kept while unsent, over a page loaded anew; gone once sent or kept.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let storage: Map<string, string>;

/** The page's script, loaded anew. */
async function load(): Promise<typeof import('./draft')> {
  vi.resetModules();
  return import('./draft');
}

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > 100) throw new Error('QuotaExceededError');
      storage.set(k, v);
    },
    removeItem: (k: string) => void storage.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("the feedback slip's draft", () => {
  it('is there on a page loaded anew, and emptied by hand leaves nothing', async () => {
    const page = await load();
    page.writeDraft(() => ({ text: 'a bug', images: ['one'] }));
    const next = await load();
    expect(next.draft.get()).toEqual({ text: 'a bug', images: ['one'] });
    next.writeDraft(() => ({ text: '', images: [] }));
    expect(storage.size).toBe(0);
  });

  it('keeps the words and the pictures there is room for; the others last as long as the page', async () => {
    const page = await load();
    page.writeDraft(() => ({ text: 'a bug', images: ['one'] }));
    page.writeDraft((had) => ({ images: [...had.images, 'x'.repeat(100)] }));
    page.writeDraft(() => ({ text: 'a bug, in two pictures' }));
    expect(page.draft.get().images).toHaveLength(2);
    expect((await load()).draft.get()).toEqual({ text: 'a bug, in two pictures', images: ['one'] });
  });

  it('goes once sent or kept, and stays where it was not taken', async () => {
    const page = await load();
    for (const k of ['sent', 'kept'] as const) {
      page.writeDraft(() => ({ text: 'a bug' }));
      await page.sendDraft(async () => ({ k }));
      expect(page.draft.get().text).toBe('');
      expect(storage.size).toBe(0);
    }
    page.writeDraft(() => ({ text: 'a bug' }));
    await page.sendDraft(async () => ({ k: 'error', message: 'No.' }));
    expect(page.draft.get().text).toBe('a bug');
    expect(page.onItsWay.get()).toBe(false);
  });

  it('cannot be changed while on its way, and can again after an error', async () => {
    const page = await load();
    page.writeDraft(() => ({ text: 'a bug', images: ['one'] }));
    await page.sendDraft(async () => {
      expect(page.onItsWay.get()).toBe(true);
      page.writeDraft(() => ({ text: 'a bug, and another', images: [] }));
      expect(page.draft.get()).toEqual({ text: 'a bug', images: ['one'] });
      return { k: 'error', message: 'No.' };
    });
    page.writeDraft(() => ({ text: 'a bug, and another' }));
    expect(page.draft.get().text).toBe('a bug, and another');
  });
});
