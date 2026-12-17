import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepTyped, lastName, rememberedName, satDownAs } from './name';

describe('a name typed on the home page', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is the guest name at once, so the page coming up again (Play online, a reload) has it; offline, it is who you are there too', () => {
    satDownAs('Old');
    keepTyped('  Bea ', false);
    expect(rememberedName()).toBe('Bea');
    expect(lastName()).toBe('Old');
    keepTyped('Bea2', true);
    expect(rememberedName()).toBe('Bea2');
    expect(lastName()).toBe('Bea2');
  });

  it('emptied, keeps the one before', () => {
    keepTyped('Bea', true);
    keepTyped('   ', true);
    keepTyped('', false);
    expect(rememberedName()).toBe('Bea');
    expect(lastName()).toBe('Bea');
  });
});
