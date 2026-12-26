import { expect, it } from 'vitest';
import { EMAIL_CODE_RANKS } from '../shared/protocol';
import { LABEL } from './cards/Face';

it('has a card for every character an emailed code may have: all the ranks but the 10, which is two', () => {
  expect([...EMAIL_CODE_RANKS].map((c) => LABEL.indexOf(c))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13]);
});
