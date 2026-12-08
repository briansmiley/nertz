import { afterEach, describe, expect, it, vi } from 'vitest';
import { pile, table } from './testkit';
import { PICKUP_GRACE, pastTops } from './tops';

describe('the middle a moment ago', () => {
  afterEach(() => void vi.useRealTimers());

  it('gives the tops as they were `ago` before now, the first ones seen if none are that old', () => {
    vi.useFakeTimers();
    const none = table([{}, {}]);
    const spade = table([{}, {}], { slots: [pile('S1')] });
    const two = table([{}, {}], { slots: [pile('S2')] });
    const past = pastTops(none, PICKUP_GRACE + 1000);
    past.saw(spade);
    expect(past.then()).toEqual(none.slots.map(() => undefined));
    vi.advanceTimersByTime(1500);
    past.saw(two);
    vi.advanceTimersByTime(PICKUP_GRACE + 500); // (further back than PICKUP_GRACE alone would look)
    expect(past.then()).toEqual(spade.slots.map((p) => p?.cards.at(-1)?.id));
    vi.advanceTimersByTime(600);
    expect(past.then()).toEqual(two.slots.map((p) => p?.cards.at(-1)?.id));
  });
});
