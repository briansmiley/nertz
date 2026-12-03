import { describe, expect, it } from 'vitest';
import { passed } from './Spread';

describe('a swipe across the fan', () => {
  it('passes onto the next card, either way', () => {
    expect(passed(2, 3)).toEqual([3]);
    expect(passed(3, 2)).toEqual([2]);
  });

  it('passes over the cards a quick flick skips between two moves, in the order it crosses them', () => {
    expect(passed(0, 3)).toEqual([1, 2, 3]);
    expect(passed(6, 2)).toEqual([5, 4, 3, 2]);
  });

  it('passes onto just the card it comes back on from off the fan, and onto none as it leaves', () => {
    expect(passed(null, 4)).toEqual([4]);
    expect(passed(4, null)).toEqual([]);
  });
});
