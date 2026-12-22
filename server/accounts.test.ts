// Signing in, end to end against a real server, with Google played by a fake `fetch`: the browser's part is done by
// hand (a cookie jar, and following the redirects).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_PATH, PASSWORD_PATH, VOUCH_PATH } from '../shared/paths';
import sharp from 'sharp';
import { accountsFromEnv, EMAIL_FROM, fetchPicture, googlePictureUrl, openAccounts, PASSWORD_TRIES_A_DAY } from './accounts';
import { dataFromEnv, openDb, type Db } from './db';
import { startServer, type NertzServer } from './index';
import { MAX_SENT_BYTES, openPictures } from './pictures';
import { ACCOUNTS, ADA, BOB, Browser, fakeGoogle, rows as allRows } from './testkit';


describe('accounts', () => {
  let server: NertzServer;
  let real: typeof fetch;
  let dir: string;
  const rows = (table: string): Record<string, unknown>[] => allRows(join(dir, 'nertz.db'), table);
  const at = (path: string): string => `http://localhost:${server.port}${path}`;

  beforeEach(async () => {
    real = globalThis.fetch;
    fakeGoogle();
    dir = mkdtempSync(join(tmpdir(), 'nertz-accounts-'));
    server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
    expect(server.accounts).toBe(true);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('signs someone in with Google, knows them by their cookie after, and signs them out', async () => {
    const browser = new Browser(server.port);
    expect(await (await browser.ask(`${AUTH_PATH}/get-session`)).json()).toBeNull();

    // Off to Google, which is told where to come back to; and back, to the page they left.
    const { google, back } = await browser.signIn(ADA, '/?room=ABCD');
    expect(google.origin + google.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(google.searchParams.get('client_id')).toBe('client-id');
    expect(google.searchParams.get('redirect_uri')).toBe(`${ACCOUNTS.url}${AUTH_PATH}/callback/google`);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('/?room=ABCD');

    const session = (await (await browser.ask(`${AUTH_PATH}/get-session`)).json()) as { user: { id: string; name: string; email: string; image: string } };
    expect(session.user).toMatchObject({ name: 'Ada Lovelace', email: 'ada@example.com', image: 'https://example.com/ada.png' });

    // Kept of them: who they are. Not where they signed in from or on what, nor Google's keys to their account.
    expect(rows('user')).toMatchObject([{ name: 'Ada Lovelace', email: 'ada@example.com' }]);
    expect(rows('session')).toMatchObject([{ ipAddress: null, userAgent: null }]);
    expect(rows('account')).toMatchObject([{ providerId: 'google', accountId: 'google-123', accessToken: null, refreshToken: null, idToken: null }]);

    // Their name and picture are Google's: not theirs to set.
    expect((await browser.ask(`${AUTH_PATH}/update-user`, { name: 'Somebody Else', image: 'https://evil.example/pixel' })).status).toBe(404);

    expect((await browser.ask(`${AUTH_PATH}/sign-out`, {})).status).toBe(200);
    expect(await (await browser.ask(`${AUTH_PATH}/get-session`)).json()).toBeNull();
  });

  it('brings whoever says no at Google back to the page they left', async () => {
    const browser = new Browser(server.port);
    const { url } = (await (await browser.ask(`${AUTH_PATH}/sign-in/social`, { provider: 'google', callbackURL: '/?room=ABCD', errorCallbackURL: '/?room=ABCD' })).json()) as { url: string };
    const back = await browser.ask(`${AUTH_PATH}/callback/google?error=access_denied&state=${encodeURIComponent(new URL(url).searchParams.get('state')!)}`);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toMatch(/^\/\?room=ABCD&error=/);
    expect(await (await browser.ask(`${AUTH_PATH}/get-session`)).json()).toBeNull();
  });

  it('does not read a body too big to be about signing in, or of no stated size', async () => {
    const big = await real(at(`${AUTH_PATH}/sign-in/social`), { method: 'POST', headers: { origin: ACCOUNTS.url, 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'google', callbackURL: '/', pad: 'x'.repeat(20_000) }) });
    expect(big.status).toBe(413);
    const stream = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{"provider":"google"}')), c.close()) });
    const chunked = await real(at(`${AUTH_PATH}/sign-in/social`), { method: 'POST', headers: { origin: ACCOUNTS.url, 'content-type': 'application/json' }, body: stream, duplex: 'half' } as RequestInit);
    expect(chunked.status).toBe(413);
  });

  it('signs someone in with the password they set signed in, and only that one', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    expect((await ada.ask(PASSWORD_PATH, { password: 'short' }, { method: 'PUT' })).status).toBe(400);
    expect((await ada.ask(PASSWORD_PATH, { password: 'first one here' }, { method: 'PUT' })).status).toBe(204);
    expect(rows('account')).toMatchObject([{ providerId: 'google' }, { providerId: 'credential', password: expect.not.stringContaining('first one here') }]);
    // Set again, with the one before, it takes its place.
    expect((await ada.ask(VOUCH_PATH, { change: 'password', password: 'first one here' }, { method: 'PUT' })).status).toBe(204);
    expect((await ada.ask(PASSWORD_PATH, { password: 'second one here' }, { method: 'PUT' })).status).toBe(204);
    expect(rows('account')).toHaveLength(2);

    const elsewhere = new Browser(server.port);
    expect((await elsewhere.ask(`${AUTH_PATH}/sign-in/email`, { email: 'ada@example.com', password: 'first one here' })).status).toBe(401);
    expect((await elsewhere.ask(`${AUTH_PATH}/sign-in/email`, { email: 'ADA@example.com', password: 'second one here' })).status).toBe(200);
    expect(await (await elsewhere.ask(`${AUTH_PATH}/get-session`)).json()).toMatchObject({ user: { email: 'ada@example.com' } });
    // Bob has none: no password opens his account.
    await new Browser(server.port).signIn(BOB);
    expect((await new Browser(server.port).ask(`${AUTH_PATH}/sign-in/email`, { email: 'bob@example.com', password: 'second one here' })).status).toBe(401);
  });

  it('makes no account by password, sets one only for whoever is signed in, and has no other way to change one', async () => {
    const browser = new Browser(server.port);
    expect((await browser.ask(`${AUTH_PATH}/sign-up/email`, { email: 'eve@example.com', password: 'eves password', name: 'Eve' })).status).toBe(404);
    expect((await browser.ask(`${AUTH_PATH}/sign-in/email`, { email: 'eve@example.com', password: 'eves password' })).status).toBe(401);
    expect(rows('user')).toEqual([]);
    expect((await browser.ask(PASSWORD_PATH, { password: 'eves password' }, { method: 'PUT', as: null })).status).toBe(401);
    for (const path of ['/change-password', '/set-password', '/request-password-reset', '/reset-password', '/verify-password']) expect((await browser.ask(`${AUTH_PATH}${path}`, { newPassword: 'x'.repeat(10), email: 'ada@example.com' })).status).toBe(404);
  });

  it('says whether someone has a password, to them alone', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    expect(await (await ada.ask('/profile')).json()).not.toHaveProperty('password');
    expect((await ada.ask(PASSWORD_PATH, { password: 'the right one' }, { method: 'PUT' })).status).toBe(204);
    expect(await (await ada.ask('/profile')).json()).toMatchObject({ password: true });
    // (A change to the profile is answered with it too.)
    expect(await (await ada.ask('/profile', { name: 'Ada' }, { method: 'PUT' })).json()).toMatchObject({ password: true });
  });

  it('signs an account out everywhere else when its password is set or changed, and nobody else', async () => {
    const [here, phone, bob] = [new Browser(server.port), new Browser(server.port), new Browser(server.port)];
    await here.signIn(ADA);
    await phone.signIn(ADA);
    await bob.signIn(BOB);
    const names = async () => Promise.all([here, phone, bob].map(async (b) => ((await (await b.ask('/profile')).json()) as { name?: string }).name ?? null));
    const set = async (password: string) => (await here.ask(PASSWORD_PATH, { password }, { method: 'PUT' })).status;
    expect([await set('first one here'), await names()]).toEqual([204, ['Ada', null, 'Bob']]);
    await phone.signIn(ADA);
    expect([await set('short'), await names()]).toEqual([400, ['Ada', 'Ada', 'Bob']]);
    await here.ask(VOUCH_PATH, { change: 'password', password: 'first one here' }, { method: 'PUT' });
    expect([await set('second one here'), await names()]).toEqual([204, ['Ada', null, 'Bob']]);
  });

  it('takes only so many tries of a password at one address in a day, wherever they come from', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    expect((await ada.ask(PASSWORD_PATH, { password: 'the right one' }, { method: 'PUT' })).status).toBe(204);
    // Signing in is no guess: however often (a made-up account shared by everyone trying things out), it is not counted.
    for (let i = 0; i <= PASSWORD_TRIES_A_DAY; i++) expect((await new Browser(server.port).ask(`${AUTH_PATH}/sign-in/email`, { email: 'ada@example.com', password: 'the right one' })).status).toBe(200);
    for (let i = 0; i < PASSWORD_TRIES_A_DAY; i++) expect((await new Browser(server.port).ask(`${AUTH_PATH}/sign-in/email`, { email: 'ada@example.com', password: `guess ${i}` })).status).toBe(401);
    const last = await new Browser(server.port).ask(`${AUTH_PATH}/sign-in/email`, { email: 'ada@example.com', password: 'the right one' });
    expect([last.status, ((await last.json()) as { code?: string }).code]).toEqual([429, 'ADDRESS_LIMIT']);
  });

  it('does not send anyone signing in to another site afterwards', async () => {
    const res = await new Browser(server.port).ask(`${AUTH_PATH}/sign-in/social`, { provider: 'google', callbackURL: 'https://evil.example/' });
    expect(res.status).toBe(403);
  });
});

describe('who', () => {
  let db: Db;
  afterEach(() => db.close());

  it('is nobody without a cookie, or with one nobody was given', async () => {
    db = openDb(':memory:');
    const accounts = await openAccounts(db, ACCOUNTS);
    expect(await accounts.who({})).toBeNull();
    expect(await accounts.who({ cookie: 'better-auth.session_token=made-up.signature' })).toBeNull();
  });
});

describe('with no accounts set up', () => {
  it('answers 404 where signing in would be', async () => {
    const server = await startServer({ port: 0, dist: '/nonexistent' });
    try {
      expect((await fetch(`http://localhost:${server.port}${AUTH_PATH}/get-session`)).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('the environment sets accounts up with a way in, a secret and an address, and says what is not there', () => {
    const all = { NODE_ENV: 'production', PUBLIC_URL: 'https://nertz.example/', AUTH_SECRET: 's', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'x', RESEND_API_KEY: 're' };
    expect(accountsFromEnv(all)).toEqual({ url: 'https://nertz.example', secret: 's', google: { id: 'id', secret: 'x' }, email: { resend: 're', from: EMAIL_FROM }, admins: [] });
    expect(accountsFromEnv({ ...all, ADMIN_EMAILS: ' Ada@Example.com, ,bob@example.com ' })).toMatchObject({ admins: ['ada@example.com', 'bob@example.com'] });
    expect(accountsFromEnv({ ...all, EMAIL_FROM: 'Me <me@example.com>' })).toMatchObject({ email: { from: 'Me <me@example.com>' } });
    // Either way in will do.
    expect(accountsFromEnv({ ...all, RESEND_API_KEY: undefined })).toMatchObject({ google: { id: 'id' }, email: null });
    expect(accountsFromEnv({ ...all, GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined })).toMatchObject({ google: null, email: { resend: 're' } });
    // Half a Google client is a mistake, even with email there.
    expect(accountsFromEnv({ ...all, GOOGLE_CLIENT_SECRET: undefined })).toEqual({ missing: ['GOOGLE_CLIENT_SECRET'], asked: true });
    expect(accountsFromEnv({ ...all, AUTH_SECRET: undefined, PUBLIC_URL: undefined })).toEqual({ missing: ['AUTH_SECRET', 'PUBLIC_URL'], asked: true });
    expect(accountsFromEnv({ NODE_ENV: 'production', AUTH_SECRET: 's', PUBLIC_URL: 'https://nertz.example' })).toEqual({ missing: ['GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or RESEND_API_KEY'], asked: true });
    // None of it: nobody asked.
    expect(accountsFromEnv({ NODE_ENV: 'production' })).toMatchObject({ asked: false });
    // Outside production the app is reached at Vite's address, without saying.
    expect(accountsFromEnv({ AUTH_SECRET: 's', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'x' })).toEqual({ url: 'http://localhost:5173', secret: 's', google: { id: 'id', secret: 'x' }, email: null, admins: [] });
  });

  it('the environment names the database: in DATA_DIR, which outside production is ./data', () => {
    expect(dataFromEnv({ NODE_ENV: 'production', DATA_DIR: '/data' })).toBe('/data/nertz.db');
    expect(dataFromEnv({ NODE_ENV: 'production' })).toBeNull();
    expect(dataFromEnv({})).toBe('data/nertz.db');
  });

  it.each(['a bad file', 'a failed migration'])('the game runs without them and says so after %s', async (why) => {
    const dir = mkdtempSync(join(tmpdir(), 'nertz-accounts-'));
    const data = join(dir, 'nertz.db');
    if (why === 'a bad file') writeFileSync(data, 'not a database, whatever it is called');
    else {
      const db = new DatabaseSync(data);
      db.exec('create table device (id integer)'); // the migration that makes it will fail
      db.close();
    }
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = await startServer({ port: 0, dist: '/nonexistent', data, accounts: ACCOUNTS });
    try {
      expect(server.kept).toBe(false);
      expect(server.accounts).toBe(false);
      expect(said).toHaveBeenCalledWith('nothing is kept: the database could not be opened', expect.anything());
      const health = await fetch(`http://localhost:${server.port}/healthz`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ ok: false, database: 'failed', accounts: 'failed' });
      expect((await fetch(`http://localhost:${server.port}${AUTH_PATH}/get-session`)).status).toBe(404);
    } finally {
      said.mockRestore();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the picture Google has for someone', () => {
  let dir: string;
  let db: Db;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'nertz-googled-'))));
  afterEach(() => (vi.unstubAllGlobals(), db?.isOpen && db.close(), rmSync(dir, { recursive: true, force: true })));

  const red = (): Promise<Buffer> => sharp({ create: { width: 96, height: 96, channels: 3, background: '#c33' } }).png().toBuffer();
  /** Accounts as they were before this: Ann with a picture from Google, Bo with one of their own as well, Cy by email with none. */
  async function before(): Promise<void> {
    db = openDb(join(dir, 'nertz.db'));
    await openAccounts(db, ACCOUNTS);
    const user = db.prepare('insert into "user" (id, name, email, emailVerified, image, createdAt, updatedAt) values (?, ?, ?, 1, ?, 0, 0)');
    const profile = db.prepare('insert into profile (account, name, handle, picture) values (?, ?, ?, ?)');
    user.run('ann', 'Ann', 'ann@example.com', 'https://lh3.googleusercontent.com/a/ann=s96-c');
    profile.run('ann', 'Ann', 'ann', null);
    user.run('bo', 'Bo', 'bo@example.com', 'https://lh3.googleusercontent.com/a/bo=s96-c');
    profile.run('bo', 'Bo', 'bo', 'aaaaaaaaaaaaaaaa');
    user.run('cy', 'Cy', 'cy@example.com', null);
    profile.run('cy', 'Cy', 'cy', null);
  }
  const profiles = (): Record<string, unknown>[] => db.prepare('select account, picture, google_picture from profile order by account').all() as Record<string, unknown>[];

  it('is taken up at boot as the picture they put up, once, by those who have not put one up', async () => {
    await before();
    const fetched: string[] = [];
    const google = async (url: string): Promise<Buffer> => (fetched.push(url), red());
    await openAccounts(db, ACCOUNTS, openPictures(join(dir, 'pictures')), google);
    await vi.waitFor(() => expect(profiles()[1]!.google_picture).toBe(1));
    expect(fetched).toEqual(['https://lh3.googleusercontent.com/a/ann=s256-c', 'https://lh3.googleusercontent.com/a/bo=s256-c']);
    const [ann, bo, cy] = profiles();
    expect(ann).toMatchObject({ picture: expect.stringMatching(/^[0-9a-f]{16}$/), google_picture: 1 });
    expect(bo).toEqual({ account: 'bo', picture: 'aaaaaaaaaaaaaaaa', google_picture: 1 });
    expect(cy).toEqual({ account: 'cy', picture: null, google_picture: 0 });
    for (const kept of ['pictures', 'originals']) expect(readdirSync(join(dir, kept))).toEqual([`${ann!.picture}.webp`]);
    // Taken down, it stays down.
    db.prepare("update profile set picture = null where account = 'ann'").run();
    await openAccounts(db, ACCOUNTS, openPictures(join(dir, 'pictures')), google);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetched).toHaveLength(2);
  });

  it('is tried again later when Google is out of reach', async () => {
    await before();
    await openAccounts(db, ACCOUNTS, openPictures(join(dir, 'pictures')), async () => {
      throw new Error('offline');
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(profiles()[0]).toEqual({ account: 'ann', picture: null, google_picture: 0 });
  });

  it('is read no further than a byte past the most a picture may be, with no size said', async () => {
    const at = 'https://lh3.googleusercontent.com/a/x=s256-c';
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1, 2, 3])));
    expect(await fetchPicture(at)).toEqual(Buffer.from([1, 2, 3]));
    vi.stubGlobal('fetch', async () => new Response('x', { headers: { 'content-length': String(MAX_SENT_BYTES + 1) } }));
    expect(await fetchPicture(at)).toBeNull();
    // As much as may be, then a byte at a time for ever (and none of it sent before it is asked for).
    let sent = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = new Uint8Array(sent < MAX_SENT_BYTES ? 64 << 10 : 1);
          sent += chunk.length;
          controller.enqueue(chunk);
        },
        cancel: () => void (cancelled = true),
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal('fetch', async () => new Response(endless));
    expect(await fetchPicture(at)).toBeNull();
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThanOrEqual(MAX_SENT_BYTES + 1);
  });

  it('is only ever fetched from Google, at the size it is kept', () => {
    expect(googlePictureUrl('https://lh3.googleusercontent.com/a/x=s96-c')).toBe('https://lh3.googleusercontent.com/a/x=s256-c');
    expect(googlePictureUrl('https://lh3.googleusercontent.com/a/x')).toBe('https://lh3.googleusercontent.com/a/x');
    expect(googlePictureUrl('http://lh3.googleusercontent.com/a/x')).toBeNull();
    expect(googlePictureUrl('https://evil.example/googleusercontent.com')).toBeNull();
    expect(googlePictureUrl('https://169.254.169.254/')).toBeNull();
    expect(googlePictureUrl('not a url')).toBeNull();
  });
});
