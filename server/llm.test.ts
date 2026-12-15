import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyIntent, deal, viewFor } from '../shared/engine';
import { isModelCode, LLM_LEVEL, parseClientMsg } from '../shared/protocol';
import { card, rig, seeded, table } from '../shared/testkit';
import type { AnyCard, GameState } from '../shared/types';
import { freshMemory } from './bot';
import { startServer } from './index';
import { backoff, BACKOFF_MOST_MS, BACKOFF_MS, count, decide, encode, freshTally, parse, PLAN, stats, turn, type Ask, type Choice, type Llm, type Prompt } from './llm';
import { MODELS, PROVIDERS, llmFromEnv } from './models';
import { Room, type RoomOptions, type SignedAs } from './room';
import type { RoundRecord } from './rounds';
import { ACCOUNTS, ADA, BOB, Browser, Client, FakeConn, fakeGoogle, roomWith, signedAs, startRound } from './testkit';

/** Seat 0 with one move to make (its nertz 5 of spades onto the 6 of hearts) and a stock to draw from. */
const oneMove = (): GameState => table([{ nertz: ['S5'], work: [['H6'], ['S13'], ['C13'], ['D13']] }, { nertz: ['C13'] }]);
const choicesOf = (state: GameState): Choice[] => {
  const before = turn(viewFor(state, 0), 0, freshMemory(), () => 0);
  if (!before || !('choices' in before)) throw new Error('nothing to choose');
  return before.choices;
};
const prompt = (n: number): Prompt => ({ system: 's', user: 'u', choices: Array.from({ length: n }, (_, i) => `move ${i}`) });
const never = new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
    expect(parse('2, 0', 3)).toEqual([2, 0]);
    expect(parse('0 1 2 0 1', 3)).toHaveLength(PLAN);
    expect(parse('1 7 0', 3)).toEqual([1]); // (stops at one that is not on the list)
  });

  it('is no move at all when its first number is not on the list, or it has none', () => {
    expect(parse('3', 3)).toBeNull();
    expect(parse('-1', 3)).toBeNull();
    expect(parse('pass', 3)).toBeNull();
    expect(parse('', 3)).toBeNull();
  });

  it('is no move at all unless it is numbers and nothing else: a number in a sentence is not a pick', () => {
    expect(parse('There are 3 moves; I play 1', 4)).toBeNull();
    expect(parse('0.5', 3)).toBeNull();
    expect(parse('Move 1, then 0.', 3)).toBeNull();
    expect(parse('m1', 3)).toBeNull();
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
    expect(await decide(async () => ({ text: 'There are 3 moves; I play 1' }), 'stub:x', prompt(4), never)).toMatchObject({ how: 'illegal', picks: [] });
    expect(await decide(async () => ({ text: '0.5' }), 'stub:x', prompt(4), never)).toMatchObject({ how: 'illegal', picks: [] });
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

  it('are the listed ones whose provider has its key where nothing is said (and the stand-ins where the aids for trying things out are on)', () => {
    expect(llmFromEnv(production).models()).toEqual([]);
    expect(llmFromEnv({ ...production, TESTING: '1' }).models()).toEqual(['stub:first', 'stub:random']);
    expect(llmFromEnv({ ...production, BOTS_OPENAI_KEY: 'k1' }).models()).toEqual(MODELS.filter((code) => code.startsWith('openai:')));
    expect(llmFromEnv({ ...production, TESTING: '1', BOTS_MODELS: '' }).models()).toEqual([]);
  });

  it('listed are each a code a table takes from a window, of a known provider', () => {
    for (const code of MODELS) {
      expect(isModelCode(code)).toBe(true);
      expect(PROVIDERS[code.slice(0, code.indexOf(':'))]?.key).toBeTruthy();
    }
  });

  it('are not those a table would not take from a window (a code of another shape, or too long), which the log says', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const long = `stub:${'x'.repeat(80)}`;
    const llm = llmFromEnv({ ...production, BOTS_MODELS: `stub:first,stub:a+b,${long}` });
    expect(llm.models()).toEqual(['stub:first']);
    for (const code of llm.models()) expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: code }))).not.toBeNull();
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('stub:a+b'), expect.stringContaining('stub:xxx')]);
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

  it('says in the log why a model could not be asked, once a minute at most to a model, and never the key', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = (async () => new Response('no', { status: 429 })) as typeof globalThis.fetch;
    const llm = llmFromEnv({ ...production, BOTS_MODELS: 'openai:gpt-x,groq:llama-z', BOTS_OPENAI_KEY: 'sk-secret', BOTS_GROQ_KEY: 'gk-secret' }, fetch);
    for (let i = 0; i < 5; i++) await expect(llm.ask('openai:gpt-x', prompt(2), never)).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/openai:gpt-x .*429/);
    await expect(llm.ask('groq:llama-z', prompt(2), never)).rejects.toThrow(); // (another model has its own say)
    expect(warn).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    await expect(llm.ask('openai:gpt-x', prompt(2), never)).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });

  it('says nothing of a question that was called off', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const llm = llmFromEnv({ ...production, BOTS_MODELS: 'stub:slow' });
    const off = new AbortController();
    const asked = llm.ask('stub:slow', prompt(2), off.signal);
    off.abort();
    await expect(asked).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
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
    expect(asked).toEqual({ text: '1', tokensIn: 120, tokensOut: 12 });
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
  const ADMIN = { ...signedAs('ann'), admin: true as const };
  /** A table opened by an admin (only they may seat a bot played by a model), or by `as`, who sits at it. */
  const tableOf = (options: RoomOptions, as: SignedAs = ADMIN): { room: Room; me: FakeConn } => {
    const room = new Room('TEST', { rng: seeded(1), schedule: () => {}, ...options });
    const me = new FakeConn();
    expect(room.join(me, 'P0', 'tok-0000', true, as)).toBeNull();
    return { room, me };
  };
  const first: Ask = async () => ({ text: '0' });
  const models = (conn: FakeConn) => conn.room.players.filter((p) => p.bot).map((p) => [p.bot, p.model]);
  /** What the bot in seat 1 has run up this round, as the table is kept. */
  const tally = (room: Room) => room.kept().players[1]!.tally!;

  it('takes a model\'s code with addBot, and nothing that is not one', () => {
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 'openai:gpt-x' }))).toEqual({ t: 'addBot', level: 'faster', model: 'openai:gpt-x' });
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 'gpt x' }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 7 }))).toBeNull();
  });

  it('seats a bot played by a model the server offers, and none by one it does not', () => {
    const { room, me } = tableOf({ llm: offering(first) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'openai:gpt-x' }); // (not offered here)
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    room.handle(me, { t: 'addBot', level: 'slow' });
    room.flush();
    expect(me.room.models).toEqual(['stub:first', 'stub:mute']);
    expect(models(me)).toEqual([[LLM_LEVEL, 'stub:first'], ['slow', undefined]]);
    // A table kept for the next server keeps which model plays it.
    expect(room.kept().players.map((p) => p.model)).toEqual([undefined, 'stub:first', undefined]);
    // Brought back where its model is not to be had (a table taken offline), it plays on as the built-in bot of its pace.
    const back = (llm?: Llm) => Room.restored(room.kept(), { schedule: () => {}, ...(llm && { llm }) })!.kept().players.map((p) => [p.bot, p.model]);
    expect(back(offering(first))[1]).toEqual([LLM_LEVEL, 'stub:first']);
    expect(back()[1]).toEqual([LLM_LEVEL, undefined]);
  });

  it('offers no model, and seats no such bot, where the server has none', () => {
    const { room, me } = tableOf({});
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    room.flush();
    expect(me.room.models).toBeUndefined();
    expect(me.room.players).toHaveLength(1);
  });

  it('offers the models to an admin alone, and seats such a bot for nobody else, signed in or not', () => {
    const guest = roomWith(1, { llm: offering(first) });
    const member = tableOf({ llm: offering(first) }, signedAs('bob'));
    for (const [room, conn] of [[guest.room, guest.conns[0]!], [member.room, member.me]] as const) {
      room.handle(conn, { t: 'addBot', level: 'slow', model: 'stub:first' });
      room.handle(conn, { t: 'addBot', level: 'slow' });
      room.flush();
      expect(conn.room.models).toBeUndefined();
      expect(models(conn)).toEqual([['slow', undefined]]);
    }
    // An admin seats as many as there are seats for; whoever else is at their table is still not offered any.
    const { room, me } = tableOf({ llm: offering(first) });
    const other = new FakeConn();
    expect(room.join(other, 'P1', 'tok-0001', true, signedAs('bob'))).toBeNull();
    for (let i = 0; i < 3; i++) room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:mute' });
    room.flush();
    expect(models(me).map(([, model]) => model)).toEqual(['stub:mute', 'stub:mute', 'stub:mute']);
    expect(me.room.models).toEqual(['stub:first', 'stub:mute']);
    expect(other.room.models).toBeUndefined();
  });

  it('knows an admin by the address they signed in with, at a real server', async () => {
    const real = globalThis.fetch;
    fakeGoogle();
    const dir = mkdtempSync(join(tmpdir(), 'nertz-llm-'));
    const server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: { ...ACCOUNTS, admins: [ADA.email] }, llm: offering(first) });
    const open: Client[] = [];
    try {
      const at = async (who: typeof ADA): Promise<Client> => {
        const browser = new Browser(server.port);
        await browser.signIn(who);
        const client = await Client.open(server.port, null, who.name, undefined, true, browser.cookie);
        open.push(client);
        client.send({ t: 'addBot', level: 'slow', model: 'stub:first' });
        await client.synced();
        return client;
      };
      const [ada, bob] = [await at(ADA), await at(BOB)];
      expect(ada.last.room.models).toEqual(['stub:first', 'stub:mute']);
      expect(ada.last.room.players.map((p) => p.model)).toEqual([undefined, 'stub:first']);
      expect(bob.last.room.models).toBeUndefined();
      expect(bob.last.room.players).toHaveLength(1);
    } finally {
      for (const client of open) await client.close();
      vi.stubGlobal('fetch', real);
      vi.unstubAllGlobals();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('plays by what its model answers: shown only its own seat\'s view, the move it picked made as anyone\'s is', async () => {
    vi.useFakeTimers();
    const asked: Prompt[] = [];
    // Its first answer is the last move listed before the pass; after that it only passes.
    const { room, me } = tableOf({ llm: offering(async (_model, prompt) => ({ text: String(prompt.choices.length - (asked.push(prompt) === 1 ? 2 : 1)) })) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, me);
    const dealt = room.game!.players[1]!;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0]!.user).toMatch(/^nertz \S+ \(\+12 under\)\nwaste /);
    expect(asked[0]!.choices.length).toBeGreaterThan(1);
    // The move it picked is the one that was made: that card of its own lies where the move said, and was not there as dealt.
    const [, rank, suit, work] = /^\w+ (\w+)([SHDC])(?: \(run of \d+\))? > (?:work (\d)|middle)$/.exec(asked[0]!.choices.at(-2)!)!;
    const picked = (c: AnyCard): boolean => 'suit' in c && c.owner === 1 && c.suit === suit && c.rank === ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'].indexOf(rank!) + 1;
    const there = (g: GameState): boolean => (work ? g.players[1]!.work[Number(work) - 1]!.cards.some(picked) : g.slots.some((pile) => pile?.cards.some(picked)));
    expect(there({ ...room.game!, players: [room.game!.players[0]!, dealt], slots: [] })).toBe(false);
    expect(there(room.game!)).toBe(true);
    // And nothing else of its hand was played: it passed from then on.
    expect(room.game!.slots.flatMap((pile) => pile?.cards ?? []).filter((c) => c.owner === 1).length).toBe(work ? 0 : 1);
  });

  it('passes when its model answers with no move, and goes on at its own pace: it draws', async () => {
    vi.useFakeTimers();
    let asks = 0;
    const kept: RoundRecord[] = [];
    const { room, me } = tableOf({ llm: offering(async () => (asks++, { text: 'no idea' })), record: (round) => kept.push(round) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:mute' });
    startRound(room, me);
    const dealt = room.game!.players[1]!;
    await vi.advanceTimersByTimeAsync(30_000);
    const bot = room.game!.players[1]!;
    expect(asks).toBeGreaterThan(0);
    // It made no move: only draws, every card of its stock still there or on the waste.
    expect(bot.nertz).toEqual(dealt.nertz);
    expect(bot.work).toEqual(dealt.work);
    expect(bot.stock.length + bot.waste.length).toBe(dealt.stock.length + dealt.waste.length);
    expect(tally(room)).toMatchObject({ decisions: asks, illegal: asks });
    // The round ended (I vote to, and a bot goes along), it is kept with which model played the seat and how its asking went.
    room.handle(me, { t: 'intent', seq: 0, intent: { k: 'end', on: true } });
    const asked = { model: 'stub:mute', decisions: asks, illegal: asks };
    expect(kept).toHaveLength(1);
    expect(kept[0]!.log!.seats).toMatchObject([{ seat: 0, bot: null }, { seat: 1, bot: LLM_LEVEL, llm: asked }]);
    expect(kept[0]!.hands.find((h) => h.seat === 1)).toMatchObject({ bot: LLM_LEVEL, llm: asked });
  });

  it('drops an answer that comes once the round is paused: it is not counted, and not played when the round goes on', async () => {
    vi.useFakeTimers();
    const waiting: ((answer: { text: string }) => void)[] = [];
    const { room, me } = tableOf({ llm: offering(() => new Promise((resolve) => waiting.push(resolve))) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, me);
    await vi.advanceTimersByTimeAsync(3000);
    expect(waiting).toHaveLength(1);
    room.handle(me, { t: 'pause', on: true });
    const paused = room.game!;
    waiting[0]!({ text: '0' }); // (a move, and one its hand could still make)
    await vi.advanceTimersByTimeAsync(30_000);
    expect(room.game).toEqual(paused);
    expect(tally(room).decisions).toBe(0);
    // The round goes on: it asks again, with nothing done on the word of the answer that came too late.
    room.handle(me, { t: 'pause', on: false });
    for (let ms = 0; waiting.length < 2 && ms < 5000; ms += 50) await vi.advanceTimersByTimeAsync(50);
    expect(waiting).toHaveLength(2);
    expect(room.game!.players[1]).toEqual(paused.players[1]);
    expect(tally(room).decisions).toBe(0);
  });

  it('asks nothing while no window is at its table, and asks again when one is back', async () => {
    vi.useFakeTimers();
    let asks = 0;
    // Whoever opened the table watches two bots play (so the round is nobody's to wait for), and then closes the tab.
    const { room, me } = tableOf({ llm: offering(async () => (asks++, { text: 'no idea' })) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:mute' });
    room.handle(me, { t: 'addBot', level: 'slow' });
    room.handle(me, { t: 'sit', on: false });
    startRound(room, me);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asks).toBeGreaterThan(0);
    room.disconnect(me);
    expect(room.connected).toBe(0);
    await vi.advanceTimersByTimeAsync(2000); // (an answer it was waiting on is its last)
    const before = asks;
    const then = room.game!;
    await vi.advanceTimersByTimeAsync(60_000);
    // (The round is not paused, nor over: the built-in bot plays on.)
    expect(room.game!.status.at).toBe('play');
    expect(room.game!.players.at(-1)).not.toEqual(then.players.at(-1));
    expect(asks).toBe(before);
    expect(room.join(new FakeConn(), 'P0', 'tok-0000', false, ADMIN)).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asks).toBeGreaterThan(before);
  });

  it('waits longer, and longer again, to ask a model that cannot be asked, and as usual once it answers', async () => {
    expect([1, 2, 3, 4].map(backoff)).toEqual([BACKOFF_MS, 2 * BACKOFF_MS, 4 * BACKOFF_MS, 8 * BACKOFF_MS]);
    expect(backoff(30)).toBe(BACKOFF_MOST_MS);
    vi.useFakeTimers();
    const at: number[] = [];
    // It fails three times, answers once (a pass), and fails from then on.
    const { room, me } = tableOf({ llm: offering(async () => (at.push(Date.now()) === 4 ? { text: 'no idea' } : Promise.reject(new Error('api.example answered 429')))) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:mute' });
    startRound(room, me);
    await vi.advanceTimersByTimeAsync(60_000);
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps[0]).toBeGreaterThanOrEqual(BACKOFF_MS);
    expect(gaps[1]).toBeGreaterThanOrEqual(2 * BACKOFF_MS);
    expect(gaps[2]).toBeGreaterThanOrEqual(4 * BACKOFF_MS);
    expect(gaps[3]).toBeLessThan(BACKOFF_MS); // (it answered: the next question at its own pace)
    // The failures in a row are counted from nothing again.
    expect(gaps[4]).toBeGreaterThanOrEqual(BACKOFF_MS);
    expect(gaps[4]).toBeLessThan(2 * BACKOFF_MS);
    expect(gaps[5]).toBeGreaterThanOrEqual(2 * BACKOFF_MS);
    expect(tally(room)).toMatchObject({ decisions: at.length, errors: at.length - 1, illegal: 1 });
  });

  it('thinks again for a moment, as a built-in bot does, before it asks about a move that is gone', async () => {
    vi.useFakeTimers();
    const asked: Prompt[] = [];
    // Everyone has an Ace and a 2 of hearts to play. The bot is told to put its 2 on my Ace.
    const ask: Ask = async (_model, prompt) => (asked.push(prompt), { text: String(prompt.choices.indexOf('work 2H > middle')) });
    const { room, me } = tableOf({ llm: offering(ask), deal: (seats, rng) => rig(deal(seats, rng), { work: ['H1', 'H2', 'S13', 'C13'] }) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, me);
    const mine = (i: number) => room.game!.players[0]!.work[i]!.cards[0]!.id;
    room.handle(me, { t: 'intent', seq: 0, intent: { k: 'move', cardId: mine(0), count: 1, to: { k: 'felt', x: 0, y: 0 } } });
    const pile = () => room.game!.slots.findIndex((p) => p !== null);
    expect(room.game!.slots[pile()]?.cards).toHaveLength(1);
    for (let ms = 0; !asked.length && ms < 5000; ms += 10) await vi.advanceTimersByTimeAsync(10);
    expect(asked[0]!.choices).toContain('work 2H > middle');
    await vi.advanceTimersByTimeAsync(0); // (its answer is in: the move is what it will do at its next look)
    // I get there first. At its next look the bot's move is gone.
    room.handle(me, { t: 'intent', seq: 1, intent: { k: 'move', cardId: mine(1), count: 1, to: { k: 'slot', i: pile() } } });
    expect(room.game!.slots[pile()]?.cards).toHaveLength(2);
    await vi.advanceTimersToNextTimerAsync();
    expect(asked).toHaveLength(1); // (it has looked, and not asked on the spot)
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.choices).not.toContain('work 2H > middle');
  });

  it('keeps what its bot has run up in a round when the table is kept for the next server', async () => {
    vi.useFakeTimers();
    const { room, me } = tableOf({ llm: offering(async () => ({ text: 'no idea', tokensIn: 30, tokensOut: 2 })) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:mute' });
    startRound(room, me);
    await vi.advanceTimersByTimeAsync(10_000);
    const sofar = tally(room);
    expect(sofar.decisions).toBeGreaterThan(0);
    const back = Room.restored(JSON.parse(JSON.stringify(room.kept())), { schedule: () => {}, llm: offering(first) })!;
    expect(tally(back)).toEqual(sofar);
  });
});
