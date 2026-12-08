import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomHex, uuid } from './ids';

afterEach(() => vi.unstubAllGlobals());

describe('random ids', () => {
  it('randomHex is two hex digits a byte, and another each time', () => {
    expect(randomHex(12)).toMatch(/^[0-9a-f]{24}$/);
    expect(randomHex(16)).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(Array.from({ length: 50 }, () => randomHex(8))).size).toBe(50);
  });

  it("uuid is the browser's own where it has one", () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'the-browsers-own' });
    expect(uuid()).toBe('the-browsers-own');
  });

  it('uuid is made here where the page is not a secure one: a version 4 UUID all the same', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: <T extends Uint8Array<ArrayBuffer>>(b: T): T => real.getRandomValues(b) });
    const made = Array.from({ length: 50 }, uuid);
    for (const id of made) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(made).size).toBe(50);
  });
});
