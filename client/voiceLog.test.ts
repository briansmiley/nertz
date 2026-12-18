// What voice did lately, as a feedback report carries it (client/voiceLog.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FEEDBACK_MAX_VOICE } from '../shared/feedback';

let log: typeof import('./voiceLog');
beforeEach(async () => {
  vi.resetModules();
  log = await import('./voiceLog');
});

describe('voiceLog', () => {
  it('says nothing until voice has done something', () => {
    expect(log.voiceHistory()).toEqual([]);
  });

  it('says each event, oldest first, with how long before sending it was', () => {
    const sent = 10_000_000;
    log.note('joined', sent - 3_725_000);
    log.note('audio running, sending mic with level and gate', sent - 185_000);
    log.note('audio interrupted, sending raw mic', sent - 42_400);
    log.note('link to 3 disconnected', sent);
    expect(log.voiceHistory(sent)).toEqual(['-1h02m joined', '-3m05s audio running, sending mic with level and gate', '-42s audio interrupted, sending raw mic', '-0s link to 3 disconnected']);
  });

  it('keeps the last of them alone', () => {
    for (let i = 0; i < FEEDBACK_MAX_VOICE + 5; i++) log.note(`link to ${i} opened`, i * 1000);
    const said = log.voiceHistory((FEEDBACK_MAX_VOICE + 5) * 1000);
    expect(said).toHaveLength(FEEDBACK_MAX_VOICE);
    expect(said[0]).toBe(`-${FEEDBACK_MAX_VOICE}s link to 5 opened`);
    expect(said.at(-1)).toBe('-1s link to 24 opened');
  });
});
