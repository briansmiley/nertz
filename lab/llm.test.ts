import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyIntent, viewFor } from '../shared/engine';
import { card, table } from '../shared/testkit';
import type { GameState } from '../shared/types';
import { chooseIntent, freshMemory } from '../server/bot';
import { count, decide, encode, freshTally, parse, PLAN, stats, turn, type Ask, type Choice, type Prompt } from './llm';
import { llmFromEnv } from './models';

/** Seat 0 with one move to make (its nertz 5 of spades onto the 6 of hearts) and a stock to draw from. */
const oneMove = (): GameState => table([{ nertz: ['S5'], work: [['H6'], ['S13'], ['C13'], ['D13']] }, { nertz: ['C13'] }]);
const choicesOf = (state: GameState): Choice[] => {
  const before = turn(viewFor(state, 0), 0, 0, freshMemory(), () => 0);
  if (!before || !('choices' in before)) throw new Error('nothing to choose');
  return before.choices;
};
/** A prompt whose moves are `moves`, those marked legal in `legal` (all of them, if not said). */
const prompt = (moves: string[] = ['5S m', '5S w1', 'd'], legal: boolean[] = moves.map(() => true)): Prompt => ({ system: 's', user: 'u', moves, says: moves, legal });
const never = new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what a model is shown', () => {
  it('is every move its hand could be asked to make, legal or not, each card to the middle and to each other work pile, and the pass last', () => {
    const state = oneMove();
    const choices = choicesOf(state);
    expect(choices.map((c) => c.key)).toEqual([
      ...['5S m', '5S w1', '5S w2', '5S w3', '5S w4'],
      ...['6H m', '6H w2', '6H w3', '6H w4'],
      ...['KS m', 'KS w1', 'KS w3', 'KS w4'],
      ...['KC m', 'KC w1', 'KC w2', 'KC w4'],
      ...['KD m', 'KD w1', 'KD w2', 'KD w3'],
      'd',
    ]);
    expect(choices.filter((c) => c.legal).map((c) => c.key)).toEqual(['5S w1', 'd']);
    expect(choices[1]!.says).toBe('5S from your nertz pile onto work pile 1');
    expect(choices[1]!.take().intent).toEqual({ k: 'move', cardId: card('S5').id, count: 1, to: { k: 'work', i: 0 } });
    expect(choices.at(-1)!.take().intent).toEqual({ k: 'draw' });
    // What is legal is what the engine takes, and what is not it refuses.
    for (const c of choices.filter((c) => c.legal)) expect(applyIntent(state, 0, c.take().intent).ok).toBe(true);
    for (const c of choices.filter((c) => !c.legal && c.key.includes(' w'))) expect(applyIntent(state, 0, c.take().intent).ok).toBe(false);
  });

  it('is a few short lines: its own piles and the middle, and not the moves', () => {
    const state = oneMove();
    const { user, moves, system } = encode(viewFor(state, 0), 0, choicesOf(state));
    expect(user.split('\n')).toEqual(['nertz 5S (+0 under)', expect.stringMatching(/^waste -, stock \d+$/), 'w1 6H', 'w2 KS', 'w3 KC', 'w4 KD', 'middle -']);
    expect(user).not.toContain('5S w1');
    expect(moves).toContain('5S w1');
    expect(system).toContain('"7H m"');
  });

  it('has no pass when it is stuck with nothing left to draw, but still the moves there are', () => {
    const state = table([{ nertz: ['S5'], work: [['H6'], ['S13'], ['C13'], ['D13']], stuck: true, rest: 1 }, { nertz: ['C13'] }]);
    const choices = choicesOf(state);
    expect(choices.map((c) => c.key)).not.toContain('d');
    expect(choices.filter((c) => c.legal).map((c) => c.key)).toEqual(['5S w1']);
  });

  it('is asked about part of a run when that is the only move its hand has left, which the built-in bot never looks for', () => {
    const state = table([{ nertz: ['D2'], work: [['S8', 'H7', 'C6'], ['C8'], ['H13'], ['D13']], stuck: true, rest: 1 }, { nertz: ['C13'] }]);
    expect(chooseIntent(viewFor(state, 0), 0, 0, freshMemory(), () => 0, 1, 1)).toBeNull();
    expect(choicesOf(state).filter((c) => c.legal).map((c) => c.key)).toEqual(['7H w2']);
    expect(choicesOf(state).find((c) => c.key === '7H w2')!.take().intent).toMatchObject({ count: 2, to: { k: 'work', i: 1 } });
  });

  it('is not asked, nor paid for, where none of the moves it could be asked about is legal', () => {
    const state = table([{ nertz: ['D2'], work: [['S8'], ['C8'], ['H13'], ['D13']], stuck: true, rest: 1 }, { nertz: ['C13'] }]);
    expect(turn(viewFor(state, 0), 0, 0, freshMemory(), () => 0)).toBeNull();
  });

  it('is not asked what needs no deciding: calling Nertz, and nothing while the table gives it nothing to do', () => {
    const out = table([{ nertz: [], work: [['S1'], ['H2'], [], []] }, { nertz: ['C13'] }]);
    expect(turn(viewFor(out, 0), 0, 0, freshMemory(), () => 0)).toEqual({ reflex: { intent: { k: 'nertz' }, memory: freshMemory() } });
    expect(turn(viewFor(out, 5), 5, 0, freshMemory(), () => 0)).toBeNull(); // (not in the round)
  });
});

describe('what it answers', () => {
  const MOVES = ['5S m', '5S w1', '6H w2', 'd'];
  it('is read as the moves it writes, the first to make and a few to make after', () => {
    expect(parse('5S w1', MOVES)).toEqual([1]);
    expect(parse(' 5s W1 , d\n', MOVES)).toEqual([1, 3]);
    expect(parse('5Sw1', MOVES)).toEqual([1]);
    expect(parse('d', MOVES)).toEqual([3]);
    expect(parse('5S w1, d, 5S m, 6H w2', MOVES)).toHaveLength(PLAN);
    expect(parse('5S w1, QH m, d', MOVES)).toEqual([1]); // (stops at one that is no move of its hand)
    // (A model that thinks out loud first ends with its moves on a line of their own.)
    expect(parse('5S can go on 6H.\nMOVE: 5S w1, d', MOVES)).toEqual([1, 3]);
    expect(parse('thinking…\n**MOVE:** 6H w2', MOVES)).toEqual([2]);
  });

  it('is no move at all when its first is no move of its hand, or it has none', () => {
    expect(parse('QH m', MOVES)).toBeNull();
    expect(parse('pass', MOVES)).toBeNull();
    expect(parse('5S', MOVES)).toBeNull();
    expect(parse('', MOVES)).toBeNull();
  });

  it('is no move at all unless it is moves and nothing else: a move in a sentence is not a pick', () => {
    expect(parse('I play 5S w1', MOVES)).toBeNull();
    expect(parse('MOVE: 5S w1\nor maybe not', MOVES)).toBeNull();
    expect(parse('5S w1 because it builds down', MOVES)).toBeNull();
    expect(parse('1', MOVES)).toBeNull();
  });
});

describe('one decision', () => {
  it('is the moves picked, how long the answer took and what it cost', async () => {
    const ask: Ask = async () => ({ text: '5S w1, d', tokensIn: 40, tokensOut: 3 });
    expect(await decide(ask, 'stub:x', prompt(), never)).toMatchObject({ how: 'ok', picks: [1, 2], tokensIn: 40, tokensOut: 3 });
  });

  it('is illegal when the answer is no move, or its first move is not one the engine takes now', async () => {
    const some = prompt(['5S m', '5S w1', 'd'], [false, true, true]);
    expect(await decide(async () => ({ text: '5S m' }), 'stub:x', some, never)).toMatchObject({ how: 'illegal', picks: [] });
    expect(await decide(async () => ({ text: '5S m, 5S w1' }), 'stub:x', some, never)).toMatchObject({ how: 'illegal', picks: [] });
    expect(await decide(async () => ({ text: 'the queen' }), 'stub:x', some, never)).toMatchObject({ how: 'illegal', picks: [] });
    expect(await decide(async () => ({ text: '1' }), 'stub:x', some, never)).toMatchObject({ how: 'illegal', picks: [] });
    // (One after its first is judged when it comes to be made.)
    expect(await decide(async () => ({ text: '5S w1, 5S m' }), 'stub:x', some, never)).toMatchObject({ how: 'ok', picks: [1, 0] });
  });

  it('is late when no answer comes in time, and the model is told to stop', async () => {
    let stopped = false;
    const ask: Ask = (_model, _prompt, signal) => new Promise(() => signal.addEventListener('abort', () => (stopped = true)));
    expect(await decide(ask, 'stub:x', prompt(), never, 10)).toMatchObject({ how: 'late', picks: [] });
    expect(stopped).toBe(true);
  });

  it('is late when nobody waits for it any more', async () => {
    const off = new AbortController();
    const going = decide(() => new Promise(() => {}), 'stub:x', prompt(), off.signal, 60_000);
    off.abort();
    expect(await going).toMatchObject({ how: 'late' });
  });

  it('is an error when the model cannot be asked', async () => {
    expect(await decide(() => Promise.reject(new Error('401')), 'stub:x', prompt(), never)).toMatchObject({ how: 'error', picks: [] });
  });

  it('adds up to a round of one model: decisions, illegal, late, mean and 95th percentile of the time, tokens', async () => {
    const tally = freshTally();
    for (const ms of [100, 200, 300]) count(tally, { how: 'ok', picks: [0], ms, tokensIn: 10, tokensOut: 1 });
    count(tally, { how: 'illegal', picks: [], ms: 400, tokensIn: 10, tokensOut: 5 });
    count(tally, { how: 'late', picks: [], ms: 5000, tokensIn: 0, tokensOut: 0 });
    expect(stats('openai:gpt-x', tally)).toEqual({ model: 'openai:gpt-x', decisions: 5, illegal: 1, late: 1, errors: 0, meanMs: 1200, p95Ms: 5000, tokensIn: 40, tokensOut: 8 });
    expect(stats('openai:gpt-x', freshTally())).toMatchObject({ decisions: 0, meanMs: 0, p95Ms: 0 });
  });
});

describe('the models it can ask', () => {
  const production = { NODE_ENV: 'production' };

  it('are any of a provider whose key it has, typed in: a missing key leaves its provider out', () => {
    const llm = llmFromEnv({ ...production, BOTS_OPENAI_KEY: 'k1', BOTS_GROQ_KEY: '' });
    expect(llm.providers()).toEqual(['openai']);
    expect(llm.can('openai:gpt-anything-new')).toBe(true);
    expect(llm.can('groq:llama-z')).toBe(false);
    expect(llm.can('nobody:model')).toBe(false);
    expect(llm.can('openai:')).toBe(false);
  });

  it('are not those of a code of another shape, or too long', () => {
    const llm = llmFromEnv({ ...production, TESTING: '1' });
    expect(llm.can('stub:first')).toBe(true);
    expect(llm.can('stub:a+b')).toBe(false);
    expect(llm.can(`stub:${'x'.repeat(80)}`)).toBe(false);
  });

  it('never go by the key the feedback is titled with', () => {
    expect(llmFromEnv({ ...production, ANTHROPIC_API_KEY: 'k' }).can('anthropic:claude-y')).toBe(false);
  });

  it('cannot be asked for a model of a provider it has no key of', async () => {
    const llm = llmFromEnv({ ...production, TESTING: '1' });
    await expect(llm.ask('openai:gpt-x', prompt(), never)).rejects.toThrow();
    expect(await llm.ask('stub:first', prompt(['5S m', '5S w1', 'd'], [false, true, true]), never)).toEqual({ text: '5S w1' });
  });

  it('asks an OpenAI-like provider with its key, and reads the answer and the tokens', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ choices: [{ message: { content: '1' } }], usage: { prompt_tokens: 50, completion_tokens: 2 } }));
    }) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_GROQ_KEY: 'k2' }, fetch);
    expect(await llm.ask('groq:llama-z', prompt(), never)).toEqual({ text: '1', tokensIn: 50, tokensOut: 2 });
    expect(calls[0]!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer k2');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ model: 'llama-z', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }] });
  });

  it('asks Claude with its key at the Messages API, and reads the text of its answer and the tokens', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ type: 'message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '5S ' }, { type: 'text', text: 'w1' }], usage: { input_tokens: 70, output_tokens: 9 } }));
    }) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_ANTHROPIC_KEY: 'k4' }, fetch);
    expect(await llm.ask('anthropic:claude-z', prompt(), never)).toEqual({ text: '5S w1', tokensIn: 70, tokensOut: 9 });
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get('x-api-key')).toBe('k4');
    expect(headers.get('anthropic-version')).toBe('2026-10-21');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ model: 'claude-z', max_tokens: 4096, system: 's', messages: [{ role: 'user', content: 'u' }] });
  });

  it('rejects when the provider refuses', async () => {
    const fetch = (async () => new Response('no', { status: 401 })) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_OPENAI_KEY: 'bad' }, fetch);
    await expect(llm.ask('openai:gpt-x', prompt(), never)).rejects.toThrow('401');
  });

  it('says in the log why a model could not be asked, once a minute at most to a model, and never the key', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = (async () => new Response('no', { status: 429 })) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_OPENAI_KEY: 'sk-secret', BOTS_GROQ_KEY: 'gk-secret' }, fetch);
    for (let i = 0; i < 5; i++) await expect(llm.ask('openai:gpt-x', prompt(), never)).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/openai:gpt-x .*429/);
    await expect(llm.ask('groq:llama-z', prompt(), never)).rejects.toThrow(); // (another model has its own say)
    expect(warn).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    await expect(llm.ask('openai:gpt-x', prompt(), never)).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });

  it('says nothing of a question that was called off', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const llm = llmFromEnv({ ...production, TESTING: '1' });
    const off = new AbortController();
    const asked = llm.ask('stub:slow', prompt(), off.signal);
    off.abort();
    await expect(asked).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks Jev one choice question, its options every move its hand could be asked to make, and reads the one it names as that move written', async () => {
    let body: any;
    const fetch = (async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.typesafe.ai/v1/systemone');
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ model: 'jev-latest', answers: { move: { type: 'choice', choice: 'm1', confidence: 0.7 } }, usage: { input_tokens: 120, output_tokens: 12 } }));
    }) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_TYPESAFE_KEY: 'k3' }, fetch);
    const state = oneMove();
    const shown = encode(viewFor(state, 0), 0, choicesOf(state));
    const asked = await llm.ask('typesafe:jev-latest', shown, never);
    // It names an option, which is read as the move written out, as from a model that writes one.
    expect(asked).toEqual({ text: '5S w1', tokensIn: 120, tokensOut: 12 });
    expect(parse(asked.text, shown.moves)).toEqual([1]);
    expect(body.model).toBe('jev-latest');
    expect(body.state).toBe(shown.user);
    // Its options are every move its hand could be asked to make, legal or not, in words.
    expect(Object.keys(body.questions.move.criteria)).toHaveLength(shown.moves.length);
    expect(body.questions.move).toMatchObject({ type: 'choice', criteria: { m0: '5S from your nertz pile to the middle', m1: '5S from your nertz pile onto work pile 1' } });
    expect(body.questions.move.instructions).not.toContain('"7H m"');
  });
});

