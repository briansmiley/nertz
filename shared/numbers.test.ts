import { describe, expect, it } from 'vitest';
import { clamp, percent, round3, signed, smoothstep, written } from './numbers';

describe('small sums', () => {
  it('clamp keeps a value between two others, and at the lower where they cross', () => {
    expect([clamp(5, 0, 3), clamp(-1, 0, 3), clamp(2, 0, 3), clamp(2, 3, 0)]).toEqual([3, 0, 2, 3]);
  });

  it('round3 is to three places, and never -0', () => {
    expect(round3(0.12345)).toBe(0.123);
    expect(Object.is(round3(-0.0001), 0)).toBe(true);
  });

  it('smoothstep goes from 0 to 1, through the half at the half, slow at both ends', () => {
    expect([smoothstep(0), smoothstep(0.5), smoothstep(1)]).toEqual([0, 0.5, 1]);
    expect(smoothstep(0.1)).toBeLessThan(0.1);
    expect(smoothstep(0.9)).toBeGreaterThan(0.9);
    expect(smoothstep(0.25) + smoothstep(0.75)).toBeCloseTo(1);
  });
});

describe('how a figure is written', () => {
  it('written: to as many places as asked, with a true minus, and no minus on a nought', () => {
    expect([written(12), written(3.14159, 1), written(-4), written(-2.55, 1)]).toEqual(['12', '3.1', '−4', '−2.5']);
    expect([written(-0.04, 1), written(-0), written(-0.4)]).toEqual(['0.0', '0', '0']);
  });

  it('signed: points with their sign, a true minus, and a bare nought', () => {
    expect([signed(7), signed(-4), signed(0), signed(-0)]).toEqual(['+7', '−4', '0', '0']);
  });

  it('percent: a share as a whole percentage', () => {
    expect([percent(0), percent(0.05), percent(0.625), percent(1)]).toEqual(['0%', '5%', '63%', '100%']);
  });
});
