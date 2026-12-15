import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyIntent, viewFor } from '../shared/engine';
import { LLM_LEVEL, parseClientMsg } from '../shared/protocol';
import { card, table } from '../shared/testkit';
import type { GameState } from '../shared/types';
import { freshMemory } from './bot';
import { count, decide, encode, freshTally, parse, PLAN, stats, turn, type Ask, type Choice, type Llm, type Prompt } from './llm';
import { llmFromEnv } from './models';
import { Room } from './room';
import { roomWith, startRound } from './testkit';

/** Seat 0 with one move to make (its nertz 5 of spades onto the 6 of hearts) and a stock to draw from. */
const oneMove = (): GameState => table([{ nertz: ['S5'], work: [['H6'], ['S13'], ['C13'], ['D13']] }, { nertz: ['C13'] }]);
const choicesOf = (state: GameState): Choice[] => {
  const before = turn(viewFor(state, 0), 0, freshMemory(), () => 0);
  if (!before || !('choices' in before)) throw new Error('nothing to choose');
  return before.choices;
};
const prompt = (n: number): Prompt => ({ system: 's', user: 'u', choices: Array.from({ length: n }, (_, i) => `move ${i}`) });
const never = new AbortController().signal;

afterEach(() => void vi.useRealTimers());

describe('what a model is shown', () => {
  it('lists the moves its hand could make, as the built-in bot looks for them, and the pass last', () => {
    const state = oneMove();
    const choices = choicesOf(state);
    expect(choices.map((c) => c.says)).toEqual(['nertz 5S > work 1', 'draw']);
    expect(choices[0]!.take().intent).toEqual({ k: 'move', cardId: card('S5').id, count: 1, to: { k: 'work', i: 0 } });
    expect(choices[1]!.take().intent).toEqual({ k: 'draw' });
    // Every one of them is a move the engine takes.
    for (const c of choices) expect(applyIntent(state, 0, c.take().intent).ok).toBe(true);
  });

  it('is a few short lines: its own piles, the middle, and the numbered moves', () => {
    const state = oneMove();
    const { user, choices, system } = encode(viewFor(state, 0), 0, choicesOf(state));
    const lines = user.split('\n');
    expect(lines[0]).toBe('nertz 5S (+0 under)');
    expect(lines[2]).toBe('work 6H | KS | KC | KD');
    expect(lines.slice(3)).toEqual(['middle -', 'moves', '0 nertz 5S > work 1', '1 draw']);
    expect(choices).toEqual(['nertz 5S > work 1', 'draw']);
    expect(system).toContain('number');
  });

  it('has no pass to list when it is stuck with nothing left to draw, but still the moves there are', () => {
    const state = table([{ nertz: ['S5'], work: [['H6'], ['S13'], ['C13'], ['D13']], stuck: true, rest: 1 }, { nertz: ['C13'] }]);
    expect(choicesOf(state).map((c) => c.says)).toEqual(['nertz 5S > work 1']);
  });

  it('is not asked what needs no deciding: calling Nertz, and nothing while the table gives it nothing to do', () => {
    const out = table([{ nertz: [], work: [['S1'], ['H2'], [], []] }, { nertz: ['C13'] }]);
    expect(turn(viewFor(out, 0), 0, freshMemory(), () => 0)).toEqual({ reflex: { intent: { k: 'nertz' }, memory: freshMemory() } });
    expect(turn(viewFor(out, 5), 5, freshMemory(), () => 0)).toBeNull(); // (not in the round)
  });
});

describe('what it answers', () => {
  it('is read as the numbers of its moves, the first to make and a few to make after', () => {
    expect(parse('1', 3)).toEqual([1]);
    expect(parse(' 2 0\n', 3)).toEqual([2, 0]);
    expect(parse('Move 1, then 0.', 3)).toEqual([1, 0]);
    expect(parse('m1', 3)).toEqual([1]);
    expect(parse('0 1 2 0 1', 3)).toHaveLength(PLAN);
    expect(parse('1 7 0', 3)).toEqual([1]); // (stops at one that is not on the list)
  });

  it('is no move at all when its first number is not on the list, or it has none', () => {
    expect(parse('3', 3)).toBeNull();
    expect(parse('-1', 3)).toBeNull();
    expect(parse('pass', 3)).toBeNull();
    expect(parse('', 3)).toBeNull();
  });
});

describe('one decision', () => {
  it('is the moves picked, how long the answer took and what it cost', async () => {
    const ask: Ask = async () => ({ text: '1 0', tokensIn: 40, tokensOut: 3 });
    expect(await decide(ask, 'stub:x', prompt(2), never)).toMatchObject({ how: 'ok', picks: [1, 0], tokensIn: 40, tokensOut: 3 });
  });

  it('is illegal when the answer is no move on the list', async () => {
    expect(await decide(async () => ({ text: 'the queen' }), 'stub:x', prompt(2), never)).toMatchObject({ how: 'illegal', picks: [] });
    expect(await decide(async () => ({ text: '2' }), 'stub:x', prompt(2), never)).toMatchObject({ how: 'illegal', picks: [] });
  });

  it('is late when no answer comes in time, and the model is told to stop', async () => {
    let stopped = false;
    const ask: Ask = (_model, _prompt, signal) => new Promise(() => signal.addEventListener('abort', () => (stopped = true)));
    expect(await decide(ask, 'stub:x', prompt(2), never, 10)).toMatchObject({ how: 'late', picks: [] });
    expect(stopped).toBe(true);
  });

  it('is late when nobody waits for it any more', async () => {
    const off = new AbortController();
    const going = decide(() => new Promise(() => {}), 'stub:x', prompt(2), off.signal, 60_000);
    off.abort();
    expect(await going).toMatchObject({ how: 'late' });
  });

  it('is an error when the model cannot be asked', async () => {
    expect(await decide(() => Promise.reject(new Error('401')), 'stub:x', prompt(2), never)).toMatchObject({ how: 'error', picks: [] });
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

describe('the models a server offers', () => {
  const production = { NODE_ENV: 'production' };

  it('are those BOTS_MODELS lists whose provider has its key: a missing key hides a model', () => {
    const llm = llmFromEnv({ ...production, BOTS_MODELS: 'openai:gpt-x, anthropic:claude-y,groq:llama-z,stub:first,nobody:model,openai:', BOTS_OPENAI_KEY: 'k1', BOTS_GROQ_KEY: '' });
    expect(llm.models()).toEqual(['openai:gpt-x', 'stub:first']);
  });

  it('are none where nothing is said, but the stand-ins where the aids for trying things out are on', () => {
    expect(llmFromEnv(production).models()).toEqual([]);
    expect(llmFromEnv({ ...production, TESTING: '1' }).models()).toEqual(['stub:first', 'stub:random']);
    expect(llmFromEnv({ ...production, TESTING: '1', BOTS_MODELS: '' }).models()).toEqual([]);
  });

  it('never go by the key the feedback is titled with', () => {
    expect(llmFromEnv({ ...production, BOTS_MODELS: 'anthropic:claude-y', ANTHROPIC_API_KEY: 'k' }).models()).toEqual([]);
  });

  it('cannot be asked for a model that is not offered', async () => {
    const llm = llmFromEnv({ ...production, BOTS_MODELS: 'stub:first' });
    await expect(llm.ask('openai:gpt-x', prompt(2), never)).rejects.toThrow();
    expect(await llm.ask('stub:first', prompt(2), never)).toEqual({ text: '0' });
  });

  it('asks an OpenAI-like provider with its key, and reads the answer and the tokens', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ choices: [{ message: { content: '1' } }], usage: { prompt_tokens: 50, completion_tokens: 2 } }));
    }) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_MODELS: 'groq:llama-z', BOTS_GROQ_KEY: 'k2' }, fetch);
    expect(await llm.ask('groq:llama-z', prompt(2), never)).toEqual({ text: '1', tokensIn: 50, tokensOut: 2 });
    expect(calls[0]!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer k2');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ model: 'llama-z', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }] });
  });

  it('rejects when the provider refuses', async () => {
    const fetch = (async () => new Response('no', { status: 401 })) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_MODELS: 'openai:gpt-x', BOTS_OPENAI_KEY: 'bad' }, fetch);
    await expect(llm.ask('openai:gpt-x', prompt(2), never)).rejects.toThrow('401');
  });

  it('asks Jev one choice question, its options the moves, and reads the option it names as the move', async () => {
    let body: any;
    const fetch = (async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.typesafe.ai/v1/systemone');
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ model: 'jev-latest', answers: { move: { type: 'choice', choice: 'm1', confidence: 0.7, probabilities: { m0: 0.3, m1: 0.7 } } }, usage: { input_tokens: 120, output_tokens: 12 } }));
    }) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_MODELS: 'typesafe:jev-latest', BOTS_TYPESAFE_KEY: 'k3' }, fetch);
    const state = oneMove();
    const asked = await llm.ask('typesafe:jev-latest', encode(viewFor(state, 0), 0, choicesOf(state)), never);
    expect(asked).toEqual({ text: 'm1', tokensIn: 120, tokensOut: 12 });
    expect(parse(asked.text, 2)).toEqual([1]);
    expect(body.model).toBe('jev-latest');
    expect(body.state).toContain('nertz 5S');
    expect(body.state).not.toContain('moves');
    expect(body.questions.move).toMatchObject({ type: 'choice', criteria: { m0: 'nertz 5S > work 1', m1: 'draw' } });
  });
});

describe('at a table', () => {
  /** A server's models: `stub:first` and `stub:mute`, asked through `ask`. */
  const offering = (ask: Ask): Llm => ({ models: () => ['stub:first', 'stub:mute'], ask });

  it('takes a model\'s code with addBot, and nothing that is not one', () => {
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 'openai:gpt-x' }))).toEqual({ t: 'addBot', level: 'faster', model: 'openai:gpt-x' });
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 'gpt x' }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 7 }))).toBeNull();
  });

  it('seats a bot played by a model the server offers, and none by one it does not', () => {
    const { room, conns } = roomWith(1, { llm: offering(async () => ({ text: '0' })) });
    const me = conns[0]!;
    room.handle(me, { t: 'addBot', level: 'slow', model: 'openai:gpt-x' }); // (not offered here)
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    room.handle(me, { t: 'addBot', level: 'slow' });
    room.flush();
    expect(me.room.models).toEqual(['stub:first', 'stub:mute']);
    expect(me.room.players.filter((p) => p.bot).map((p) => [p.bot, p.model])).toEqual([[LLM_LEVEL, 'stub:first'], ['slow', undefined]]);
    // A table kept for the next server keeps which model plays it.
    expect(room.kept().players.map((p) => p.model)).toEqual([undefined, 'stub:first', undefined]);
    // Brought back where its model is not to be had (a table taken offline), it plays on as the built-in bot of its pace.
    const back = (llm?: Llm) => Room.restored(room.kept(), { schedule: () => {}, ...(llm && { llm }) })!.kept().players.map((p) => [p.bot, p.model]);
    expect(back(offering(async () => ({ text: '0' })))[1]).toEqual([LLM_LEVEL, 'stub:first']);
    expect(back()[1]).toEqual([LLM_LEVEL, undefined]);
  });

  it('offers no model, and seats no such bot, where the server has none', () => {
    const { room, conns } = roomWith(1);
    room.handle(conns[0]!, { t: 'addBot', level: 'slow', model: 'stub:first' });
    room.flush();
    expect(conns[0]!.room.models).toBeUndefined();
    expect(conns[0]!.room.players).toHaveLength(1);
  });

  it('plays by what its model answers: shown only its own seat\'s view, its moves made as anyone\'s are', async () => {
    vi.useFakeTimers();
    const asked: Prompt[] = [];
    const { room, conns } = roomWith(1, { llm: offering(async (_model, prompt) => (asked.push(prompt), { text: '0' })) });
    room.handle(conns[0]!, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, conns[0]!);
    const dealt = room.game!.players[1]!;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked[0]!.user).toMatch(/^nertz \S+ \(\+12 under\)\nwaste /);
    expect(asked[0]!.choices.length).toBeGreaterThan(1);
    // It has played: its cards are not where they were dealt.
    expect(room.game!.players[1]).not.toEqual(dealt);
  });

  it('passes when its model answers with no move, and goes on at its own pace: it draws', async () => {
    vi.useFakeTimers();
    let asks = 0;
    const { room, conns } = roomWith(1, { llm: offering(async () => (asks++, { text: 'no idea' })) });
    room.handle(conns[0]!, { t: 'addBot', level: 'slow', model: 'stub:mute' });
    startRound(room, conns[0]!);
    const dealt = room.game!.players[1]!;
    await vi.advanceTimersByTimeAsync(30_000);
    const bot = room.game!.players[1]!;
    expect(asks).toBeGreaterThan(0);
    // It made no move: only draws, every card of its stock still there or on the waste.
    expect(bot.nertz).toEqual(dealt.nertz);
    expect(bot.work).toEqual(dealt.work);
    expect(bot.stock.length + bot.waste.length).toBe(dealt.stock.length + dealt.waste.length);
  });

  it('drops an answer that comes once the round is paused: nothing is done with it', async () => {
    vi.useFakeTimers();
    const waiting: ((answer: { text: string }) => void)[] = [];
    const { room, conns } = roomWith(1, { llm: offering(() => new Promise((resolve) => waiting.push(resolve))) });
    room.handle(conns[0]!, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, conns[0]!);
    await vi.advanceTimersByTimeAsync(3000);
    if (!waiting.length) return; // (it had nothing to ask yet at this deal)
    room.handle(conns[0]!, { t: 'pause', on: true });
    const paused = room.game;
    waiting[0]!({ text: '0' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(room.game).toEqual(paused);
  });
});
