// One's own profile, end to end against a real server, signed in with Google played by a fake `fetch`.
import { AS_HEADER } from '../shared/paths';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLAIN_LOOK } from '../shared/protocol';
import { DRAWN_HANDLE_LENGTH, firstName, giveHandle, HANDLE_ALPHABET, handleFrom, handlesFor, NAMED_TRIES, RESERVED_HANDLES } from './accounts';
import { openDb } from './db';
import { sweepAccounts } from './forget';
import { startServer, type NertzServer } from './index';
import type { RealRounds } from '../shared/types';
import { openRounds } from './rounds';
import { ACCOUNTS, ADA, BOB, Browser, Client, fakeGoogle, rows as allRows, type Googler } from './testkit';

/** A handle as one is drawn: `k3f9x2`. */
const DRAWN = new RegExp(`^[${HANDLE_ALPHABET}]{${DRAWN_HANDLE_LENGTH}}$`);

describe('profile', () => {
  let server: NertzServer;
  let dir: string;
  const file = (): string => join(dir, 'nertz.db');
  const rows = (table: string): Record<string, unknown>[] => allRows(file(), table);
  const start = async (more: { listAfterMs?: number } = {}): Promise<void> => void (server = await startServer({ port: 0, dist: '/nonexistent', data: file(), accounts: ACCOUNTS, ...more }));
  /** Writes to the database from beside the server, as nothing in the game would. */
  const write = (sql: string, ...args: (string | number | null)[]): void => {
    const db = new DatabaseSync(file());
    try {
      db.prepare(sql).run(...args);
    } finally {
      db.close();
    }
  };
  const signedIn = async (who = ADA): Promise<Browser> => {
    const browser = new Browser(server.port);
    await browser.signIn(who);
    return browser;
  };
  const profile = async (browser: Browser): Promise<unknown> => (await browser.ask('/profile')).json();

  beforeEach(async () => {
    fakeGoogle();
    dir = mkdtempSync(join(tmpdir(), 'nertz-profile-'));
    await start();
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts from the first name Google gives, with Google picture', async () => {
    const ada = await signedIn(ADA);
    const id = (rows('user')[0] as { id: string }).id;
    const { handle } = (await profile(ada)) as { handle: string };
    expect(await profile(ada)).toEqual({ id, session: expect.any(String), email: ADA.email, name: 'Ada', picture: null, handle: 'ada', private: false, beacon: 'off', gap: 0 });
    expect(handle).not.toBe(id); // (where their page is: their name's, never who they are signed in as)
    expect(rows('profile')).toEqual([{ account: id, name: 'Ada', picture: null, handle: 'ada', private: 0, handle_chosen: 0, google_picture: 1, deck_style: null, beacon: 'off', ping_gap: 0 }]);
    expect(firstName('  Grace  Brewster Hopper')).toBe('Grace');
    expect(firstName('   ')).toBeNull();
  });

  it('is nobody for nobody signed in', async () => {
    const asked = await new Browser(server.port).ask('/profile');
    expect(asked.status).toBe(200); // (who is signed in is answered, not refused: a guest's console stays clear)
    expect(await asked.json()).not.toHaveProperty('id');
    expect((await new Browser(server.port).ask('/profile', { name: 'Eve' }, { method: 'PUT' })).status).toBe(401);
  });

  it('takes a new name, cleaned, and keeps it through signing in again', async () => {
    const ada = await signedIn(ADA);
    const res = await ada.ask('/profile', { name: '  Countess \n of   Lovelace and more ' }, { method: 'PUT' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: 'Countess of Lovelace' });
    expect(await profile(ada)).toMatchObject({ name: 'Countess of Lovelace' });
    // Google says who signed in, not who they are at the table.
    expect(await profile(await signedIn(ADA))).toMatchObject({ name: 'Countess of Lovelace' });
    expect(rows('user')).toMatchObject([{ name: 'Ada Lovelace' }]);
  });

  it('makes your page private, and anyone\'s signed in again; kept through signing in again, the name left as it was', async () => {
    const ada = await signedIn(ADA);
    const on = await ada.ask('/profile', { private: true }, { method: 'PUT' });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ name: 'Ada', private: true });
    expect(await profile(await signedIn(ADA))).toMatchObject({ name: 'Ada', private: true });
    expect(rows('profile')).toMatchObject([{ private: 1 }]);
    // Both at once, or either alone.
    expect(await (await ada.ask('/profile', { name: 'Countess', private: false }, { method: 'PUT' })).json()).toMatchObject({ name: 'Countess', private: false });
    expect(await profile(ada)).toMatchObject({ name: 'Countess', private: false });
    // Nothing that is not a yes or a no, nothing at all, and nothing from another site; and a bad half spoils the whole.
    for (const said of [{ private: 'yes' }, { private: 1 }, { private: null }, {}, { name: 'Ada', private: 'no' }, { name: '', private: true }])
      expect((await ada.ask('/profile', said, { method: 'PUT' })).status).toBe(400);
    expect((await ada.ask('/profile', { private: true }, { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
    expect((await new Browser(server.port).ask('/profile', { private: true }, { method: 'PUT' })).status).toBe(401);
    expect(await profile(ada)).toMatchObject({ name: 'Countess', private: false });
  });

  it('keeps your deck style, wherever you sign in, and says it to nobody else; it goes with the account', async () => {
    const ada = await signedIn(ADA);
    const bob = await signedIn(BOB);
    const choose = (deckStyle: unknown): Promise<Response> => ada.ask('/profile', { deckStyle }, { method: 'PUT' });
    expect(await profile(ada)).not.toHaveProperty('deckStyle'); // (none chosen yet)
    const own = { look: { deck: 'pixel', night: true, backs: { k: 'own', back: 'damask' }, bare: true, colour: 4 }, fourColour: true };
    const res = await choose(own);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: 'Ada', deckStyle: own });
    expect(await profile(await signedIn(ADA))).toMatchObject({ deckStyle: own });
    // The whole of it each time: a lot (never said as drawn), and no colour, in place of what was there.
    expect((await choose({ look: { ...PLAIN_LOOK, backs: { k: 'lot', lot: 'all', drawn: 'damask' } }, fourColour: false })).status).toBe(200);
    const lot = { look: { ...PLAIN_LOOK, backs: { k: 'lot', lot: 'all', drawn: null } }, fourColour: false };
    expect(((await profile(ada)) as { deckStyle: unknown }).deckStyle).toEqual(lot);
    // The nertz pile on the left with it, kept only as a plain yes: no word of it is off, and so is anything else.
    const left = { ...own, look: { ...own.look, nertzLeft: true } };
    expect((await choose(left)).status).toBe(200);
    expect(((await profile(await signedIn(ADA))) as { deckStyle: unknown }).deckStyle).toEqual(left);
    for (const nertzLeft of [false, 'true', 1]) {
      expect((await choose({ ...own, look: { ...own.look, nertzLeft } })).status).toBe(200);
      expect(((await profile(ada)) as { deckStyle: unknown }).deckStyle).toEqual(own);
    }
    expect((await choose(lot)).status).toBe(200);
    // Nothing that is not all of it, and good; and a bad one spoils the whole.
    for (const bad of [null, 'damask', {}, own.look, { look: own.look }, { ...own, fourColour: 1 }, ...[{ deck: 'nope' }, { night: undefined }, { backs: { k: 'own', back: 'nope' } }, { backs: { k: 'lot', lot: 'nope' } }, { bare: 'no' }, { colour: 10 }, { colour: null }].map((part) => ({ ...own, look: { ...own.look, ...part } }))]) expect((await choose(bad)).status).toBe(400);
    expect((await ada.ask('/profile', { name: 'Countess', deckStyle: {} }, { method: 'PUT' })).status).toBe(400);
    expect(await profile(ada)).toMatchObject({ name: 'Ada', deckStyle: lot });
    // Nobody else's, nor anyone else's to see; nor saved to whoever is signed in now by a window that takes them for someone else.
    const { id } = (await profile(ada)) as { id: string };
    expect((await bob.ask('/profile', { deckStyle: own, id }, { method: 'PUT' })).status).toBe(401);
    expect((await ada.ask('/profile', { deckStyle: lot, id }, { method: 'PUT' })).status).toBe(200);
    expect(await profile(bob)).not.toHaveProperty('deckStyle');
    await bob.ask('/profile/people/ada', undefined, { method: 'PUT' });
    for (const path of ['/stats/ada', '/profile/people']) expect(await (await bob.ask(path)).text()).not.toContain('deckStyle');
    expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    expect(await profile(await signedIn(ADA))).not.toHaveProperty('deckStyle');
  });

  it('a deck style kept that does not read is none chosen, and no bar to signing in', async () => {
    const ada = await signedIn(ADA);
    write("update profile set deck_style = '{nope'");
    expect(await profile(ada)).toMatchObject({ name: 'Ada' });
    expect(await profile(ada)).not.toHaveProperty('deckStyle');
  });

  // SMI-711: a round or a real game still arriving as its account was deleted was kept, with its name and its id, for good.
  it('what is still arriving as the account goes is not kept', async () => {
    const hand = (seat: number, name: string, bot: string | null) => ({ seat, player: seat, name, bot, out: null, played: 6, nertzLeft: 2, delta: 2 });
    const late: [string, (id: string) => object][] = [
      ['/real', () => ({ draft: 'ab'.repeat(12), players: [{ name: 'Ada', handle: 'ada' }, { name: 'Guest' }], rounds: [[1, 2]], finished: false })],
      ['/stats', (id) => ({ account: id, id: 'ab'.repeat(12), at: Date.now(), round: { code: 'TEST', game: 'g', number: 1, ms: 60_000, hands: [hand(0, 'Ada', null), hand(1, 'Bo', 'slow')], snipes: [], end: { by: 'vote', voters: 1 } } })],
    ];
    for (const [path, what] of late) {
      const ada = await signedIn(ADA);
      const body = JSON.stringify(what(((await profile(ada)) as { id: string }).id));
      const asked = request({ host: 'localhost', port: server.port, path, method: 'POST', headers: { origin: ACCOUNTS.url, cookie: ada.cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
      const status = new Promise<number | undefined>((resolve, reject) => asked.on('response', (res) => (res.resume(), resolve(res.statusCode))).on('error', reject));
      // (Who it is from has been asked by the time another request is answered, sent after it.)
      await new Promise<void>((sent) => void asked.write(body.slice(0, 10), () => sent()));
      for (let i = 0; i < 3; i++) await profile(ada);
      expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
      asked.end(body.slice(10));
      expect([path, await status]).toEqual([path, 401]);
    }
    for (const table of ['real_game', 'real_player', 'hand', 'offline_sitting']) expect([table, rows(table)]).toEqual([table, []]);
  });

  it('takes a back there is no longer for none', async () => {
    const ada = await signedIn(ADA);
    write("update profile set deck_style = ?", JSON.stringify({ look: { ...PLAIN_LOOK, backs: { k: 'own', back: 'long gone' } }, fourColour: false }));
    expect(await profile(ada)).toMatchObject({ name: 'Ada' });
    expect(await profile(ada)).not.toHaveProperty('deckStyle');
  });

  describe('handle', () => {
    const handleOf = async (browser: Browser): Promise<string> => ((await profile(browser)) as { handle: string }).handle;
    const claim = (browser: Browser, handle: unknown): Promise<Response> => browser.ask('/profile', { handle }, { method: 'PUT' });
    const page = async (browser: Browser, handle: string): Promise<number> => (await browser.ask(`/stats/${handle}`)).status;

    it('is yours to choose: kept in lower case, the old one free and leading nowhere', async () => {
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      const drawn = await handleOf(ada);
      const res = await claim(ada, 'Ada-Lovelace');
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ name: 'Ada', handle: 'ada-lovelace' });
      expect(await handleOf(await signedIn(ADA))).toBe('ada-lovelace');
      expect(rows('profile').map((p) => p.handle)).toContain('ada-lovelace');
      expect(await page(bob, 'ada-lovelace')).toBe(200);
      expect(await page(bob, 'ADA-Lovelace')).toBe(200); // (an address in any case)
      expect(await page(bob, drawn)).toBe(404);
      // The old one is anyone's now; one's own again is no change; and with the name, both or neither.
      expect((await claim(bob, drawn)).status).toBe(200);
      expect(await page(ada, drawn)).toBe(200);
      expect((await claim(ada, 'ada-lovelace')).status).toBe(200);
      expect(await (await ada.ask('/profile', { name: 'Countess', handle: 'countess' }, { method: 'PUT' })).json()).toMatchObject({ name: 'Countess', handle: 'countess' });
    });

    it('is 3 to 20 letters and digits, with single hyphens between them', async () => {
      const ada = await signedIn(ADA);
      for (const ok of ['abc', 'a-b', '20-chars-is-the-most', 'k3f9x2', '1a868b3c47fd956d', 'x-1-y-2']) expect((await claim(ada, ok)).status).toBe(200);
      for (const bad of ['ab', 'twenty-one-chars-long', '-abc', 'abc-', 'a--b', 'a b', 'a_b', 'ä-b', 'a.b', '', 12345, null, 'abc/def'])
        expect((await claim(ada, bad)).status).toBe(400);
      expect(await handleOf(ada)).toBe('x-1-y-2');
      // A bad handle spoils the whole: the name with it is not changed.
      expect((await ada.ask('/profile', { name: 'Countess', handle: 'a' }, { method: 'PUT' })).status).toBe(400);
      expect(await profile(ada)).toMatchObject({ name: 'Ada', handle: 'x-1-y-2' });
    });

    it('is not one someone else has, nor one the site keeps for itself: 409, and nothing changed', async () => {
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      expect((await claim(bob, 'bob')).status).toBe(200);
      const had = await handleOf(ada);
      expect((await claim(ada, 'bob')).status).toBe(409);
      expect((await claim(ada, 'BOB')).status).toBe(409);
      for (const kept of ['admin', 'api', 'nertz', 'settings', 'help', 'support', 'about', 'privacy', 'null', 'undefined', 'Admin']) expect((await claim(ada, kept)).status).toBe(409);
      expect((await ada.ask('/profile', { name: 'Countess', handle: 'bob' }, { method: 'PUT' })).status).toBe(409);
      expect(await profile(ada)).toMatchObject({ name: 'Ada', handle: had });
      expect(RESERVED_HANDLES.has('k3f9x2')).toBe(false);
    });

    it('keeps a private page hidden from anyone else, by the handle it had and the one it has', async () => {
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      const drawn = await handleOf(bob);
      await bob.ask('/profile', { private: true }, { method: 'PUT' });
      expect(await page(ada, drawn)).toBe(404);
      expect((await claim(bob, 'bob')).status).toBe(200);
      expect(await page(ada, 'bob')).toBe(404);
      expect(await page(ada, drawn)).toBe(404);
      expect(await page(bob, 'bob')).toBe(200); // (still its own)
    });

    it('is the next one on a clash with one someone has: the next count, or drawn again', () => {
      const db = openDb(':memory:');
      const made = db.prepare('insert into profile (account, handle) values (?, ?)');
      const of = (account: string): unknown => (db.prepare('select handle from profile where account = ?').get(account) as { handle: string }).handle;
      made.run('a', 'k3f9x2');
      const draws = ['k3f9x2', 'k3f9x2', 'm4p7q8'];
      giveHandle((handle) => made.run('b', handle), handlesFor(null, () => draws.shift()!));
      expect(of('b')).toBe('m4p7q8');
      made.run('c', 'ada');
      made.run('d', 'ada-2');
      giveHandle((handle) => made.run('e', handle), handlesFor('Ada'));
      expect(of('e')).toBe('ada-3');
      expect(() => giveHandle((handle) => made.run('f', handle), handlesFor(null, () => 'k3f9x2'))).toThrow(/UNIQUE/); // (not for ever)
      expect(() => giveHandle(() => made.run('a', 'zzzzzz'), handlesFor('Zed'))).toThrow(/UNIQUE/); // (nor for anything else)
      db.close();
    });

    it('is made from the name: lower case, accents dropped, anything else one hyphen, cut to twenty', () => {
      expect(handleFrom('Ada')).toBe('ada');
      expect(handleFrom('  Zoë  ')).toBe('zoe');
      expect(handleFrom('José María')).toBe('jose-maria');
      expect(handleFrom("D'Arcy O'Neil")).toBe('d-arcy-o-neil');
      expect(handleFrom('Ünïcödé--Fan!!')).toBe('unicode-fan');
      expect(handleFrom('Anastasia Romanova The Second')).toBe('anastasia-romanova-t'); // (twenty)
      expect(handleFrom('Anastasia Romanovas Cat')).toBe('anastasia-romanovas'); // (no hyphen left at the end)
      expect(handleFrom('R2-D2')).toBe('r2-d2');
      for (const none of ['李', '🃏', '---', '']) expect(handleFrom(none)).toBeNull();
      /** The first `n` handles tried for `name` (there is no end to them). */
      const first = (name: string | null, n: number): string[] => {
        const tried: string[] = [];
        for (const handle of handlesFor(name, () => 'drawn1')) if (tried.push(handle) >= n) break;
        return tried;
      };
      expect(first('Ada', 3)).toEqual(['ada', 'ada-2', 'ada-3']);
      expect(first('Anastasia Romanova The Second', 2)).toEqual(['anastasia-romanova-t', 'anastasia-romanova-2']);
      expect(first('Al', 2)).toEqual(['al', 'al-2']); // (`al` is too short to be one: `giveHandle` passes it by)
      expect(first('李', 2)).toEqual(['drawn1', 'drawn1']);
      expect(first(null, 1)).toEqual(['drawn1']);
      expect(first('Ada', NAMED_TRIES + 1).slice(-2)).toEqual([`ada-${NAMED_TRIES}`, 'drawn1']);
      expect(HANDLE_ALPHABET).not.toMatch(/[01ilo]/); // (nothing drawn easily taken for something else)
    });

    it('is made from the name Google gives: the next count on a clash, never one the site keeps, drawn for a name with nothing to make one', async () => {
      const people: Googler[] = [ADA, { sub: 'g-2', email: 'ada2@example.com', name: 'Ada King' }, { sub: 'g-3', email: 'adm@example.com', name: 'Admin Person' }, { sub: 'g-4', email: 'al@example.com', name: 'Al' }, { sub: 'g-5', email: 'zoe@example.com', name: 'Zoë Q' }, { sub: 'g-6', email: 'li@example.com', name: '李' }];
      fakeGoogle(people);
      const handles: string[] = [];
      for (const who of people) handles.push(await handleOf(await signedIn(who)));
      expect(handles.slice(0, 5)).toEqual(['ada', 'ada-2', 'admin-2', 'al-2', 'zoe']);
      expect(handles[5]).toMatch(DRAWN);
      expect(rows('profile').every((p) => p.handle_chosen === 0)).toBe(true);
      // And it stays where it was made as the name changes.
      const ada = await signedIn(ADA);
      expect(await (await ada.ask('/profile', { name: 'Countess' }, { method: 'PUT' })).json()).toMatchObject({ name: 'Countess', handle: 'ada' });
    });

    it('chosen, is theirs for good: marked so, and never made for them again', async () => {
      const ada = await signedIn(ADA);
      expect((await claim(ada, 'lovelace')).status).toBe(200);
      expect(rows('profile')).toMatchObject([{ handle: 'lovelace', handle_chosen: 1 }]);
      write('update profile set name = null'); // (as if it had none yet: still not made afresh, once chosen)
      expect(await (await ada.ask('/profile', { name: 'Ada' }, { method: 'PUT' })).json()).toMatchObject({ name: 'Ada', handle: 'lovelace' });
      expect(rows('profile')).toMatchObject([{ handle: 'lovelace', handle_chosen: 1 }]);
    });

    it('still leads to pages whose handles were drawn the old way, as sixteen hex digits', async () => {
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      write("update profile set handle = '1a868b3c47fd956d' where account = (select id from \"user\" where email = ?)", BOB.email);
      expect(await page(ada, '1a868b3c47fd956d')).toBe(200);
      expect(await handleOf(bob)).toBe('1a868b3c47fd956d');
    });
  });

  it('takes no empty name, nor one from another site', async () => {
    const ada = await signedIn(ADA);
    expect((await ada.ask('/profile', { name: ' \n ' }, { method: 'PUT' })).status).toBe(400);
    expect((await ada.ask('/profile', { name: 42 }, { method: 'PUT' })).status).toBe(400);
    expect((await ada.ask('/profile', { name: 'Pwned' }, { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.ask('/profile', undefined, { method: 'DELETE', origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.ask('/profile', { name: 'x'.repeat(5000) }, { method: 'PUT' })).status).toBe(413);
    expect(await profile(ada)).toMatchObject({ name: 'Ada' });
  });

  it('takes a change sent with no size said (as over HTTP/2, or chunked through a proxy), and still not too much of one', async () => {
    const ada = await signedIn(ADA);
    const { id } = (await profile(ada)) as { id: string };
    const unsized = (said: object): Promise<Response | null> =>
      fetch(`http://localhost:${server.port}/profile`, { method: 'PUT', headers: { cookie: ada.cookie, origin: ACCOUNTS.url, [AS_HEADER]: id, 'content-type': 'application/json' }, body: new Blob([JSON.stringify(said)]).stream(), duplex: 'half' } as RequestInit).catch(() => null);
    expect((await unsized({ handle: 'lovelace' }))?.status).toBe(200);
    expect(await profile(ada)).toMatchObject({ handle: 'lovelace' });
    const tooMuch = await unsized({ name: 'x'.repeat(5000) }); // (refused as it comes: the asking may fail rather than read the 413)
    expect(tooMuch === null || tooMuch.status === 413).toBe(true);
    expect(await profile(ada)).toMatchObject({ name: 'Ada' });
  });

  it('goes with the account, which takes everything kept as theirs, and leaves the rounds they played whole and nobody’s', async () => {
    const ada = await signedIn(ADA);
    const bob = await signedIn(BOB);
    const [a, b] = rows('user').map((u) => u.id as string);
    write("insert into round (id, created_at, game, code, number, ending, ms) values (1, 0, 'g', 'ABCD', 1, 'nertz', 1000)");
    for (const [seat, account] of [
      [0, a!],
      [1, b!],
    ] as const)
      write('insert into hand (round, seat, player, name, account, played, nertz_left, delta, nertz) values (1, ?, ?, ?, ?, 0, 0, 5, 0)', seat, seat, seat ? 'Bob' : 'Ada', account);
    write("insert into report (id, created_at, status, kind, text, name, account) values ('r1', 0, 'passed on', 'bug', 'hi', 'Ada', ?)", a!);

    const gone = await ada.ask('/profile', undefined, { method: 'DELETE' });
    expect(gone.status).toBe(204);
    expect(await (await ada.ask('/profile')).json()).toEqual({ ways: ['google', 'email', 'password'] }); // (the cookie is nobody's)
    expect(await (await ada.ask('/profile')).json()).not.toHaveProperty('id');
    expect(rows('user').map((u) => u.id)).toEqual([b]);
    expect(rows('profile').map((p) => p.account)).toEqual([b]);
    expect(rows('account').map((x) => x.userId)).toEqual([b]);
    expect(rows('session').map((x) => x.userId)).toEqual([b]);
    expect(rows('hand').map((h) => [h.name, h.account])).toEqual([
      ['', null],
      ['Bob', b],
    ]);
    expect(rows('report').map((r) => [r.name, r.account])).toEqual([[null, null]]);
    expect(await profile(bob)).toMatchObject({ name: 'Bob' });

    // Signing in with Google again is someone new.
    const again = await signedIn(ADA);
    expect(await profile(again)).toMatchObject({ name: 'Ada' });
    expect(rows('user')).toHaveLength(2);
  });

  it('covers every table and column that can name an account when one goes', () => {
    // Give the text that isn't an account a value of its own. Try a deleted account everywhere else,
    // one column at a time (either end of a follow, for one). A new column gets tried too, whatever its name.
    const sample: Record<string, Record<string, string | number | null>> = {
      user: { id: 'u', name: 'Ada', email: 'a@example.org', image: null },
      profile: { account: 'u', name: 'Ada', picture: null, handle: 'ada', deck_style: null, beacon: 'off' },
      session: { id: 's', token: 't', ipAddress: null, userAgent: null },
      account: { id: 'a', accountId: '1', providerId: 'google', accessToken: null, refreshToken: null, idToken: null, scope: null, password: null },
      verification: { id: 'v', identifier: 'a@example.org', value: '123456' },
      follow: {},
      device: { endpoint: 'here', p256dh: 'key', auth: 'auth', session: 's' },
      offline_sitting: { game: 'g', id: 's' },
      round: { game: 'g', code: 'ABCD', ending: 'jam', offline: null },
      hand: { name: 'Ada', bot: null, out: null },
      snipe: { card: 'AS', of_seat: 1 },
      round_log: { header: '{"seats":[{"account":"gone"}]}', events: '[]' },
      room: { code: 'ABCD', kept: '{}' }, // Room.restored checks the players as the table comes back.
      real_game: { id: 'g', draft: 'd', finished_at: 1, rev: 'r' },
      real_player: { game: 'g', name: 'Ada', id: 'p' },
      real_left: { game: 'g' },
      real_gone: { draft: 'd' },
      real_score: { game: 'g' },
      report: { id: 'r', status: 'kept', sent: null, kind: null, text: 'hi', name: 'Ada', room: null, context: null, title: null, issue: null, issue_id: null, post: null, setup: null },
    };
    const db = new DatabaseSync(file());
    try {
      db.exec('pragma foreign_keys = off');
      const tables = db.prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%'").all();
      for (const { name } of tables) {
        const table = String(name);
        const row = sample[table] ?? {};
        const columns = db.prepare('select name, type from pragma_table_info(?)').all(table) as { name: string; type: string }[];
        const probes = columns.filter((c) => c.type.toLowerCase() === 'text' && !Object.hasOwn(row, c.name));
        // A table with no place for an account still needs an example, and the log has one inside its JSON.
        if (!probes.length) expect(sample, table).toHaveProperty(table);
        for (const probe of probes.length ? probes : [null]) {
          db.exec("insert or ignore into profile (account) values ('here')");
          const values = columns.map((c) => {
            if (c === probe) return 'gone';
            if (Object.hasOwn(row, c.name)) return row[c.name]!;
            return c.type.toLowerCase() === 'text' ? 'here' : 0;
          });
          db.prepare(`insert into "${table}" values (${values.map(() => '?').join(',')})`).run(...values);
          sweepAccounts(db);
          const left = db.prepare(`select * from "${table}"`).all();
          expect.soft(JSON.stringify(left), probe ? `${table}.${probe.name}` : table).not.toContain('gone');
          db.exec(`delete from "${table}"`);
        }
      }
    } finally {
      db.close();
    }
  });

  it('freezes inherited bells at their effective value and starts new follows with the bell on', () => {
    const path = join(dir, 'inherited.db');
    const old = openDb(path);
    const version = Number(old.prepare('pragma user_version').get()!.user_version);
    old.exec(`
      alter table profile drop column ping_gap;
      alter table profile add column beacon_all integer not null default 1;
      alter table follow drop column bell;
      alter table follow add column bell integer;
      insert into profile(account, beacon_all) values ('ada', 1), ('bob', 0);
      insert into follow values ('ada', 'a', null), ('ada', 'b', 0), ('bob', 'a', null), ('bob', 'b', 1);
      pragma user_version = ${version - 2};
    `);
    old.close();
    const db = openDb(path);
    try {
      db.exec("insert into follow(account, followed) values ('bob', 'c')");
      const bells = db.prepare('select bell from follow order by account, followed').all();
      expect(bells.map((r) => r.bell)).toEqual([1, 0, 0, 1, 1]);
      expect(() => db.exec('update follow set bell = null')).toThrow();
    } finally {
      db.close();
    }
  });

  it('can still migrate and clear the sign-ins of an account deleted by hand', async () => {
    await signedIn(ADA);
    await server.close();
    const db = new DatabaseSync(file());
    db.exec(`
      pragma foreign_keys = off;
      delete from profile;
      delete from "user";
      drop view real_hand;
      drop table real_left;
      drop table real_gone;
      drop table real_score;
      drop table real_player;
      drop table real_game;
      drop table device;
      alter table follow drop column bell;
      drop index follow_followed;
      alter table profile drop column beacon;
      alter table profile drop column ping_gap;
      alter table profile drop column deck_style;
      pragma user_version = 21;
    `);
    expect(db.prepare('pragma foreign_key_check').all()).toHaveLength(2);
    db.close();
    expect(rows('session')).toHaveLength(1);
    expect(rows('account')).toHaveLength(1);
    await start();
    expect(server.accounts).toBe(true);
    expect(rows('session')).toEqual([]);
    expect(rows('account')).toEqual([]);
  });

  it('rolls back a migration that breaks a reference even if another was broken already', async () => {
    const path = join(dir, 'old.db');
    const db = openDb(path);
    // Before migration 28. It writes to real_game. Make that write mend one score and orphan another.
    db.exec(`
      pragma foreign_keys = off;
      drop view real_hand;
      create view real_hand as select * from real_score;
      drop index real_game_writing;
      alter table real_game drop column finished_at;
      drop table real_left;
      drop table real_gone;
      drop index real_player_id;
      alter table real_player drop column id;
      alter table real_game drop column rev;
      alter table profile drop column ping_gap;
      pragma user_version = 27;
      insert into real_game values ('g', 1, null, 'd');
      insert into real_player values ('g', 0, 'Ann', null);
      insert into real_score values ('g', 1, 0, 3), ('g', 1, 1, 5);
      create trigger moved after update on real_game begin update real_player set seat = 1; end;
    `);
    db.close();
    expect(() => openDb(path).close()).toThrow(/migration 28.*real_score/);
    expect(allRows(path, 'real_player')).toMatchObject([{ seat: 0 }]);
  });

  it('logs each failure tidying up and keeps both the database and sign-in', async () => {
    await server.close();
    write("insert into round (id, created_at, game, code, number, ending, ms) values (1, 0, 'g', 'ABCD', 1, 'jam', 1000)");
    write("insert into round_log values (1, 'broken', '[]')");
    writeFileSync(join(dir, 'originals'), 'no directory');
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await start();
      expect(server.kept).toBe(true);
      expect(server.accounts).toBe(true);
      expect(said).toHaveBeenCalledWith('error in forgetting deleted accounts', expect.anything());
      expect(said).toHaveBeenCalledWith('error in tidying pictures', expect.anything());
    } finally {
      said.mockRestore();
    }
  });

  it('leaves accounts and pictures alone on a database newer than this server', async () => {
    await server.close();
    write("insert into device values ('old', 'ada', 'key', 'auth', 1, null)");
    write('pragma user_version = 9999');
    mkdirSync(join(dir, 'originals'));
    const picture = join(dir, 'originals', '0123456789abcdef.webp');
    writeFileSync(picture, 'original');
    await start();
    expect(server.kept).toBe(true);
    server.sweep(); // (nor later, as signings in run out)
    expect(rows('device')).toHaveLength(1);
    expect(existsSync(picture)).toBe(true);
  });

  it('at every start finishes forgetting accounts deleted by a server that knew less of them', async () => {
    await server.close();
    const db = openDb(file());
    db.exec(`
      insert into profile (account, name) values ('bob', 'Bob');
      insert into follow (account, followed) values ('ada', 'bob'), ('bob', 'cy');
      insert into device values ('old', 'dee', 'key', 'auth', 1, null), ('here', 'bob', 'key', 'auth', 2, null);
      insert into offline_sitting values ('eve', 'old', 'abc');
      insert into report (id, created_at, status, name, account, admin, text) values ('r', 1, 'passed on', 'Flo', 'flo', 1, 'hi');
      insert into round (id, created_at, game, code, number, ending, ms) values (1, 0, 'g', 'ABCD', 1, 'jam', 1000);
      insert into hand (round, seat, player, name, account, played, nertz_left, delta, nertz) values (1, 0, 1, 'Gil', 'gil', 0, 0, 5, 0);
      insert into round_log values (1, '{"seats":[{"account":"hal"},{"account":"bob"}]}', '[]');
    `);
    const rounds = openRounds(db);
    const players = [{ name: 'Ada', account: 'ada' }, { name: 'Bob', account: 'bob' }, { name: 'Guest', account: null }];
    const keep = (draft: string, scores: RealRounds, finished: boolean) =>
      rounds.saveReal('ada', { draft, was: null, rev: draft, players: players.map((p, i) => ({ id: `c${i}`, name: p.name, who: p.account })), rounds: scores, finished }, (who) => ({ account: who }));
    keep('done', [[5, 9, 0]], true);
    keep('writing', [[1, 2, 3]], false);
    db.exec("insert into real_gone values ('ada', 'old'); insert into real_left select id, 'ida' from real_game where draft = 'done'");
    db.close();
    await start();
    expect(rows('real_game')).toMatchObject([{ logged_by: null, draft: 'done' }]);
    expect(rows('real_game')[0]!.rev).not.toBe('done'); // (nothing made from it with her in it is written over it)
    expect([rows('real_left'), rows('real_gone')]).toEqual([[], []]);
    expect(rows('real_player')).toMatchObject([{ name: '', account: null }, { name: 'Bob', account: 'bob' }, { name: 'Guest', account: null }]);
    expect(rows('real_score')).toHaveLength(3);
    expect(rows('device')).toMatchObject([{ endpoint: 'here' }]);
    expect(rows('follow')).toEqual([]);
    expect(rows('offline_sitting')).toEqual([]);
    expect(rows('report')).toMatchObject([{ name: null, account: null, admin: 0 }]);
    expect(rows('hand')).toMatchObject([{ name: '', account: null }]);
    expect(JSON.parse(rows('round_log')[0]!.header as string).seats).toEqual([{ account: null }, { account: 'bob' }]);

    // The last profile gone, too.
    await server.close();
    write('delete from profile');
    await start();
    expect(rows('device')).toEqual([]);
    expect(rows('real_player')[1]).toMatchObject({ name: '', account: null });
  });

  it('goes from a table it is at in what is kept of it, at once, and a table kept from before then comes back without it', async () => {
    const ada = await signedIn(ADA);
    const bob = await signedIn(BOB);
    const [a] = rows('user').map((u) => u.id as string);
    const at = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const by = await Client.open(server.port, at.code, 'Bob', undefined, true, bob.cookie);
    const kept = (): string => rows('room').map((r) => r.kept as string).join();
    server.update(); // (kept as the server goes down, Ada's account with it)
    const before = kept();
    expect(before).toContain(a);
    expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    expect(kept()).not.toContain(a);

    // A server that died before then had it kept as it was: the next brings it back as the account is now.
    await server.close();
    write('update room set kept = ? where code = ?', before, at.code);
    await start();
    expect(kept()).not.toContain(a);
    const again = await Client.open(server.port, at.code, 'Bob', by.token, false, bob.cookie);
    await vi.waitFor(() => expect(again.states.length).toBeGreaterThan(0));
    expect(again.last.room.players.find((p) => p.name === 'Ada')).not.toHaveProperty('handle');
    expect(again.last.room.players.find((p) => p.name === 'Bob')).toBeDefined();
    await again.close();
  });

  it('a table brought back while accounts are off keeps whose hands are whose, for a server with them on again', async () => {
    const ada = await signedIn(ADA);
    const at = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const account = rows('user')[0]!.id as string;
    const kept = (): string => rows('room').map((r) => r.kept as string).join();
    server.update();
    await server.close();
    server = await startServer({ port: 0, dist: '/nonexistent', data: file(), accounts: null });
    server.sweep();
    server.keep();
    expect(kept()).toContain(account);
    await server.close();
    await start();
    expect(server.rooms.get(at.code)!.kept().players[0]!.account?.id).toBe(account);
  });

  describe('picture', () => {
    const PICTURE = '/profile/picture';
    /** The files kept: each picture's square, and its original, by the same name. */
    const kept = (of: 'pictures' | 'originals' = 'pictures'): string[] => (existsSync(join(dir, of)) ? readdirSync(join(dir, of)) : []);
    /** A photo as a phone takes one: a JPEG, wider than tall, with where and on what it was taken. */
    const photo = (): Promise<Buffer> =>
      sharp({ create: { width: 600, height: 400, channels: 3, background: '#c33' } })
        .jpeg()
        .withExif({ IFD0: { Make: 'Phonemaker', Model: 'Pocket 9' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 44/1 0/1' } })
        .toBuffer();

    it('lets go of an original left by a server that only knew to remove the square', async () => {
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      await ada.ask(PICTURE, await photo(), { method: 'PUT' });
      const [old] = kept();
      await bob.ask(PICTURE, await photo(), { method: 'PUT' });
      await server.close();
      write("update profile set picture = null where handle = 'ada'");
      rmSync(join(dir, 'pictures', old!));
      await start();
      expect(kept()).toHaveLength(1);
      expect(kept('originals')).toEqual(kept());
    });

    it('is drawn afresh, small and square and with nothing of where it was taken, and served from here as only a picture', async () => {
      const ada = await signedIn(ADA);
      const sent = await photo();
      expect((await sharp(sent).metadata()).exif).toBeDefined();
      const res = await ada.ask(PICTURE, sent, { method: 'PUT' });
      expect(res.status).toBe(200);
      const { picture } = (await res.json()) as { picture: string };
      expect(picture).toMatch(/^\/pictures\/[0-9a-f]{16}\.webp$/);
      expect(await profile(ada)).toMatchObject({ picture });

      const got = await fetch(`http://localhost:${server.port}${picture}`);
      expect(got.status).toBe(200);
      expect(got.headers.get('content-type')).toBe('image/webp');
      expect(got.headers.get('x-content-type-options')).toBe('nosniff');
      const bytes = Buffer.from(await got.arrayBuffer());
      const meta = await sharp(bytes).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['webp', 128, 128]);
      expect(meta.exif).toBeUndefined();
      expect(bytes.includes('Phonemaker')).toBe(false);
      expect(kept()).toEqual([picture.slice('/pictures/'.length)]);
    });

    it('put up again is a new address, the old one gone; taken down, none, and Google’s is left', async () => {
      const ada = await signedIn(ADA);
      const first = ((await (await ada.ask(PICTURE, await photo(), { method: 'PUT' })).json()) as { picture: string }).picture;
      const second = ((await (await ada.ask(PICTURE, await photo(), { method: 'PUT' })).json()) as { picture: string }).picture;
      expect(second).not.toBe(first);
      expect((await fetch(`http://localhost:${server.port}${first}`)).status).toBe(404);
      expect(kept()).toHaveLength(1);
      expect(kept('originals')).toEqual(kept());
      const down = await ada.ask(PICTURE, undefined, { method: 'DELETE' });
      expect(await down.json()).toMatchObject({ picture: null });
      expect([...kept(), ...kept('originals')]).toEqual([]);
    });

    /** Red at the left and blue at the right, twice as wide as tall, with where it was taken. */
    const halves = (): Promise<Buffer> =>
      sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#f00' } })
        .composite([{ input: { create: { width: 1200, height: 1200, channels: 3, background: '#00f' } }, left: 1200, top: 0 }])
        .jpeg()
        .withExif({ IFD0: { Make: 'Phonemaker' } })
        .toBuffer();
    const put = async (browser: Browser, crop: string, sent: Buffer): Promise<string> => ((await (await browser.ask(`${PICTURE}?crop=${crop}`, sent, { method: 'PUT' })).json()) as { picture: string }).picture;
    const recut = (browser: Browser, of: string, crop: string): Promise<Response> => browser.ask(`${PICTURE}?of=${of}&crop=${crop}`, undefined, { method: 'PUT' });
    const another = async (browser: Browser, of: string, crop: string): Promise<string> => ((await (await recut(browser, of, crop)).json()) as { picture: string }).picture;
    /** Which of red and blue a square is (its middle). */
    const colour = async (picture: string): Promise<string> => {
      const { dominant } = await sharp(Buffer.from(await (await fetch(`http://localhost:${server.port}${picture}`)).arrayBuffer())).stats();
      return dominant.r > dominant.b ? 'red' : 'blue';
    };
    const original = async (browser: Browser): Promise<Buffer> => Buffer.from(await (await browser.ask(PICTURE)).arrayBuffer());

    it('keeps the original too, smaller and with nothing of where it was taken, for its owner alone', async () => {
      const ada = await signedIn(ADA);
      expect((await ada.ask(PICTURE)).status).toBe(404);
      const picture = await put(ada, '0,0,0.5', await halves());
      const got = await ada.ask(PICTURE);
      expect([got.status, got.headers.get('content-type'), got.headers.get('cache-control')]).toEqual([200, 'image/webp', 'private, no-store']);
      const bytes = Buffer.from(await got.arrayBuffer());
      const meta = await sharp(bytes).metadata();
      expect([meta.width, meta.height, meta.exif]).toEqual([1024, 512, undefined]);
      expect(bytes.includes('Phonemaker')).toBe(false);
      // Signed out, or someone else: not theirs. And at no address of the squares'.
      expect((await new Browser(server.port).ask(PICTURE)).status).toBe(401);
      expect((await (await signedIn(BOB)).ask(PICTURE)).status).toBe(404);
      const id = picture.slice('/pictures/'.length);
      expect((await fetch(`http://localhost:${server.port}/originals/${id}`)).status).toBe(404);
    });

    it('is cut again from its original, which stays as it was', async () => {
      const ada = await signedIn(ADA);
      const left = await put(ada, '0,0,1', await halves());
      expect(await colour(left)).toBe('red');
      const before = await original(ada);
      const right = await another(ada, left, '1,0,1');
      expect(right).not.toBe(left);
      expect(await colour(right)).toBe('blue');
      expect((await original(ada)).equals(before)).toBe(true);
      expect(kept()).toEqual([right.slice('/pictures/'.length)]);
      expect(kept('originals')).toEqual(kept());
      // Anywhere past its edges is held inside it; what is no square, or a square of nothing, is refused.
      const past = await another(ada, right, '9,9,9');
      expect(await colour(past)).toBe('blue');
      for (const bad of ['1,1', '0,0,0', 'a,b,c', '0,0,Infinity']) expect((await recut(ada, past, bad)).status).toBe(400);
      expect((await (await signedIn(BOB)).ask(`${PICTURE}?crop=0,0,1`, undefined, { method: 'PUT' })).status).toBe(400);
    });

    it('is not cut again once it has been changed for another, nor put back if it went while it was cut', async () => {
      const ada = await signedIn(ADA);
      const first = await put(ada, '0,0,1', await halves());
      const second = await put(ada, '1,0,1', await halves());
      expect((await recut(ada, first, '0,0,1')).status).toBe(409);
      expect(await profile(ada)).toMatchObject({ picture: second });
      // (Taken down just as the square is cut.)
      const toBuffer = sharp.prototype.toBuffer;
      const cutting = vi.spyOn(sharp.prototype, 'toBuffer').mockImplementationOnce(async function (this: unknown) {
        expect((await ada.ask(PICTURE, undefined, { method: 'DELETE' })).status).toBe(200);
        return toBuffer.call(this);
      });
      try {
        expect((await recut(ada, second, '0,0,1')).status).toBe(409);
      } finally {
        cutting.mockRestore();
      }
      expect(await profile(ada)).toMatchObject({ picture: null });
      expect([...kept(), ...kept('originals')]).toEqual([]);
    });

    it('put up before originals were kept is its own original', async () => {
      const ada = await signedIn(ADA);
      const picture = await put(ada, '0,0,1', await halves());
      rmSync(join(dir, 'originals'), { recursive: true });
      const square = await original(ada);
      expect((await sharp(square).metadata()).width).toBe(128);
      expect(await another(ada, picture, '0,0,0.5')).not.toBe(picture);
      expect((await original(ada)).equals(square)).toBe(true);
    });

    it('takes nothing that is not a picture, nor too much, nor from nobody or another site', async () => {
      const ada = await signedIn(ADA);
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
      const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).gif().toBuffer();
      expect((await ada.ask(PICTURE, svg, { method: 'PUT' })).status).toBe(400);
      expect((await ada.ask(PICTURE, gif, { method: 'PUT' })).status).toBe(400);
      expect((await ada.ask(PICTURE, Buffer.from('<html><script>alert(1)</script>'), { method: 'PUT' })).status).toBe(400);
      // Too much is refused by its stated size, unread: the answer may close the connection before the body is all sent,
      // so the asking can fail rather than read the 413. Either way it is refused.
      const tooMuch = await ada.ask(PICTURE, Buffer.alloc(2 << 20), { method: 'PUT' }).catch(() => null);
      expect(tooMuch === null || tooMuch.status === 413).toBe(true);
      expect((await ada.ask(PICTURE, await photo(), { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
      expect((await new Browser(server.port).ask(PICTURE, await photo(), { method: 'PUT' })).status).toBe(401);
      expect([...kept(), ...kept('originals')]).toEqual([]);
      expect(await profile(ada)).toMatchObject({ picture: null });
      expect((await fetch(`http://localhost:${server.port}/pictures/../nertz.db`)).status).toBe(404);
      expect((await fetch(`http://localhost:${server.port}/pictures/0123456789abcdef.webp`)).status).toBe(404);
    });

    // SMI-711: every one sent was read, and its original with it, before its turn: one account could fill the memory with them.
    it('is drawn one at a time for each account, and for so many accounts at once: the next is told to wait, with nothing of it read', async () => {
      const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
      const first = await put(ada, '0,0,1', await halves());
      const { id } = (await profile(ada)) as { id: string };
      /** A picture begun and never finished: what it is answered, if that does not wait for the rest. */
      const begun = (browser: Browser, at = PICTURE) => {
        const asked = request({ host: 'localhost', port: server.port, path: at, method: 'PUT', headers: { origin: ACCOUNTS.url, cookie: browser.cookie, [AS_HEADER]: id, 'content-type': 'application/octet-stream' } });
        const status = new Promise<number | undefined>((resolve) => asked.on('response', (res) => (res.resume(), resolve(res.statusCode))).on('error', () => resolve(undefined)));
        asked.write(Buffer.alloc(1024));
        return { status, end: () => void asked.destroy() };
      };
      const one = begun(ada);
      try {
        await vi.waitFor(async () => expect((await recut(ada, 'none', '0,0,0.5')).status).toBe(429)); // (a 409, until that one has come)
        expect((await recut(ada, first, '0,0,0.5')).status).toBe(429);
        expect(await begun(ada).status).toBe(429);
        expect(await profile(ada)).toMatchObject({ picture: first });
        expect(await colour(await put(bob, '1,0,1', await halves()))).toBe('blue'); // (nobody else waits for theirs)
      } finally {
        one.end();
      }
      // (That one let go, its account's next is taken.)
      await vi.waitFor(async () => expect((await recut(ada, first, '0,0,0.5')).status).toBe(200));
    });

    it('from nobody is refused before any of it is read', async () => {
      // A body begun and never finished, of no size said: were it read before whose it is was asked, no answer would come.
      const put = request({ host: 'localhost', port: server.port, path: PICTURE, method: 'PUT', headers: { origin: ACCOUNTS.url, 'content-type': 'application/octet-stream' } });
      const status = new Promise<number | undefined>((resolve, reject) => put.on('response', (res) => (res.resume(), resolve(res.statusCode))).on('error', reject));
      put.write(Buffer.alloc(1024));
      try {
        expect(await status).toBe(401);
      } finally {
        put.destroy();
      }
    });

    it('is not kept for an account gone while it was drawn', async () => {
      const ada = await signedIn(ADA);
      const sent = await photo();
      // (The account is deleted just as the picture is drawn.)
      const toBuffer = sharp.prototype.toBuffer;
      const drawing = vi.spyOn(sharp.prototype, 'toBuffer').mockImplementationOnce(async function (this: unknown) {
        expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
        return toBuffer.call(this);
      });
      try {
        expect((await ada.ask(PICTURE, sent, { method: 'PUT' })).status).toBe(401);
      } finally {
        drawing.mockRestore();
      }
      expect([...kept(), ...kept('originals')]).toEqual([]);
    });

    it('is not kept for someone who signed out while it was drawn', async () => {
      const ada = await signedIn(ADA);
      const sent = await photo();
      const toBuffer = sharp.prototype.toBuffer;
      const drawing = vi.spyOn(sharp.prototype, 'toBuffer').mockImplementationOnce(async function (this: unknown) {
        expect((await ada.ask('/profile/session', undefined, { method: 'DELETE' })).status).toBe(204);
        return toBuffer.call(this);
      });
      try {
        expect((await ada.ask(PICTURE, sent, { method: 'PUT' })).status).toBe(401);
      } finally {
        drawing.mockRestore();
      }
      expect([...kept(), ...kept('originals')]).toEqual([]);
    });

    it('goes with the account', async () => {
      const ada = await signedIn(ADA);
      await ada.ask(PICTURE, await photo(), { method: 'PUT' });
      expect(kept()).toHaveLength(1);
      expect(kept('originals')).toEqual(kept());
      expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
      expect([...kept(), ...kept('originals')]).toEqual([]);
    });

    // SMI-711: a window still showing Ada, in a browser where Bob has signed in since, deleted Bob's account.
    it('is asked for by a window that says whose it is: one that shows someone else is refused, and nothing is done to who is signed in', async () => {
      const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
      const [adas, bobs] = [await profile(ada), await profile(bob)] as { id: string }[];
      const as = adas!.id;
      expect((await bob.ask(PICTURE, await photo(), { method: 'PUT' })).status).toBe(200);
      const before = await profile(bob);
      const asks: [string, string, object?][] = [
        ['/profile', 'DELETE'],
        ['/profile', 'PUT', { name: 'Ada' }],
        [PICTURE, 'GET'],
        [PICTURE, 'PUT', await photo()],
        [PICTURE, 'DELETE'],
        ['/profile/people', 'GET'],
        ['/profile/people/ada', 'PUT'],
        ['/stats', 'GET'],
        ['/real', 'POST', { draft: 'ab'.repeat(12), players: [], rounds: [], finished: false }],
        ['/real/abc', 'DELETE'],
      ];
      for (const [path, method, body] of asks) expect([path, method, (await bob.ask(path, body, { method, as })).status]).toEqual([path, method, 401]);
      expect(await profile(bob)).toEqual(before);
      // (From a window that shows who is signed in, or one from before they said, it is done.)
      expect((await bob.ask('/profile', { name: 'Robert' }, { method: 'PUT', as: bobs!.id })).status).toBe(200);
      expect((await bob.ask('/profile', undefined, { method: 'DELETE', as: bobs!.id })).status).toBe(204);
    });
  });

  describe('following, and who follows you', () => {
    const FOLLOWING = '/profile/people';
    const followingOf = async (browser: Browser): Promise<unknown> => (await browser.ask(FOLLOWING)).json();
    const follow = (browser: Browser, handle: string): Promise<Response> => browser.ask(`${FOLLOWING}/${handle}`, undefined, { method: 'PUT' });
    const unfollow = (browser: Browser, handle: string): Promise<Response> => browser.ask(`${FOLLOWING}/${handle}`, undefined, { method: 'DELETE' });
    /** Someone listed (followed, unless said): a page anyone signed in can see, with you against them (no rounds here), or one that is theirs alone. */
    const seen = (name: string, handle: string, way = { following: true, follower: false }, table: string | null = null) => ({ name, handle, picture: null, table, ...way });
    const hidden = (name: string, way = { following: true, follower: false }) => ({ name, handle: null, picture: null, table: null, ...way, ...(way.following && { unfollow: expect.any(String) as string }) });
    const FOLLOWS_YOU = { following: false, follower: true };
    const BOTH = { following: true, follower: true };
    const CY: Googler = { sub: 'google-789', email: 'cy@example.com', name: 'Cyrus Young' };

    it('is by their handle (in any case), and undone again, one way: the one followed is asked nothing, and sees who follows them', async () => {
      fakeGoogle([ADA, BOB, CY]);
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      await signedIn(CY);
      expect(await followingOf(ada)).toEqual([]);
      const followed = await follow(ada, 'Bob');
      expect(followed.status).toBe(200);
      expect(await followed.json()).toEqual([seen('Bob', 'bob')]);
      expect(await (await ada.ask(FOLLOWING + '?versus')).json()).toEqual([{ handle: 'bob', contested: 0, won: 0, tied: 0 }]);
      expect((await follow(ada, 'bob')).status).toBe(200); // (twice is once)
      expect(await (await follow(ada, 'cyrus')).json()).toEqual([
        seen('Bob', 'bob'),
        seen('Cyrus', 'cyrus'),
      ]);
      expect(await followingOf(bob)).toEqual([seen('Ada', 'ada', FOLLOWS_YOU)]);
      expect(await (await unfollow(ada, 'bob')).json()).toEqual([seen('Cyrus', 'cyrus')]);
      expect(await followingOf(bob)).toEqual([]);
      expect(await (await unfollow(ada, 'bob')).json()).toEqual([seen('Cyrus', 'cyrus')]); // (and unfollowing twice is once)
      expect(rows('follow')).toHaveLength(1);
    });

    it('lists one whose page is private by name alone, and nobody to follow', async () => {
      fakeGoogle([ADA, BOB, CY]);
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      const cy = await signedIn(CY);
      await follow(ada, 'bob');
      await bob.ask('/profile', { private: true }, { method: 'PUT' });
      await cy.ask('/profile', { private: true }, { method: 'PUT' });
      const listed = await ada.ask(FOLLOWING);
      expect(await listed.clone().json()).toEqual([hidden('Bob')]);
      expect(await listed.text()).not.toContain('"bob"'); // (where a private page is, it never says)
      expect((await follow(ada, 'cyrus')).status).toBe(404); // (as for a handle that is nobody's)
      expect((await unfollow(ada, 'cyrus')).status).toBe(200); // (and unfollowing is answered alike)
      expect(await followingOf(ada)).toEqual([hidden('Bob')]);
      await bob.ask('/profile', { private: false }, { method: 'PUT' });
      expect(await followingOf(ada)).toEqual([seen('Bob', 'bob')]);
    });

    it('a private page with no name can still be unfollowed', async () => {
      const ada = await signedIn(ADA);
      await signedIn(BOB);
      await follow(ada, 'bob');
      write("update profile set private = 1, name = null where handle = 'bob'");
      const [row] = (await (await ada.ask(FOLLOWING)).json()) as { unfollow: string }[];
      expect(row).toEqual({ name: null, handle: null, picture: null, table: null, following: true, follower: false, unfollow: expect.any(String) });
      expect(await (await unfollow(ada, 'private/' + row!.unfollow)).json()).toEqual([]);
      expect(rows('follow')).toEqual([]);
    });

    it('a private follow can be undone from the list, only by its owner, without either id or handle', async () => {
      fakeGoogle([ADA, BOB, CY]);
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      const cy = await signedIn(CY);
      await follow(ada, 'bob');
      await follow(cy, 'bob');
      await follow(bob, 'ada');
      await bob.ask('/profile', { private: true }, { method: 'PUT' });
      const list = async (who: Browser) => (await (await who.ask(FOLLOWING)).json()) as { unfollow: string }[];
      const [row] = await list(ada);
      const privateBob = { name: 'Bob', handle: null, picture: null, table: null };
      expect(row).toEqual({ ...privateBob, ...BOTH, unfollow: expect.stringMatching(/^[a-f0-9]{64}$/) });
      const path = 'private/' + row!.unfollow;
      expect((await list(cy))[0]!.unfollow).not.toBe(row!.unfollow);
      await unfollow(cy, path);
      expect(await list(cy)).toEqual([{ ...privateBob, following: true, follower: false, unfollow: expect.any(String) }]);
      expect(await list(ada)).toEqual([row]);
      expect((await follow(ada, path)).status).toBe(404);
      expect((await ada.ask(`${FOLLOWING}/${path}`, undefined, { method: 'DELETE', as: null })).status).toBe(401); // (no window from before has this key to send: it says whose it is)
      expect(await (await unfollow(ada, path)).json()).toEqual([{ ...privateBob, ...FOLLOWS_YOU }]);
      expect(await list(ada)).toEqual([{ ...privateBob, ...FOLLOWS_YOU }]);
      expect(await (await ada.ask(FOLLOWING + '?versus')).json()).toEqual([]);
    });

    it('lists who follows you once, followed back or not, and one whose page is private by name alone', async () => {
      fakeGoogle([ADA, BOB, CY]);
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      const cy = await signedIn(CY);
      await follow(bob, 'ada');
      await follow(cy, 'ada');
      await follow(ada, 'bob');
      await cy.ask('/profile', { private: true }, { method: 'PUT' });
      const listed = await ada.ask(FOLLOWING);
      expect(await listed.clone().json()).toEqual([seen('Bob', 'bob', BOTH), hidden('Cyrus', FOLLOWS_YOU)]);
      expect(await listed.text()).not.toContain('"cyrus"');
    });

    it('tells the one followed, in every window at a table, once: not again for a follow that is no news, nor for one undone and done again', async () => {
      const dee: Googler = { sub: 'google-987', email: 'dee@example.com', name: 'Dee Dale' };
      fakeGoogle([ADA, BOB, CY, dee]);
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      const cy = await signedIn(CY);
      const windows = [await Client.open(server.port, null, 'Bob', undefined, true, bob.cookie), await Client.open(server.port, null, 'Bob', undefined, true, bob.cookie)];
      const other = await Client.open(server.port, null, 'Cy', undefined, true, cy.cookie);
      const heard = async (client: Client): Promise<unknown[]> => {
        await client.synced();
        return client.raw.map((m) => JSON.parse(m) as { t: string }).filter((m) => m.t === 'followed');
      };
      await follow(ada, 'bob');
      const told = [{ t: 'followed', name: 'Ada', handle: 'ada', following: false }];
      for (const w of windows) expect(await heard(w)).toEqual(told);
      await follow(ada, 'bob');
      await unfollow(ada, 'bob');
      await follow(ada, 'bob');
      for (const w of windows) expect(await heard(w)).toEqual(told);
      // Cy, whom Bob follows already, and whose page is private: by name alone.
      await follow(bob, 'cyrus');
      expect(await heard(other)).toEqual([{ t: 'followed', name: 'Bob', handle: 'bob', following: false }]);
      await cy.ask('/profile', { private: true }, { method: 'PUT' });
      await follow(cy, 'bob');
      expect(await heard(windows[0]!)).toEqual([...told, { t: 'followed', name: 'Cyrus', handle: null, following: true }]);
      // Bob's signing in runs out (and the server has yet to look for any that have): nothing more is told there.
      write('update session set expiresAt = ? where userId = (select id from user where email = ?)', new Date(Date.now() - 1000).toISOString(), BOB.email);
      await follow(await signedIn(dee), 'bob');
      expect(await heard(windows[0]!)).toHaveLength(2);
      for (const c of [...windows, other]) c.ws.close();
    });

    it('is nobody\'s for nobody signed in, and not of yourself, of nobody, or from another site', async () => {
      const ada = await signedIn(ADA);
      await signedIn(BOB);
      const guest = new Browser(server.port);
      expect((await guest.ask(FOLLOWING)).status).toBe(401);
      expect((await follow(guest, 'bob')).status).toBe(401);
      expect((await unfollow(guest, 'bob')).status).toBe(401);
      expect((await follow(ada, 'ada')).status).toBe(400);
      expect((await follow(ada, 'nobody-here')).status).toBe(404);
      expect((await follow(ada, 'x')).status).toBe(404); // (no handle at all)
      expect((await ada.ask(`${FOLLOWING}/bob`, undefined, { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
      expect((await ada.ask(`${FOLLOWING}/bob`, undefined, { method: 'DELETE', origin: 'https://evil.example' })).status).toBe(403);
      expect((await ada.ask(FOLLOWING, undefined, { method: 'PUT' })).status).toBe(405);
      expect((await ada.ask(`${FOLLOWING}/bob`)).status).toBe(405);
      expect(await followingOf(ada)).toEqual([]);
      expect(rows('follow')).toEqual([]);
    });

    it('says the table each one is at just now, only where anyone may see it listed and their page is not private', async () => {
      await server.close();
      await start({ listAfterMs: 0 });
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      await follow(ada, 'bob');
      const at = await Client.open(server.port, null, 'Bob', undefined, true, bob.cookie);
      try {
        await vi.waitFor(async () => expect(await followingOf(ada)).toEqual([seen('Bob', 'bob', undefined, at.code)]));
        at.send({ t: 'unlisted', on: true }); // (a private table: where it is, never said)
        await vi.waitFor(async () => expect(await followingOf(ada)).toEqual([seen('Bob', 'bob')]));
        at.send({ t: 'unlisted', on: false });
        await vi.waitFor(async () => expect(await followingOf(ada)).toEqual([seen('Bob', 'bob', undefined, at.code)]));
        await bob.ask('/profile', { private: true }, { method: 'PUT' }); // (nor theirs, private)
        await vi.waitFor(async () => expect(await followingOf(ada)).toEqual([hidden('Bob')]));
        await bob.ask('/profile', { private: false }, { method: 'PUT' });
        at.ws.close(); // (gone from it: at none)
        await vi.waitFor(async () => expect(await followingOf(ada)).toEqual([seen('Bob', 'bob')]));
      } finally {
        at.ws.close();
      }
    });

    it('says you against each one, over every round you both played', async () => {
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      const [a, b] = rows('user').map((u) => u.id as string);
      for (const [round, adas, bobs] of [
        [1, 12, 5],
        [2, 3, 9],
        [3, 7, 4],
      ] as const) {
        write('insert into round (id, created_at, game, code, number, ending, ms) values (?, 0, \'g\', \'ABCD\', ?, \'nertz\', 1000)', round, round);
        write('insert into hand (round, seat, player, name, account, played, nertz_left, delta, nertz) values (?, 0, 0, \'Ada\', ?, 0, 0, ?, 0)', round, a!, adas);
        write('insert into hand (round, seat, player, name, account, played, nertz_left, delta, nertz) values (?, 1, 1, \'Bob\', ?, 0, 0, ?, 0)', round, b!, bobs);
      }
      const listed = { name: 'Bob', handle: 'bob', picture: null, table: null, following: true, follower: false };
      expect(await (await follow(ada, 'bob')).json()).toEqual([listed]);
      expect(await (await ada.ask(FOLLOWING)).json()).toEqual([listed]);
      expect(await (await ada.ask(FOLLOWING + '?versus')).json()).toEqual([{ handle: 'bob', contested: 3, won: 2, tied: 0 }]);
      expect(await (await bob.ask(FOLLOWING + '?versus')).json()).toEqual([{ handle: 'ada', contested: 3, won: 1, tied: 0 }]);
      await bob.ask('/profile', { private: true }, { method: 'PUT' });
      expect(await (await ada.ask(FOLLOWING + '?versus')).json()).toEqual([]);
    });

    it('goes with either account', async () => {
      const ada = await signedIn(ADA);
      const bob = await signedIn(BOB);
      await follow(ada, 'bob');
      await follow(bob, 'ada');
      expect(rows('follow')).toHaveLength(2);
      expect((await bob.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
      expect(rows('follow')).toEqual([]);
      expect(await followingOf(ada)).toEqual([]);
    });
  });

  it('is made for anyone who signed up before there were profiles', async () => {
    await signedIn(ADA);
    await server.close();
    write('delete from profile');
    await start();
    expect(rows('profile')).toMatchObject([{ name: 'Ada', handle: 'ada', handle_chosen: 0 }]);
  });

  // SMI-711: Sign out pressed in one window ended the signing in of whoever had signed in since in another.
  it('signs out whoever the window says, and nobody else: another signing in of theirs stands, and so does anyone else\'s', async () => {
    const [ada, phone, bob] = [await signedIn(ADA), await signedIn(ADA), await signedIn(BOB)];
    const { id } = (await (await ada.ask('/profile')).json()) as { id: string };
    const out = async (browser: Browser, as?: string | null) => (await browser.ask('/profile/session', undefined, { method: 'DELETE', as })).status;
    expect([await out(bob, id), await out(bob, null)]).toEqual([401, 401]);
    const left = await ada.ask('/profile/session', undefined, { method: 'DELETE', as: id });
    expect([left.status, left.headers.getSetCookie()]).toEqual([204, []]); // (no cookie is touched: by now it may be someone else's)
    const whose = async (browser: Browser) => ((await (await browser.ask('/profile')).json()) as { name?: string }).name ?? null;
    expect([await whose(ada), await whose(phone), await whose(bob)]).toEqual([null, 'Ada', 'Bob']);
  });

  it('signs out the signing in that is meant, where one is said, and no other: the same person signed in afresh since stays so, and nobody ends another\'s', async () => {
    const ada = await signedIn(ADA);
    const { id, session } = (await (await ada.ask('/profile')).json()) as { id: string; session: string };
    await ada.signIn(ADA);
    const bob = await signedIn(BOB);
    expect([(await bob.ask(`/profile/session?of=${session}`, undefined, { method: 'DELETE' })).status, rows('session').length]).toEqual([204, 3]);
    const out = async () => (await ada.ask(`/profile/session?of=${session}`, undefined, { method: 'DELETE', as: id })).status;
    expect([await out(), ((await (await ada.ask('/profile')).json()) as { id?: string }).id]).toEqual([204, id]);
    expect(rows('session').map((s) => (s as { id: string }).id)).not.toContain(session); // (and the one before is over)
    expect(rows('session')).toHaveLength(2);
  });

  it('a change asked for with nobody named is refused, whatever it is', async () => {
    const ada = await signedIn(ADA);
    const status = async (method: string, path: string, body?: object) => (await ada.ask(path, body, { method, as: null })).status;
    for (const [method, path] of [['PUT', '/profile'], ['DELETE', '/profile/picture'], ['PUT', '/profile/people/nobody-here'], ['POST', '/stats'], ['DELETE', '/profile'], ['DELETE', '/profile/session'], ['POST', '/real']] as const) expect([path, await status(method, path, {})]).toEqual([path, 401]);
    expect(await profile(ada)).toMatchObject({ name: 'Ada' });
  });

  it('answers in one order: no such way to ask, from elsewhere, from nobody, then too much', async () => {
    const [ada, guest] = [await signedIn(ADA), new Browser(server.port)];
    const big = { name: 'x'.repeat(5000) };
    const not = await guest.ask('/profile', big, { method: 'POST' });
    expect([not.status, not.headers.get('allow'), await not.text()]).toEqual([405, 'GET, PUT, DELETE', '']);
    expect((await guest.ask('/profile', big, { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
    const nobody = await guest.ask('/profile', big, { method: 'PUT' });
    expect([nobody.status, await nobody.json()]).toEqual([401, { ways: ['google', 'email', 'password'] }]);
    const much = await ada.ask('/profile', big, { method: 'PUT' });
    expect([much.status, await much.json()]).toEqual([413, null]);
    expect((await guest.ask('/stats?among=robots')).status).toBe(401);
    expect((await ada.ask('/stats?among=robots')).status).toBe(400);
  });

  it('is given a page of its own if it was made before there were pages: from its name, the first to sign up first', async () => {
    fakeGoogle([ADA, BOB, { sub: 'google-789', email: 'ada2@example.com', name: 'Ada Byron' }, { sub: 'google-0', email: 'x@example.com', name: '李' }]);
    for (const sub of ['google-123', 'google-456', 'google-789', 'google-0']) await new Browser(server.port).signIn({ sub } as Googler);
    await server.close();
    // (The database as it was before the migration that makes them: and one with no name, from signing in by email.)
    write("update profile set name = null where name = '李'");
    write("update \"user\" set createdAt = '2026-01-0' || (case email when 'ada@example.com' then 1 when 'bob@example.com' then 2 when 'ada2@example.com' then 3 else 4 end) || 'T00:00:00.000Z'");
    for (const real of ['view real_hand', 'table real_left', 'table real_gone', 'table real_score', 'table real_player', 'table real_game']) write(`drop ${real}`);
    write('drop table device');
    write('alter table profile drop column beacon');
    write('alter table profile drop column deck_style');
    write('drop table offline_sitting');
    write('alter table profile drop column google_picture');
    write('alter table round drop column reshuffles');
    write('drop table round_log');
    write('drop index round_created');
    write('drop index round_offline');
    write('alter table round drop column voters');
    write('alter table round drop column offline');
    write('drop table room');
    write('drop table follow');
    write('alter table profile drop column handle_chosen');
    write('alter table profile drop column private');
    write('drop index profile_handle');
    write('alter table profile drop column handle');
    write('alter table profile drop column ping_gap');
    write('pragma user_version = 5');
    await start();
    const email = new Map(rows('user').map((u) => [u.id, u.email]));
    const handles = Object.fromEntries(rows('profile').map((p) => [email.get(p.account), p.handle]));
    expect(handles).toEqual({ 'ada@example.com': 'ada', 'bob@example.com': 'bob', 'ada2@example.com': 'ada-2', 'x@example.com': expect.stringMatching(DRAWN) });
    expect(((await profile(await signedIn(ADA))) as { handle: string }).handle).toBe('ada');
  });

  it('is anyone\'s page, not private, if it was made before pages could be', async () => {
    const ada = await signedIn(ADA);
    await ada.ask('/profile', { private: true }, { method: 'PUT' });
    await server.close();
    // (The database as it was before the migration that adds the switch.)
    for (const real of ['view real_hand', 'table real_left', 'table real_gone', 'table real_score', 'table real_player', 'table real_game']) write(`drop ${real}`);
    write('drop table device');
    write('alter table profile drop column beacon');
    write('alter table profile drop column deck_style');
    write('drop table offline_sitting');
    write('alter table profile drop column google_picture');
    write('alter table round drop column reshuffles');
    write('drop table round_log');
    write('drop index round_created');
    write('drop index round_offline');
    write('alter table round drop column voters');
    write('alter table round drop column offline');
    write('drop table room');
    write('drop table follow');
    write('alter table profile drop column handle_chosen');
    write('alter table profile drop column private');
    write('alter table profile drop column ping_gap');
    write('pragma user_version = 6');
    await start();
    expect(rows('profile')).toMatchObject([{ name: 'Ada', private: 0 }]);
    expect(await profile(await signedIn(ADA))).toMatchObject({ private: false });
    expect(() => write('update profile set private = 2')).toThrow(); // (a yes or a no, and nothing else)
  });

  it('is not there where no accounts are kept', async () => {
    const bare = await startServer({ port: 0, dist: '/nonexistent' });
    try {
      expect((await fetch(`http://localhost:${bare.port}/profile`)).status).toBe(404);
    } finally {
      await bare.close();
    }
  });
});
