import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyIntent, deal, viewFor } from '../shared/engine';
import { isModelCode, LLM_LEVEL, parseClientMsg } from '../shared/protocol';
import { card, rig, seeded, table } from '../shared/testkit';
import type { AnyCard, GameState } from '../shared/types';
import { chooseIntent, freshMemory } from './bot';
import { startServer } from './index';
import { backoff, BACKOFF_MOST_MS, BACKOFF_MS, count, LLM_TIMEOUT_MS, decide, encode, freshTally, parse, PLAN, stats, turn, type Ask, type Choice, type Llm, type Prompt } from './llm';
import { PROVIDERS, SUGGESTED, llmFromEnv } from './models';
import { LLM_IDLE_MS, LLM_ROUND_ASKS, Room, type RoomOptions, type SignedAs } from './room';
import type { RoundRecord } from './rounds';
import { ACCOUNTS, ADA, BOB, Browser, Client, FakeConn, fakeGoogle, roomWith, signedAs, startRound } from './testkit';

/** Seat 0 with one move to make (its nertz 5 of spades onto the 6 of hearts) and a stock to draw from. */
const oneMove = (): GameState => table([{ nertz: ['S5'], work: [['H6'], ['S13'], ['C13'], ['D13']] }, { nertz: ['C13'] }]);
const choicesOf = (state: GameState): Choice[] => {
  const before = turn(viewFor(state, 0), 0, freshMemory(), () => 0);
  if (!before || !('choices' in before)) throw new Error('nothing to choose');
  return before.choices;
};
/** A prompt whose moves are `moves`, those marked legal in `legal` (all of them, if not said). */
const prompt = (moves: string[] = ['5S m', '5S w1', 'd'], legal: boolean[] = moves.map(() => true)): Prompt => ({ system: 's', user: 'u', moves, says: moves, legal });
/** What a model that sees the legal moves (as no real one does) answers with first: the first of them. */
const firstLegal = (p: Prompt): string => p.moves.find((_, i) => p.legal[i]) ?? '';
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
    expect(chooseIntent(viewFor(state, 0), 0, freshMemory(), () => 0, 1, 1)).toBeNull();
    expect(choicesOf(state).filter((c) => c.legal).map((c) => c.key)).toEqual(['7H w2']);
    expect(choicesOf(state).find((c) => c.key === '7H w2')!.take().intent).toMatchObject({ count: 2, to: { k: 'work', i: 1 } });
  });

  it('is not asked, nor paid for, where none of the moves it could be asked about is legal', () => {
    const state = table([{ nertz: ['D2'], work: [['S8'], ['C8'], ['H13'], ['D13']], stuck: true, rest: 1 }, { nertz: ['C13'] }]);
    expect(turn(viewFor(state, 0), 0, freshMemory(), () => 0)).toBeNull();
  });

  it('is not asked what needs no deciding: calling Nertz, and nothing while the table gives it nothing to do', () => {
    const out = table([{ nertz: [], work: [['S1'], ['H2'], [], []] }, { nertz: ['C13'] }]);
    expect(turn(viewFor(out, 0), 0, freshMemory(), () => 0)).toEqual({ reflex: { intent: { k: 'nertz' }, memory: freshMemory() } });
    expect(turn(viewFor(out, 5), 5, freshMemory(), () => 0)).toBeNull(); // (not in the round)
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

describe('the models a server offers', () => {
  const production = { NODE_ENV: 'production' };

  it('are any of a provider whose key it has, typed in: a missing key leaves its provider out', () => {
    const llm = llmFromEnv({ ...production, BOTS_OPENAI_KEY: 'k1', BOTS_GROQ_KEY: '' });
    expect(llm.providers()).toEqual(['openai']);
    expect(llm.can('openai:gpt-anything-new')).toBe(true);
    expect(llm.can('groq:llama-z')).toBe(false);
    expect(llm.can('nobody:model')).toBe(false);
    expect(llm.can('openai:')).toBe(false);
  });

  it('suggest those of SUGGESTED whose provider it has, and the stand-ins only where the aids for trying things out are on', () => {
    expect(llmFromEnv(production).providers()).toEqual([]);
    expect(llmFromEnv(production).suggested()).toEqual([]);
    expect(llmFromEnv({ ...production, BOTS_OPENAI_KEY: 'k1' }).suggested()).toEqual(SUGGESTED.filter((s) => s.code.startsWith('openai:')));
    const testing = llmFromEnv({ ...production, TESTING: '1' });
    expect(testing.providers()).toEqual(['stub']);
    expect(testing.suggested().map((s) => s.code)).toEqual(['stub:first', 'stub:random']);
  });

  it('suggest each a code a table takes from a window, of a known provider', () => {
    for (const { code } of SUGGESTED) {
      expect(isModelCode(code)).toBe(true);
      expect(PROVIDERS[code.slice(0, code.indexOf(':'))]).toBeDefined();
    }
  });

  it('are not those a table would not take from a window (a code of another shape, or too long)', () => {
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

describe('at a table', () => {
  /** A server's models: `stub:first` and `stub:mute`, asked through `ask`. */
  const OFFER = { providers: ['stub'], suggested: [{ code: 'stub:first', note: 'n' }] };
  const offering = (ask: Ask): Llm => ({ providers: () => OFFER.providers, suggested: () => OFFER.suggested, can: (code) => isModelCode(code) && code.startsWith('stub:'), ask });
  const ADMIN = { ...signedAs('ann'), admin: true as const };
  /** A table opened by an admin (only they may seat a bot played by a model), or by `as`, who sits at it. */
  const tableOf = (options: RoomOptions, as: SignedAs = ADMIN): { room: Room; me: FakeConn } => {
    const room = new Room('TEST', { rng: seeded(1), schedule: () => {}, ...options });
    const me = new FakeConn();
    expect(room.join(me, 'P0', 'tok-0000', true, as)).toBeNull();
    return { room, me };
  };
  const first: Ask = async (_model, p) => ({ text: firstLegal(p) });
  const models = (conn: FakeConn) => conn.room.players.filter((p) => p.bot).map((p) => [p.bot, p.model]);
  /** What the bot in seat 1 has run up this round, as the table is kept. */
  const tally = (room: Room) => room.kept().players[1]!.tally!;

  it('takes a model\'s code with addBot, and nothing that is not one', () => {
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 'openai:gpt-x' }))).toEqual({ t: 'addBot', level: 'faster', model: 'openai:gpt-x' });
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 'gpt x' }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'addBot', level: 'faster', model: 7 }))).toBeNull();
  });

  it('seats a bot played by any model of a provider the server has, and none of one it has not', () => {
    const { room, me } = tableOf({ llm: offering(first) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'openai:gpt-x' }); // (no key for it here)
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    room.handle(me, { t: 'addBot', level: 'slow' });
    room.flush();
    expect(me.room.models).toEqual(OFFER);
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
    expect(me.room.models).toEqual(OFFER);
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
      expect(ada.last.room.models).toEqual(OFFER);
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
    // Its first answer is the last legal move before the pass; after that it only passes.
    const lastMove = (p: Prompt): string => p.moves.filter((m, i) => p.legal[i] && m !== 'd').at(-1)!;
    const { room, me } = tableOf({ llm: offering(async (_model, prompt) => ({ text: asked.push(prompt) === 1 ? lastMove(prompt) : 'd' })) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, me);
    const dealt = room.game!.players[1]!;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0]!.user).toMatch(/^nertz \S+ \(\+12 under\)\nwaste /);
    expect(asked[0]!.moves.length).toBeGreaterThan(1);
    // The move it picked is the one that was made: that card of its own lies where the move said, and was not there as dealt.
    const [, rank, suit, work] = /^(10|[2-9AJQK])([SHDC]) (?:m|w(\d))$/.exec(lastMove(asked[0]!))!;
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
    waiting[0]!({ text: 'd' }); // (a move, and one its hand could still make)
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

  it('asks nothing while the people in the round have all stopped playing a while, and asks again once one plays', async () => {
    vi.useFakeTimers();
    let asks = 0;
    const { room, me } = tableOf({ llm: offering(async () => (asks++, { text: 'd' })) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, me);
    await vi.advanceTimersByTimeAsync(LLM_IDLE_MS);
    expect(asks).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(5000); // (an answer it was waiting on is its last)
    const before = asks;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asks).toBe(before);
    room.handle(me, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(asks).toBeGreaterThan(before);
  });

  it('asks so many questions in a round and no more, and plays the rest of it as a built-in bot', async () => {
    vi.useFakeTimers();
    let asks = 0;
    // (I watch: a round of bots alone, which nobody's idling stops.)
    const { room, me } = tableOf({ llm: offering(async () => (asks++, { text: 'd' })) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    room.handle(me, { t: 'addBot', level: 'slow' });
    room.handle(me, { t: 'sit', on: false });
    startRound(room, me);
    for (let ms = 0; asks < LLM_ROUND_ASKS && ms < 3_600_000; ms += 10_000) await vi.advanceTimersByTimeAsync(10_000);
    expect(asks).toBe(LLM_ROUND_ASKS);
    const then = room.game!.players[0]!;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asks).toBe(LLM_ROUND_ASKS);
    if (room.game?.status.at === 'play') expect(room.game.players[0]).not.toEqual(then);
  });

  it('waits longer, and longer again, to ask a model that keeps answering too late', async () => {
    vi.useFakeTimers();
    const at: number[] = [];
    const { room, me } = tableOf({ llm: offering((_model, _prompt, signal) => (at.push(Date.now()), new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('called off')))))) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:slow' });
    startRound(room, me);
    await vi.advanceTimersByTimeAsync(120_000);
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps[0]).toBeGreaterThanOrEqual(LLM_TIMEOUT_MS + BACKOFF_MS);
    expect(gaps[1]).toBeGreaterThanOrEqual(LLM_TIMEOUT_MS + 2 * BACKOFF_MS);
    expect(gaps[2]).toBeGreaterThanOrEqual(LLM_TIMEOUT_MS + 4 * BACKOFF_MS);
    expect(tally(room).late).toBe(at.length - 1); // (the last still being waited on)
  });

  it('thinks again for a moment, as a built-in bot does, before it asks about a move that is gone', async () => {
    vi.useFakeTimers();
    const asked: Prompt[] = [];
    // Everyone has an Ace and a 2 of hearts to play. The bot is told to put its 2 on my Ace.
    const ask: Ask = async (_model, prompt) => (asked.push(prompt), { text: '2H m' });
    const { room, me } = tableOf({ llm: offering(ask), deal: (seats, rng) => rig(deal(seats, rng), { work: ['H1', 'H2', 'S13', 'C13'] }) });
    room.handle(me, { t: 'addBot', level: 'slow', model: 'stub:first' });
    startRound(room, me);
    const mine = (i: number) => room.game!.players[0]!.work[i]!.cards[0]!.id;
    room.handle(me, { t: 'intent', seq: 0, intent: { k: 'move', cardId: mine(0), count: 1, to: { k: 'felt', x: 0, y: 0 } } });
    const pile = () => room.game!.slots.findIndex((p) => p !== null);
    expect(room.game!.slots[pile()]?.cards).toHaveLength(1);
    for (let ms = 0; !asked.length && ms < 5000; ms += 10) await vi.advanceTimersByTimeAsync(10);
    const legal = (p: Prompt, move: string): boolean => p.legal[p.moves.indexOf(move)]!;
    expect(legal(asked[0]!, '2H m')).toBe(true);
    await vi.advanceTimersByTimeAsync(0); // (its answer is in: the move is what it will do at its next look)
    // I get there first. At its next look the bot's move is gone.
    room.handle(me, { t: 'intent', seq: 1, intent: { k: 'move', cardId: mine(1), count: 1, to: { k: 'slot', i: pile() } } });
    expect(room.game!.slots[pile()]?.cards).toHaveLength(2);
    await vi.advanceTimersToNextTimerAsync();
    expect(asked).toHaveLength(1); // (it has looked, and not asked on the spot)
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(2);
    expect(legal(asked[1]!, '2H m')).toBe(false);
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
