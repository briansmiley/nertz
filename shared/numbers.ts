// Small sums, and how a figure is written: one definition each.
import type { Results, Wins } from './types';

/** Only rounds with someone to beat go on either side of a record. */
export const lost = ({ contested, won, tied = 0 }: Wins & Partial<Results>): number => contested - won - tied;

/** `v`, kept between `lo` and `hi` (`lo` where `hi` is below it). */
export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** A fixed stream of numbers in 0..1 for a seed (mulberry32): the same every time. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `v` to three places, as a position on the felt or a point of a flight goes over the wire (never -0). */
export const round3 = (v: number): number => Math.round(v * 1000) / 1000 || 0;

/** From 0 to 1 as `t` goes from 0 to 1, slow at both ends. */
export const smoothstep = (t: number): number => t * t * (3 - 2 * t);

/** A figure as it is written: a true minus sign, and no "-0.0". */
export const written = (n: number, places = 0): string => {
  const text = Math.abs(n).toFixed(places);
  return n < 0 && Number(text) !== 0 ? `−${text}` : text;
};

/** Points as the score sheet writes them: with their sign, and a true minus. */
export const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

/** A share (1 is all of it) as a whole percentage. */
export const percent = (v: number): string => `${Math.round(v * 100)}%`;
