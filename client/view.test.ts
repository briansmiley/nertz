// What is up (client/view.ts), for each address, with and without a table, and whoever is or is not signed in.
import { describe, expect, it } from 'vitest';
import type { RoomView } from '../shared/types';
import type { Signed } from './account';
import type { NetState } from './net';
import { view } from './view';

const home = (path: string) => ({ path, wayIn: false });
const idle: Pick<NetState, 'room' | 'status' | 'offline'> = { room: null, status: 'idle', offline: false };
const ada: Signed = { id: 'u1', name: 'Ada', picture: null, handle: 'ada', private: false, beacon: 'off' };
const nobody: Signed = { ways: ['google', 'email'] };

describe('what is up', () => {
  it('is the table, whatever the address says and whoever is signed in', () => {
    const seated = { ...idle, status: 'online' as const, room: {} as RoomView };
    for (const path of ['/', '/u/ada', '/u/ada/following', '/decks']) for (const account of [ada, nobody, 'unknown', 'off'] as const) expect(view(home(path), seated, account)).toEqual({ k: 'table' });
    expect(view({ path: '/', wayIn: true }, seated, nobody)).toEqual({ k: 'table' });
  });

  it('is nothing yet while a reload sits back down, at any address', () => {
    for (const path of ['/', '/u/ada', '/decks']) expect(view(home(path), { ...idle, status: 'rejoining' }, ada)).toEqual({ k: 'wait' });
  });

  it('is the decks page at /decks, signed in or not, with a server or none', () => {
    for (const account of [ada, nobody, 'unknown', 'off'] as const) expect(view(home('/decks'), idle, account)).toEqual({ k: 'decks' });
    expect(view(home('/Decks/'), { ...idle, offline: true }, 'off')).toEqual({ k: 'decks' });
  });

  it("is the home page's form at home, and at any address that is no page", () => {
    for (const path of ['/', '/u/ab', '/u/ada/fans', '/cards']) for (const account of [ada, nobody, 'unknown', 'off'] as const) expect(view(home(path), idle, account)).toEqual({ k: 'home', side: 'form' });
  });

  it("at someone's page, signed in: yours, on it who you follow, or theirs; who they follow is theirs alone, so their page", () => {
    expect(view(home('/u/ada'), idle, ada)).toEqual({ k: 'home', side: 'page' });
    expect(view(home('/u/Ada/following'), idle, ada)).toEqual({ k: 'home', side: 'following' });
    expect(view(home('/u/ada/followers'), idle, ada)).toEqual({ k: 'home', side: 'followers' });
    expect(view(home('/u/bob'), idle, ada)).toEqual({ k: 'home', side: 'theirs', handle: 'bob' });
    expect(view(home('/u/bob/following'), idle, ada)).toEqual({ k: 'home', side: 'theirs', handle: 'bob' });
  });

  it('at a real game on your page, signed in: the one being written, the one kept that it names, or all of them; on anyone else\'s, their page', () => {
    expect(view(home('/u/ada/real'), idle, ada)).toEqual({ k: 'home', side: 'real', game: null });
    expect(view(home('/u/ada/real/0a1b2c'), idle, ada)).toEqual({ k: 'home', side: 'real', game: '0a1b2c' });
    expect(view(home('/u/bob/real/0a1b2c'), idle, ada)).toEqual({ k: 'home', side: 'theirs', handle: 'bob' });
    expect(view(home('/u/ada/games'), idle, ada)).toEqual({ k: 'home', side: 'games' });
    expect(view(home('/u/bob/games'), idle, ada)).toEqual({ k: 'home', side: 'theirs', handle: 'bob' });
  });

  it("at someone's page, signed out: the way in; with no signing in at all, the form; and the pad loading until the server says which", () => {
    expect(view(home('/u/ada'), idle, nobody)).toEqual({ k: 'home', side: 'in' });
    expect(view(home('/u/ada'), idle, 'off')).toEqual({ k: 'home', side: 'form' });
    expect(view(home('/u/ada'), idle, 'unknown')).toEqual({ k: 'home', side: 'wait' });
  });

  it('the real game being written is up before the server says who is signed in, for whoever was last; nothing else of theirs is', () => {
    expect(view(home('/u/ada/real'), idle, 'unknown', true)).toEqual({ k: 'home', side: 'real', game: null });
    expect(view(home('/u/ada/real'), idle, 'unknown')).toEqual({ k: 'home', side: 'wait' });
    expect(view(home('/u/ada/real/0a1b2c'), idle, 'unknown', true)).toEqual({ k: 'home', side: 'wait' });
    expect(view(home('/u/ada/real'), idle, nobody, true)).toEqual({ k: 'home', side: 'in' });
  });

  it('with no server to ask, a page is no one\'s: the form', () => {
    expect(view(home('/u/ada'), { ...idle, offline: true }, 'unknown')).toEqual({ k: 'home', side: 'form' });
    expect(view(home('/u/ada'), { ...idle, offline: true }, 'off')).toEqual({ k: 'home', side: 'form' });
  });

  it('at the way in: the way in for nobody signed in, the form once there is no way in, and the pad loading until the server says which', () => {
    const wayIn = { path: '/', wayIn: true };
    expect(view(wayIn, idle, nobody)).toEqual({ k: 'home', side: 'in' });
    expect(view(wayIn, idle, 'off')).toEqual({ k: 'home', side: 'form' });
    expect(view(wayIn, idle, ada)).toEqual({ k: 'home', side: 'form' });
    expect(view(wayIn, idle, 'unknown')).toEqual({ k: 'home', side: 'wait' });
  });
});
