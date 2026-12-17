// What goes down a real socket: compressed, and a snapshot's piles packed for a window that asks for them so.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { fromWire, PACKED, type ServerMsg } from '../shared/protocol';
import type { GameState } from '../shared/types';
import { startServer, type NertzServer } from './index';

let server: NertzServer;
beforeAll(async () => {
  server = await startServer({ port: 0, dist: '/nonexistent' });
});
afterAll(() => server.close());

/** A window at a table of its own with a bot, the cards dealt: the last snapshot as it came down the line, and as read. */
async function dealt(query: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws${query}`);
  const raw: string[] = [];
  ws.on('message', (data) => raw.push(data.toString()));
  let extensions: string | undefined;
  ws.on('upgrade', (res) => (extensions = res.headers['sec-websocket-extensions']));
  await new Promise((ok, fail) => ws.once('open', ok).once('error', fail));
  for (const msg of [{ t: 'create', name: 'Ann', token: randomUUID() }, { t: 'addBot', level: 'slow' }, { t: 'start' }]) ws.send(JSON.stringify(msg));
  const game = (text: string): GameState | null => ((msg: ServerMsg) => (msg.t === 'state' ? msg.room.game : null))(fromWire(text));
  await vi.waitFor(() => expect(game(raw.at(-1)!)).toBeTruthy());
  const text = raw.at(-1)!;
  ws.terminate();
  return { text, sent: (JSON.parse(text) as { room: { game: GameState } }).room.game, game: game(text)!, extensions };
}

describe('the line', () => {
  it('is compressed, for a socket that asks, with a window of 16 KB and nothing kept of what the window says', async () => {
    const { extensions } = await dealt('');
    expect(extensions).toBe('permessage-deflate; client_no_context_takeover; server_max_window_bits=14');
  });

  it('carries the piles packed to a window that asked for them so, and as they are to one that did not: both read the same table', async () => {
    const [plain, packed] = [await dealt(''), await dealt(`?${PACKED}`)];
    expect(plain.sent.players[0]!.nertz).toHaveLength(13);
    expect(plain.game).toEqual(plain.sent);
    expect(packed.sent.players[0]!.nertz).toBeTypeOf('string');
    expect(packed.text.length).toBeLessThan(plain.text.length / 2);
    // (Two tables, two deals: the same shape, card for card.)
    const shape = (g: GameState) => JSON.stringify(g).replace(/"id":"[^"]+"/g, '"id":""');
    expect(shape(packed.game)).toBe(shape(plain.game));
  });
});
