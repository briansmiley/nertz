import { describe, expect, it } from 'vitest';
import { BACKS, CLASSIC_INK, CLASSIC_NIGHT, NIGHT, THEMES, nameColour } from './Face';
import { atLeastLight, lightness, suitInk, type SuitInks } from './ink';
import { PIXEL, PIXEL_NIGHT } from './pixel';

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

describe('atLeastLight', () => {
  it('leaves a colour that is light enough as it is', () => {
    expect(atLeastLight('#e2a019', 0.74)).toBe('#e2a019');
  });

  it('makes a dark colour that light, keeping its hue', () => {
    const lifted = atLeastLight('#272b35', 0.74);
    expect(lightness(lifted)).toBeCloseTo(0.74, 2);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(lifted.slice(i, i + 2), 16)) as [number, number, number];
    expect(b).toBeGreaterThan(r); // still a cool slate, not a grey or a brown
    expect(b).toBeGreaterThan(g);
  });

  it('comes back to the same colour when barely lifted', () => {
    const back = channels(atLeastLight('#c9303f', lightness('#c9303f') + 1e-9));
    channels('#c9303f').forEach((c, i) => expect(Math.abs(c - back[i]!)).toBeLessThanOrEqual(1));
  });
});

describe('nameColour', () => {
  it('lifts only the near-black seat; every other seat keeps its own colour', () => {
    BACKS.forEach((_, seat) => expect(lightness(nameColour(seat))).toBeGreaterThan(0.49));
    expect(lightness(nameColour(BACKS.indexOf('#272b35')))).toBeCloseTo(0.5, 2);
    BACKS.forEach((back, seat) => {
      if (back === '#272b35') return;
      const [was, now] = [channels(back), channels(nameColour(seat))];
      was.forEach((c, i) => expect(Math.abs(c - now[i]!)).toBeLessThanOrEqual(2));
    });
  });
});

describe('suitInk', () => {
  const ink = { red: 'r', black: 'k', four: { D: 'o', C: 'b' } };
  it('prints red and black suits in two colours, and each suit its own in four', () => {
    expect((['S', 'H', 'D', 'C'] as const).map((s) => suitInk(ink, s, false))).toEqual(['k', 'r', 'r', 'k']);
    expect((['S', 'H', 'D', 'C'] as const).map((s) => suitInk(ink, s, true))).toEqual(['k', 'r', 'o', 'b']);
  });
});

describe('four-colour inks', () => {
  const decks: Record<string, SuitInks> = {
    modern: THEMES.modern,
    cute: THEMES.cute,
    classic: CLASSIC_INK,
    pixel: PIXEL,
    'modern night': NIGHT.modern,
    'cute night': NIGHT.cute,
    'classic night': CLASSIC_NIGHT,
    'pixel night': PIXEL_NIGHT,
  };
  const far = (a: string, b: string) => Math.abs(lightness(a) - lightness(b));
  it.each(Object.entries(decks))('%s: clubs are as light as a black suit, diamonds as a red one', (_, ink) => {
    expect(far(ink.four.C, ink.black)).toBeLessThan(far(ink.four.C, ink.red));
    expect(far(ink.four.D, ink.red)).toBeLessThan(far(ink.four.D, ink.black));
  });
});
