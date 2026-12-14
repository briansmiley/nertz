import { describe, expect, it } from 'vitest';
import { DECKS, type Deck } from '../../shared/protocol';
import { BACKS, nameColour, rimInk } from './Face';
import { atLeastLight, lightness, suitInk } from './ink';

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

describe('rimInk', () => {
  it("rims a deck's diamonds as its hearts and its clubs as its spades, light or dark, whatever their own four colours", () => {
    for (const deck of Object.keys(DECKS) as Deck[])
      for (const night of [false, true]) {
        expect(rimInk(deck, night, 'D')).toBe(rimInk(deck, night, 'H'));
        expect(rimInk(deck, night, 'C')).toBe(rimInk(deck, night, 'S'));
        expect(rimInk(deck, night, 'D')).not.toBe(rimInk(deck, night, 'C'));
      }
  });
});
