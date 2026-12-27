import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_PATH, DEV_AS_PATH, PEOPLE_PATH, PROFILE_PATH, REAL_WRITING_PATH } from '../shared/paths';
import type { RealGame } from '../shared/types';
import { MIN_PASSWORD_LENGTH } from '../shared/protocol';
import { openAccounts } from './accounts';
import { openDb } from './db';
import { startServer, type NertzServer } from './index';
import { openPictures } from './pictures';
import { realSheet } from './real';
import { openRounds } from './rounds';
import { MAIN, SEED_PASSWORD, SEEDED, seed } from './seed';
import { ACCOUNTS, Browser } from './testkit';

describe('seed', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'nertz-seed-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('makes the accounts afresh each time, beside anyone else, their pictures with them', async () => {
    const db = openDb(join(dir, 'nertz.db'));
    await openAccounts(db, ACCOUNTS);
    db.prepare(`insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values ('real', 'Real', 'real@example.com', 1, 0, 0)`).run();
    const pictures = openPictures(join(dir, 'pictures'));
    await seed(db, pictures);
    await seed(db, pictures);
    const count = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
    expect(count(`select count(*) n from "user"`)).toBe(SEEDED.length + 1);
    expect(count('select count(*) n from profile')).toBe(SEEDED.length);
    for (const kept of ['pictures', 'originals']) expect(readdirSync(join(dir, kept))).toHaveLength(SEEDED.filter((s) => s.picture).length);
    expect(count(`select count(*) n from follow where account = 'seed-${MAIN}'`)).toBeGreaterThanOrEqual(20);
    expect(count(`select count(*) n from follow where followed = 'seed-${MAIN}'`)).toBe(SEEDED.filter((s) => s.follows).length);
    // A password for each of them, and for nobody else.
    expect(count(`select count(*) n from account where providerId = 'credential' and userId like 'seed-%'`)).toBe(SEEDED.length);
    expect(count(`select count(*) n from account where userId not like 'seed-%'`)).toBe(0);
    db.close();
  });

  it('gives them rounds of every kind, some lately, once however often it is run; one played since as one of them stays', async () => {
    const db = openDb(join(dir, 'nertz.db'));
    await openAccounts(db, ACCOUNTS);
    const pictures = openPictures(join(dir, 'pictures'));
    await seed(db, pictures);
    const rounds = openRounds(db);
    const main = `seed-${MAIN}`;
    const had = rounds.stats(main);
    for (const kind of ['humans', 'mixed', 'bots'] as const) expect(rounds.stats(main, kind).rounds).toBeGreaterThan(10);
    expect(rounds.record('seed-rosie', main, 'humans').versus!.contested).toBeGreaterThan(20);
    const since = (days: number): number => (db.prepare('select count(*) n from round where created_at > ?').get(Date.now() - days * 24 * 60 * 60 * 1000) as { n: number }).n;
    expect(since(0)).toBe(0);
    expect(since(7)).toBeGreaterThan(20);
    expect(since(30)).toBeGreaterThan(since(7));
    expect(since(365)).toBeGreaterThan(since(30));

    const hand = (seat: number, account: string | null) => ({ seat, player: seat, name: 'x', account, bot: null, out: null, played: 5, nertzLeft: 0, delta: 5 });
    rounds.keep({ game: 'played', code: 'ABCD', number: 1, end: { by: 'nertz', seat: 0, out: [0] }, ms: 1000, reshuffles: 0, hands: [hand(0, main), hand(1, null)], snipes: [] });
    await seed(db, pictures);
    expect(rounds.stats(main).rounds).toBe(had.rounds + 1);
    db.close();
  });

  it('gives Main real games, with guests in them, as they were each time: edited, deleted or not', async () => {
    const db = openDb(join(dir, 'nertz.db'));
    await openAccounts(db, ACCOUNTS);
    const pictures = openPictures(join(dir, 'pictures'));
    await seed(db, pictures);
    const rounds = openRounds(db);
    const main = `seed-${MAIN}`;
    const had = rounds.real(main);
    expect(had.length).toBeGreaterThan(10);
    expect(had.filter((g) => g.players.some((p) => p.handle === null)).length).toBeGreaterThan(5);
    expect(rounds.stats(main, 'real').rounds).toBeGreaterThan(50);

    const theirs = had.map((g) => rounds.realGame(main, g.id)!).filter((g) => g.yours);
    const [edited, deleted] = [theirs[0]!, theirs[1]!];
    // (As its writer's browser would send it: a sheet a server takes.)
    const sent = { draft: edited.yours!.draft, was: edited.yours!.rev, rev: 'abcdef0123456789', players: edited.players.map(({ id, name, who }) => ({ id, name, who })), rounds: edited.rounds.slice(1), finished: true };
    expect(realSheet(sent)).not.toBeNull();
    rounds.saveReal(main, sent, (account) => ({ account }));
    expect(rounds.realGame(main, edited.id)!.rounds).toHaveLength(edited.rounds.length - 1);
    rounds.dropReal(main, deleted.id, deleted.yours!.rev);
    rounds.saveReal(main, { ...sent, draft: '0123456789abcdef', was: null, rev: '0123456789abcdef' }, (account) => ({ account }));
    await seed(db, pictures);
    expect(rounds.real(main)).toHaveLength(had.length + 1);
    db.close();
  });

  it('leaves a handle someone real has theirs', async () => {
    const db = openDb(join(dir, 'nertz.db'));
    await openAccounts(db, ACCOUNTS);
    db.prepare(`insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values ('real', 'Rosie', 'rosie@example.com', 1, 0, 0)`).run();
    db.prepare(`insert into profile (account, name, handle) values ('real', 'Rosie', 'rosie')`).run();
    expect(await seed(db, openPictures(join(dir, 'pictures')))).toBe(MAIN);
    const handles = db.prepare(`select account, handle from profile where name = 'Rosie' order by account`).all();
    expect(handles).toEqual([{ account: 'real', handle: 'rosie' }, { account: 'seed-rosie', handle: 'seed-rosie' }]);
    db.close();
  });
});

describe('staging', () => {
  it('seeds itself at boot, beside everyone real', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nertz-preview-'));
    vi.stubEnv('SEED', '1');
    vi.stubEnv('TESTING', '1');
    vi.stubEnv('NODE_ENV', 'production');
    const server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
    try {
      const res = await fetch(`http://localhost:${server.port}${DEV_AS_PATH}/${MAIN}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      // And Main signs in by password, as anyone could on the sign-in screen.
      const main = new Browser(server.port);
      expect((await main.ask(`${AUTH_PATH}/sign-in/email`, { email: `${MAIN}@seed.test`, password: SEED_PASSWORD })).status).toBe(200);
      expect(await (await main.ask(PROFILE_PATH)).json()).toMatchObject({ id: `seed-${MAIN}`, name: 'Main' });
    } finally {
      vi.unstubAllEnvs();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a preview', () => {
  it('gives the made-up accounts their password back, taken out of its copy of staging with everyone else\'s', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nertz-preview-'));
    const db = openDb(join(dir, 'nertz.db'));
    await openAccounts(db, ACCOUNTS);
    await seed(db, openPictures(join(dir, 'pictures')));
    db.exec('update account set password = null'); // (as .github/workflows/preview.yml scrubs its copy)
    db.close();
    vi.stubEnv('TESTING', '1');
    vi.stubEnv('NODE_ENV', 'production');
    const server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
    try {
      const main = new Browser(server.port);
      expect((await main.ask(`${AUTH_PATH}/sign-in/email`, { email: `${MAIN}@seed.test`, password: SEED_PASSWORD })).status).toBe(200);
      // (And no real account can have it: it is shorter than anyone may set.)
      expect(SEED_PASSWORD.length).toBeLessThan(MIN_PASSWORD_LENGTH);
    } finally {
      vi.unstubAllEnvs();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('signing in as anyone', () => {
  let dir: string;
  let server: NertzServer;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-dev-as-'));
    const db = openDb(join(dir, 'nertz.db'));
    await openAccounts(db, ACCOUNTS);
    await seed(db, openPictures(join(dir, 'pictures')));
    db.close();
    server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const as = (handle: string): Promise<Response> => fetch(`http://localhost:${server.port}${DEV_AS_PATH}/${handle}`, { redirect: 'manual' });
  /** The status of asking with `host` said as the Host (which fetch will not send as asked). */
  const asFrom = (handle: string, host: string): Promise<number> =>
    new Promise((ok, fail) => request({ port: server.port, path: `${DEV_AS_PATH}/${handle}`, headers: { host } }, (res) => (res.resume(), ok(res.statusCode!))).on('error', fail).end());

  it('signs a browser in as whoever it names, in local development', async () => {
    const res = await as(MAIN);
    expect(res.status).toBe(302);
    // (Served over https, the cookies are named __Secure-, which a browser takes only marked Secure.)
    for (const c of res.headers.getSetCookie()) expect(c).toMatch(/^__Secure-.*; Secure$/);
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const me = (await (await fetch(`http://127.0.0.1:${server.port}${PROFILE_PATH}`, { headers: { cookie } })).json()) as { name: string };
    expect(me.name).toBe('Main');
    const people = (await (await fetch(`http://127.0.0.1:${server.port}${PEOPLE_PATH}`, { headers: { cookie } })).json()) as { following: boolean }[];
    expect(people.filter((p) => p.following).length).toBeGreaterThanOrEqual(20);
    expect((await as('nobody-here')).status).toBe(404);
    const to = (q: string): Promise<string | null> => fetch(`http://localhost:${server.port}${DEV_AS_PATH}/${MAIN}${q}`, { redirect: 'manual' }).then((r) => r.headers.get('location'));
    expect(await to(`?to=${encodeURIComponent('/u/main/following')}`)).toBe('/u/main/following');
    expect(await to(`?to=${encodeURIComponent('/?screen=sheet&seated=5')}`)).toBe('/?screen=sheet&seated=5');
    for (const away of ['//evil.example/', 'https://evil.example/', '/\\evil.example', 'u/main', '/ /x']) expect(await to(`?to=${encodeURIComponent(away)}`)).toBe('/');
  });

  it('has the rounds a record is over chosen, if asked, before going on; and nothing that is no such choice', async () => {
    const page = async (q: string): Promise<string> => (await as(`${MAIN}?to=/u/rosie${q}`)).text();
    const chosen = await page('&among=bots&level=fast');
    expect(chosen).toContain('[["nertz.among","bots"],["nertz.level","fast"]]');
    expect(chosen).toContain('location.replace("/u/rosie")');
    expect(await page('&among=bots&level=</script>')).toContain('[["nertz.among","bots"]]');
    expect((await as(`${MAIN}?to=/u/rosie&among=robots`)).status).toBe(302);
    expect(await (await as(`${MAIN}?among=bots&to=/</script>`)).text()).toContain('location.replace("/\\u003c/script>")');
  });

  it('has a real game partly written, if asked, unless one is being written already', async () => {
    const res = await as(`${MAIN}?real=12`);
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const writing = async (): Promise<RealGame> => ((await (await fetch(`http://127.0.0.1:${server.port}${REAL_WRITING_PATH}`, { headers: { cookie } })).json()) as { game: RealGame }).game;
    const game = await writing();
    expect(game.rounds).toHaveLength(12);
    expect(game.players.map((p) => p.you)).toEqual([true, false, false, false, false]);
    await as(`${MAIN}?real=3`);
    expect((await writing()).id).toBe(game.id);
  });

  it('on staging or a preview, is there only for the made-up accounts', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TESTING', '1');
    expect((await as(MAIN)).status).toBe(302);
    expect((await as('rosie')).status).toBe(302);
    const db = openDb(join(dir, 'nertz.db'));
    db.prepare(`insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values ('real', 'Real', 'real@example.com', 1, 0, 0)`).run();
    db.prepare(`insert into profile (account, name, handle) values ('real', 'Real', 'real-one')`).run();
    db.close();
    expect((await as('real-one')).status).toBe(404);
  });

  it('is not there deployed, nor asked for from elsewhere', async () => {
    expect(await asFrom(MAIN, 'nertz.example')).toBe(404);
    expect(await asFrom(MAIN, `localhost:${server.port}`)).toBe(302);
    vi.stubEnv('NODE_ENV', 'production');
    expect((await as(MAIN)).status).toBe(404);
  });
});
