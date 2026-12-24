// Signing in with a code sent to one's email, end to end against a real server: Resend played by a fake `fetch` (and
// Google too, for one email coming in both ways).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_PATH, EMAIL_PATH, PASSWORD_PATH, VOUCH_PATH } from '../shared/paths';
import { codeAllowance, CODES_A_DAY, DRAWN_HANDLE_LENGTH, HANDLE_ALPHABET, PASSWORD_TRIES_A_DAY } from './accounts';
import { startServer, type NertzServer } from './index';
import { ACCOUNTS, ADA, Browser, codeIn, fakeGoogle, fakeResend, rows as allRows, type Sent } from './testkit';

describe('signing in by email', () => {
  let server: NertzServer;
  let dir: string;
  let sent: Sent[];
  const rows = (table: string): Record<string, unknown>[] => allRows(join(dir, 'nertz.db'), table);
  const send = (browser: Browser, email: string): Promise<Response> => browser.ask(`${AUTH_PATH}/email-otp/send-verification-otp`, { email, type: 'sign-in' });
  const enter = (browser: Browser, email: string, otp: string): Promise<Response> => browser.ask(`${AUTH_PATH}/sign-in/email-otp`, { email, otp });
  const profile = async (browser: Browser): Promise<unknown> => (await browser.ask('/profile')).json();

  beforeEach(async () => {
    fakeGoogle();
    sent = fakeResend();
    dir = mkdtempSync(join(tmpdir(), 'nertz-email-'));
    server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sends a code, and signs in someone new with it, who has no name yet', async () => {
    const browser = new Browser(server.port);
    expect(await (await browser.ask('/profile')).json()).toEqual({ ways: ['google', 'email', 'password'] });
    expect((await send(browser, 'grace@example.com')).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ from: ACCOUNTS.email!.from, to: ['grace@example.com'] });
    const code = codeIn(sent, 'grace@example.com');
    expect(sent[0]).toMatchObject({ subject: `${code} is your Nertz code`, text: `${code}\n\nUse this code to sign in within ten minutes. If you didn't request this code, it is safe to ignore.` });

    expect((await enter(browser, 'grace@example.com', code)).status).toBe(200);
    expect(await profile(browser)).toEqual({ id: expect.any(String), name: null, session: expect.any(String), email: 'grace@example.com', picture: null, handle: expect.stringMatching(new RegExp(`^[${HANDLE_ALPHABET}]{${DRAWN_HANDLE_LENGTH}}$`)), private: false, beacon: 'off', gap: 0 });
    expect(rows('user')).toMatchObject([{ email: 'grace@example.com', emailVerified: 1 }]);
    // Kept hashed: the code is not in the database.
    expect(JSON.stringify(rows('verification'))).not.toContain(code);
  });

  it('shows the code in the email as cards, one a digit, in order', async () => {
    await send(new Browser(server.port), 'grace@example.com');
    const cards = [...sent[0]!.html!.matchAll(/<td [^>]*>(.*?)<\/td>/g)].map((m) => m[1]!.replace(/<[^>]*>|&#\d+;/g, ''));
    expect(cards).toEqual([...codeIn(sent, 'grace@example.com')]);
  });

  it('has its page follow the first name it takes, unless a handle was chosen first; and stay there', async () => {
    const signUp = async (email: string): Promise<Browser> => {
      const browser = new Browser(server.port);
      await send(browser, email);
      await enter(browser, email, codeIn(sent, email));
      return browser;
    };
    const name = async (browser: Browser, name: string): Promise<unknown> => (await browser.ask('/profile', { name }, { method: 'PUT' })).json();
    const grace = await signUp('grace@example.com');
    const drawn = ((await profile(grace)) as { handle: string }).handle;
    expect(await name(grace, 'Grace Hopper')).toMatchObject({ name: 'Grace Hopper', handle: 'grace-hopper' });
    expect(await profile(grace)).toMatchObject({ handle: 'grace-hopper' });
    expect((await grace.ask(`/stats/${drawn}`)).status).toBe(404); // (the one drawn is gone)
    expect(await name(grace, 'Amazing Grace')).toMatchObject({ name: 'Amazing Grace', handle: 'grace-hopper' }); // (only the first)
    // Another of the same name: the next count.
    expect(await name(await signUp('grace2@example.com'), 'Grace Hopper')).toMatchObject({ handle: 'grace-hopper-2' });
    // One chosen before any name is theirs: the name does not move it.
    const ann = await signUp('ann@example.com');
    expect((await ann.ask('/profile', { handle: 'annie' }, { method: 'PUT' })).status).toBe(200);
    expect(await name(ann, 'Ann')).toMatchObject({ name: 'Ann', handle: 'annie' });
    // Both at once: the handle said is the one kept.
    expect(await (await (await signUp('bo@example.com')).ask('/profile', { name: 'Bo Peep', handle: 'sheep' }, { method: 'PUT' })).json()).toMatchObject({ name: 'Bo Peep', handle: 'sheep' });
  });

  it('takes three wrong codes at most: after them, not even the right one', async () => {
    const browser = new Browser(server.port);
    await send(browser, 'grace@example.com');
    const code = codeIn(sent, 'grace@example.com');
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) expect((await enter(browser, 'grace@example.com', wrong)).status).toBeGreaterThanOrEqual(400);
    expect((await enter(browser, 'grace@example.com', code)).status).toBeGreaterThanOrEqual(400);
    expect(await (await browser.ask('/profile')).json()).toEqual({ ways: ['google', 'email', 'password'] });
  });

  it('is one account for one email, whichever way they come in', async () => {
    // With Google first, then by email: the same account, its name kept.
    const google = new Browser(server.port);
    await google.signIn(ADA);
    const byEmail = new Browser(server.port);
    await send(byEmail, ADA.email);
    expect((await enter(byEmail, ADA.email, codeIn(sent, ADA.email))).status).toBe(200);
    expect(await profile(byEmail)).toEqual({ ...((await profile(google)) as object), session: expect.any(String) });

    // By email first, then with Google: the same account too.
    const first = new Browser(server.port);
    await send(first, 'bob@example.com');
    await enter(first, 'bob@example.com', codeIn(sent, 'bob@example.com'));
    const then = new Browser(server.port);
    await then.signIn({ sub: 'google-456', email: 'bob@example.com', name: 'Bob Byte' });
    expect((await profile(then)) as { id: string }).toMatchObject({ id: ((await profile(first)) as { id: string }).id });
    expect(rows('user')).toHaveLength(2);
  });

  it('when the code cannot be sent, says so (502, and in the log), does not count it, and signs nobody in', async () => {
    vi.unstubAllGlobals();
    const refused = fakeResend({ refuse: true });
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const browser = new Browser(server.port);
    expect((await send(browser, 'grace@example.com')).status).toBe(502); // said, whatever the address: it is the sending that failed
    expect(refused).toHaveLength(0);
    expect(said.mock.calls.flat().join(' ')).toContain('Resend: 422');
    said.mockRestore();
    expect((await enter(browser, 'grace@example.com', '123456')).status).toBeGreaterThanOrEqual(400);
  });

  it(`sends any one address ${CODES_A_DAY} codes a day at most, whoever asks, known or not; other addresses go on`, async () => {
    for (let i = 0; i < CODES_A_DAY; i++) expect((await send(new Browser(server.port), 'Grace@example.com')).status).toBe(200);
    const over = await send(new Browser(server.port), 'grace@example.com');
    expect(over.status).toBe(429);
    expect(((await over.json()) as { code?: string }).code).toBe('ADDRESS_LIMIT');
    expect(sent).toHaveLength(CODES_A_DAY);
    expect((await send(new Browser(server.port), 'bob@example.com')).status).toBe(200);
  });

  describe('changing how they sign in', () => {
    const prove = (browser: Browser, body: object): Promise<Response> => browser.ask(VOUCH_PATH, body, { method: 'PUT' });
    const setPassword = async (browser: Browser, password: string): Promise<unknown[]> => said(await browser.ask(PASSWORD_PATH, { password }, { method: 'PUT' }));
    /** Every signing in so far was a while ago. */
    const later = (): void => {
      const db = new DatabaseSync(join(dir, 'nertz.db'));
      db.prepare('update session set createdAt = ?').run(new Date(Date.now() - 11 * 60_000).toISOString());
      db.close();
    };
    const put = (browser: Browser, body: object, as?: null): Promise<Response> => browser.ask(EMAIL_PATH, body, { method: 'PUT', as });
    const said = async (res: Response): Promise<unknown[]> => [res.status, res.status === 204 ? null : ((await res.json()) as { said?: string }).said];
    const signUp = async (email: string): Promise<Browser> => {
      const browser = new Browser(server.port);
      await send(browser, email);
      await enter(browser, email, codeIn(sent, email));
      return browser;
    };

    /** The address they have vouching for them, in this browser. */
    const vouch = async (browser: Browser, change = 'email'): Promise<void> => {
      const { email } = (await profile(browser)) as { email: string };
      expect(await said(await prove(browser, { change }))).toEqual([204, null]);
      expect(await said(await prove(browser, { code: codeIn(sent, email) }))).toEqual([204, null]);
    };

    it('an address waits for the code sent to the one they have, in the browser it is said in alone; signed in is not enough', async () => {
      const grace = await signUp('grace@example.com');
      const phone = await signUp('grace@example.com');
      expect(await said(await put(phone, { email: 'new@example.com' }))).toEqual([403, 'lapsed']);
      await prove(phone, { change: 'email' });
      const code = codeIn(sent, 'grace@example.com');
      expect(sent.at(-1)!.text).toContain('someone else may be signed in');
      expect(await said(await prove(phone, { code: code === '000000' ? '111111' : '000000' }))).toEqual([400, 'wrong']);
      expect(await said(await put(phone, { email: 'new@example.com' }))).toEqual([403, 'lapsed']);
      expect(await said(await prove(grace, { code }))).toEqual([204, null]);
      expect(await said(await prove(phone, { code }))).toEqual([403, 'spent']); // (good once)
      expect(await said(await put(phone, { email: 'new@example.com' }))).toEqual([403, 'lapsed']);
      expect(await said(await put(grace, { email: 'new@example.com' }))).toEqual([204, null]);
      // Such a code is sent for nothing else, and by no request straight to Better Auth.
      await prove(phone, { change: 'email' });
      const before = sent.length;
      expect((await grace.ask(`${AUTH_PATH}/email-otp/send-verification-otp`, { email: 'grace@example.com', type: 'email-verification' })).status).toBe(400);
      expect(sent).toHaveLength(before);
      expect(await said(await prove(phone, { code: codeIn(sent, 'grace@example.com') }))).toEqual([204, null]); // (nor does one take its place)
    });

    it('an address is one change for one code, wherever else the old address has vouched', async () => {
      const [here, there] = [await signUp('grace@example.com'), await signUp('grace@example.com')];
      await vouch(here);
      await vouch(there);
      for (const email of ['new@example.com', 'other@example.com']) await put(here, { email });
      expect(await said(await put(new Browser(server.port), { email: 'new@example.com', code: codeIn(sent, 'new@example.com') }))).toEqual([401, undefined]);
      expect(await said(await put(here, { email: 'new@example.com', code: codeIn(sent, 'new@example.com') }))).toEqual([204, null]);
      expect(await said(await put(here, { email: 'other@example.com', code: codeIn(sent, 'other@example.com') }))).toEqual([403, 'spent']);
      expect(await said(await put(there, { email: 'other@example.com' }))).toEqual([403, 'lapsed']);
      expect(await profile(there)).toMatchObject({ email: 'new@example.com' });
    });

    it('is finished only in the browser it was begun in', async () => {
      const [here, there] = [await signUp('grace@example.com'), await signUp('grace@example.com')];
      await vouch(here);
      await put(here, { email: 'new@example.com' });
      expect(await said(await put(there, { email: 'new@example.com', code: codeIn(sent, 'new@example.com') }))).toEqual([403, 'spent']);
    });

    it('takes the code sent to the new one, and from then on that is the way in', async () => {
      const grace = await signUp('grace@example.com');
      const { id } = (await profile(grace)) as { id: string };
      await vouch(grace);
      expect(await said(await put(grace, { email: ' New@Example.com ' }))).toEqual([204, null]);
      expect(await profile(grace)).toMatchObject({ email: 'grace@example.com' }); // (not until the code is said)
      const code = codeIn(sent, 'new@example.com');
      const asks = "We received a request to change the email on your account from grace@example.com to new@example.com. Use this code within ten minutes to authorize the change. If you didn't request this code, ignore it.";
      expect(sent.at(-1)).toMatchObject({ to: ['new@example.com'], subject: `${code} is your Nertz code`, text: `${code}\n\n${asks}`, html: expect.stringContaining(asks) });
      expect(await said(await put(grace, { email: 'new@example.com', code: code === '000000' ? '111111' : '000000' }))).toEqual([400, 'wrong']);
      expect(await said(await put(grace, { email: 'other@example.com', code }))).toEqual([400, 'wrong']); // (good for the address it was sent to alone)
      expect(await said(await put(grace, { email: 'new@example.com', code }))).toEqual([204, null]);
      expect(await profile(grace)).toMatchObject({ id, email: 'new@example.com' });
      expect(sent.at(-1)).toMatchObject({ to: ['grace@example.com'], subject: 'Your Nertz email was changed', text: 'Your Nertz account now signs in with new@example.com.\n\nIf you did not request this change, reach out through the feedback form.' });
      expect(await said(await put(grace, { email: 'newer@example.com' }))).toEqual([403, 'lapsed']); // (vouched for once, for one change)
      expect(await profile(await signUp('new@example.com'))).toMatchObject({ id });
      expect(((await profile(await signUp('grace@example.com'))) as { id: string }).id).not.toBe(id); // (the old one is nobody's)
    });

    it('is for whoever the window shows, signed in, and by no other way', async () => {
      const grace = await signUp('grace@example.com');
      expect((await put(grace, { email: 'new@example.com' }, null)).status).toBe(401);
      expect((await put(new Browser(server.port), { email: 'new@example.com' })).status).toBe(401);
      await vouch(grace);
      const before = sent.length;
      expect(await said(await put(grace, { email: 'not an address' }))).toEqual([400, 'bad']);
      expect(await said(await put(grace, { email: 'grace@example.com' }))).toEqual([400, 'bad']);
      for (const path of ['/email-otp/request-email-change', '/email-otp/change-email', '/change-email']) expect((await grace.ask(`${AUTH_PATH}${path}`, { newEmail: 'new@example.com', otp: '123456' })).status).toBe(404);
      expect(sent).toHaveLength(before);
    });

    it('to one with an account of its own is answered alike, tells that address alone, and changes nothing', async () => {
      const [grace] = [await signUp('grace@example.com'), await signUp('bob@example.com')];
      await vouch(grace);
      expect(await said(await put(grace, { email: 'bob@example.com' }))).toEqual([204, null]);
      expect(sent.at(-1)).toMatchObject({ to: ['bob@example.com'], subject: 'This email already has a Nertz account', text: 'Someone asked to use this address for a Nertz account, but there is already an account associated with this email. If this wasn’t you, it’s safe to ignore.' });
      // (As many tries as at a code that was sent, and then the same answer.)
      for (let i = 0; i < 3; i++) expect(await said(await put(grace, { email: 'bob@example.com', code: '123456' }))).toEqual([400, 'wrong']);
      expect(await said(await put(grace, { email: 'bob@example.com', code: '123456' }))).toEqual([403, 'spent']);
      expect(await profile(grace)).toMatchObject({ email: 'grace@example.com' });
    });

    it(`sends ${CODES_A_DAY} codes a day at most for one account, whatever the addresses, and three tries each`, async () => {
      const grace = await signUp('grace@example.com');
      await vouch(grace);
      for (let i = 0; i < CODES_A_DAY; i++) expect((await put(grace, { email: `new${i}@example.com` })).status).toBe(204);
      expect(await said(await put(grace, { email: 'one-more@example.com' }))).toEqual([429, 'enough']);
      const last = `new${CODES_A_DAY - 1}@example.com`;
      const code = codeIn(sent, last);
      for (let i = 0; i < 3; i++) await put(grace, { email: last, code: code === '000000' ? '111111' : '000000' });
      expect(await said(await put(grace, { email: last, code }))).toEqual([403, 'spent']);
    });

    it('stays changed when they next sign in with Google, which is still a way in', async () => {
      const ada = new Browser(server.port);
      await ada.signIn(ADA);
      const { id } = (await profile(ada)) as { id: string };
      await vouch(ada);
      await put(ada, { email: 'new@example.com' });
      await put(ada, { email: 'new@example.com', code: codeIn(sent, 'new@example.com') });
      // (Even with the address Google has for them somebody else's by now.)
      const other = (await profile(await signUp(ADA.email))) as { id: string };
      const again = new Browser(server.port);
      await again.signIn(ADA);
      expect(await profile(again)).toMatchObject({ id, email: 'new@example.com', name: 'Ada' });
      expect(other.id).not.toBe(id);
    });

    it('takes the password they have in place of a code to the old address, for one change', async () => {
      const here = await signUp('grace@example.com');
      expect(await said(await prove(here, { change: 'email', password: 'anything' }))).toEqual([400, 'wrong']); // (they have none)
      expect(await setPassword(here, 'the first one')).toEqual([204, null]);
      const there = await signUp('grace@example.com');
      const before = sent.length;
      expect(await said(await prove(here, { change: 'email', password: 'not that one' }))).toEqual([400, 'wrong']);
      expect(await said(await put(here, { email: 'new@example.com' }))).toEqual([403, 'lapsed']);
      expect(await said(await prove(here, { change: 'email', password: 'the first one' }))).toEqual([204, null]);
      expect(sent).toHaveLength(before);
      expect(await said(await put(there, { email: 'new@example.com' }))).toEqual([403, 'lapsed']); // (that session alone)
      await put(here, { email: 'new@example.com' });
      expect(await said(await put(here, { email: 'new@example.com', code: codeIn(sent, 'new@example.com') }))).toEqual([204, null]);
      expect(await setPassword(here, 'another one')).toEqual([403, 'lapsed']);
    });

    it('a password is changed with the one they have or a code, never by being signed in alone', async () => {
      const grace = await signUp('grace@example.com');
      expect(await setPassword(grace, 'the first one')).toEqual([204, null]);
      expect(await setPassword(grace, 'the second one')).toEqual([403, 'lapsed']); // (just signed in, too)
      await prove(grace, { change: 'password', password: 'the first one' });
      expect(await setPassword(grace, 'short')).toEqual([400, 'bad']); // (and still vouched for)
      expect(await setPassword(grace, 'the second one')).toEqual([204, null]);
      expect(await setPassword(grace, 'the third one')).toEqual([403, 'lapsed']); // (one change)
      await vouch(grace, 'password');
      expect(await setPassword(grace, 'the third one')).toEqual([204, null]);
      expect(await said(await prove(grace, { change: 'password', password: 'the second one' }))).toEqual([400, 'wrong']);
    });

    it('a first password, a while after signing in, waits for a code: it could be used to change the address', async () => {
      const grace = await signUp('grace@example.com');
      later();
      expect(await setPassword(grace, 'the first one')).toEqual([403, 'lapsed']);
      expect(await profile(grace)).not.toHaveProperty('password');
      await vouch(grace, 'password');
      expect(await setPassword(grace, 'the first one')).toEqual([204, null]);
    });

    it('wrong passwords count with those tried at signing in; a code still does', async () => {
      const grace = await signUp('grace@example.com');
      await setPassword(grace, 'the first one');
      for (let i = 0; i < PASSWORD_TRIES_A_DAY; i++) await prove(grace, { change: 'password', password: `guess ${i}` });
      expect(await said(await prove(grace, { change: 'password', password: 'the first one' }))).toEqual([429, 'enough']);
      expect((await new Browser(server.port).ask(`${AUTH_PATH}/sign-in/email`, { email: 'grace@example.com', password: 'the first one' })).status).toBe(429);
      await vouch(grace, 'password');
      expect(await setPassword(grace, 'the second one')).toEqual([204, null]);
    });

    it('says in the code what it was asked for, and is good for that alone', async () => {
      const grace = await signUp('grace@example.com');
      const says = (asked: string): object => {
        const code = codeIn(sent, 'grace@example.com');
        const text = `We received a request to ${asked}. Use this code to authorize the change. It expires in ten minutes. If you didn't request this code, someone else may be signed in to your account: do not share it, and change your password on your page to sign them out.`;
        return { to: ['grace@example.com'], subject: `${code} is your Nertz code`, text: `${code}\n\n${text}`, html: expect.stringContaining(text) };
      };
      later();
      await vouch(grace, 'email');
      expect(sent.at(-1)).toMatchObject(says('change your email'));
      expect(await setPassword(grace, 'the first one')).toEqual([403, 'lapsed']);
      await vouch(grace, 'password');
      expect(sent.at(-1)).toMatchObject(says('set your password'));
      expect(await said(await put(grace, { email: 'new@example.com' }))).toEqual([403, 'lapsed']);
      expect(await setPassword(grace, 'the first one')).toEqual([204, null]);
      await vouch(grace, 'password');
      expect(sent.at(-1)).toMatchObject(says('change your password'));
      // By password too; and nothing is vouched for that is not said.
      await prove(grace, { change: 'password', password: 'the first one' });
      expect(await said(await put(grace, { email: 'new@example.com' }))).toEqual([403, 'lapsed']);
      for (const body of [{}, { password: 'the first one' }, { change: 'name' }]) expect(await said(await prove(grace, body))).toEqual([400, 'bad']);
    });

    it('that could not be sent says so, and is not counted', async () => {
      const grace = await signUp('grace@example.com');
      await vouch(grace);
      vi.unstubAllGlobals();
      fakeResend({ refuse: true });
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      for (let i = 0; i <= CODES_A_DAY; i++) expect(await said(await put(grace, { email: 'new@example.com' }))).toEqual([502, 'unsent']);
      expect(await said(await prove(grace, { change: 'email' }))).toEqual([502, 'unsent']);
      log.mockRestore();
    });
  });

  it('takes no name or picture from the request that makes an account by email', async () => {
    const browser = new Browser(server.port);
    await send(browser, 'grace@example.com');
    const res = await browser.ask(`${AUTH_PATH}/sign-in/email-otp`, { email: 'grace@example.com', otp: codeIn(sent, 'grace@example.com'), name: 'Mallory', image: 'https://example.com/x.png' });
    expect(res.status).toBe(200);
    expect(await profile(browser)).toEqual({ id: expect.any(String), name: null, session: expect.any(String), email: 'grace@example.com', picture: null, handle: expect.stringMatching(new RegExp(`^[${HANDLE_ALPHABET}]{${DRAWN_HANDLE_LENGTH}}$`)), private: false, beacon: 'off', gap: 0 });
    expect(rows('user')).toMatchObject([{ name: '', image: null }]);
  });

  it('does nothing but sign in: no verifying, resetting or changing by email', async () => {
    const browser = new Browser(server.port);
    for (const path of ['/email-otp/verify-email', '/email-otp/check-verification-otp', '/forget-password/email-otp', '/email-otp/request-email-change']) {
      expect((await browser.ask(`${AUTH_PATH}${path}`, { email: 'grace@example.com', otp: '123456', type: 'sign-in' })).status).toBe(404);
    }
    expect((await send(browser, 'not an email')).status).toBe(400);
    expect(sent).toHaveLength(0);
  });
});

describe('the codes an address may be sent', () => {
  it('counts over a sliding day, and gives back one that never went', () => {
    let t = 0;
    const a = codeAllowance(2, 1000, () => t);
    expect([a.take('x'), a.take('x'), a.take('x')]).toEqual([true, true, false]);
    a.give('x');
    expect(a.take('x')).toBe(true);
    t = 999;
    expect(a.take('x')).toBe(false);
    t = 1000;
    expect(a.take('x')).toBe(true);
  });
});
