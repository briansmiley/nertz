import { describe, expect, it } from 'vitest';
import { botTip } from './logos';

describe("a bot's badge", () => {
  it('says in a word how fast a built-in bot plays, or which model plays one', () => {
    expect(botTip('fast')).toBe('fast');
    expect(botTip('faster', 'openai:gpt-5-mini')).toBe('gpt-5-mini');
  });
});
