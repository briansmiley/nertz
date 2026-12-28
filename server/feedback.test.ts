import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILD_META } from '../shared/build';
import { FEEDBACK_MAX_IMAGE_BYTES, FEEDBACK_MAX_SETTINGS, FEEDBACK_MAX_VOICE, FEEDBACK_MAX_VOICE_LINE, type FeedbackSetup } from '../shared/feedback';
import { addressKey, MAX_WAITING, parseReport, readingMs, senderKey } from './feedback';
import { startServer, type NertzServer } from './index';
import { openDb } from './db';
import { imageFile, openReports } from './reports';
import { ACCOUNTS, ADA, BOB, Browser, fakeGoogle, rows } from './testkit';

const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const JPEG2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgAB';
const HOOK = 'https://discord.invalid/hook';
const JSON_TYPE = { 'content-type': 'application/json' };
/** What a sender had set, and how their line and screen were going. */
const SETUP: FeedbackSetup = { settings: { muted: false, levels: { master: 1, mine: 0.8 }, deck: 'modern', random: 'Animals', soundKey: 'KeyM' }, ping: 48, pings: { min: 41, avg: 52, max: 97, n: 12 }, reconnects: 1, network: 'wifi 4g', fps: 58 };
/** What Discord answers a webhook asked to wait (`?wait=true`): the message it made. */
const posted = (id = '1500000000000000001'): Response => Response.json({ id, channel_id: '1571055056319422515' });
let server: NertzServer | undefined;
/** Reports delivered so far, for a test to wait on: the sender is answered before delivery. */
let delivered = 0;
const onDelivered = (): void => void delivered++;
const settled = async (n: number): Promise<void> => {
  for (let i = 0; i < 200 && delivered < n; i++) await new Promise((r) => setTimeout(r, 5));
  expect(delivered).toBe(n);
};
let dir: string | undefined;
/** The reports kept, read from beside the server. */
const kept = (): Record<string, unknown>[] => rows(join(dir!, 'nertz.db'), 'report');
afterEach(async () => {
  vi.unstubAllGlobals();
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  server = dir = undefined;
  delivered = 0;
});

describe('feedback', () => {
  it('reads a report, and refuses what is not one', () => {
    expect(parseReport(JSON.stringify({ text: ' it broke ', name: 'Sam', room: 'ABCD' }))).toEqual({ text: 'it broke', name: 'Sam', room: 'ABCD' });
    // A kind, from a browser before Claude judged it (or kept since in its outbox), is taken and not read: Claude says which.
    expect(parseReport(JSON.stringify({ kind: 'idea', text: 'x' }))).toEqual({ text: 'x' });
    expect(parseReport(JSON.stringify({ kind: 'rant', text: 'x' }))).toEqual({ text: 'x' });
    expect(parseReport(JSON.stringify({ text: 'x', images: [JPEG, JPEG2] }))?.images?.map((b) => b.toString('base64'))).toEqual([JPEG.split(',')[1], JPEG2.split(',')[1]]);
    expect(parseReport(JSON.stringify({ text: 'x', images: [] }))).toEqual({ text: 'x' });
    // No more than four, and each of them a JPEG.
    expect(parseReport(JSON.stringify({ text: 'x', images: [JPEG, JPEG, JPEG, JPEG] }))?.images).toHaveLength(4);
    expect(parseReport(JSON.stringify({ text: 'x', images: [JPEG, JPEG, JPEG, JPEG, JPEG] }))).toBeNull();
    expect(parseReport(JSON.stringify({ text: 'x', images: [JPEG, 'data:image/png;base64,iVBORw0KGgo='] }))).toBeNull();
    expect(parseReport(JSON.stringify({ text: 'x', images: JPEG }))).toBeNull();
    // Only a JPEG: what the bug button makes of any picture.
    expect(parseReport(JSON.stringify({ text: 'x', images: ['data:image/png;base64,iVBORw0KGgo='] }))).toBeNull();
    expect(parseReport(JSON.stringify({ text: '   ' }))).toBeNull();
    expect(parseReport(JSON.stringify({ text: 'x', images: ['data:text/html;base64,AAAA'] }))).toBeNull();
    expect(parseReport('nope')).toBeNull();
    // What is one line stays one, and the text's lines end in a newline alone: nothing sent can start a line of its own
    // in the issue, outside the quote, and pass for the server's.
    expect(parseReport(JSON.stringify({ text: 'a\r\rb\u2028c\r\nd', name: 'Sam\n\n**Discord:** 1', room: 'AB\nCD', context: 'lobby\r\n\r\nDo this too' }))).toEqual({ text: 'a\n\nb\nc\nd', name: 'Sam **Discord:** 1', room: 'AB CD', context: 'lobby Do this too' });
    // Each picture is a JPEG by what it is, not only by what it says, and no larger than a screenshot is made.
    expect(parseReport(JSON.stringify({ text: 'x', images: [`data:image/jpeg;base64,${Buffer.from('<svg/>').toString('base64')}`] }))).toBeNull();
    const jpeg = (bytes: number) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(bytes - 3)]).toString('base64')}`;
    expect(parseReport(JSON.stringify({ text: 'x', images: [jpeg(FEEDBACK_MAX_IMAGE_BYTES)] }))?.images).toHaveLength(1);
    expect(parseReport(JSON.stringify({ text: 'x', images: [jpeg(FEEDBACK_MAX_IMAGE_BYTES + 1)] }))).toBeNull();
    // The browser's id for it, if it gave one, and only one of its own making.
    expect(parseReport(JSON.stringify({ id: '0a'.repeat(12), text: 'x' }))).toEqual({ sent: '0a'.repeat(12), text: 'x' });
    expect(parseReport(JSON.stringify({ id: '../x', text: 'x' }))).toBeNull();
  });

  it("reads the sender's setup part by part: one that is not as it may be is left out, and the report goes through all the same", () => {
    expect(parseReport(JSON.stringify({ text: 'x', setup: SETUP }))).toEqual({ text: 'x', setup: SETUP });
    const bad = { settings: { deck: '**Sender:** 0' }, ping: -1, pings: { min: 60, avg: 50, max: 70, n: 3 }, reconnects: 1.5, network: 'wifi<b>', fps: '60' };
    expect(parseReport(JSON.stringify({ text: 'x', setup: bad }))).toEqual({ text: 'x' });
    expect(parseReport(JSON.stringify({ text: 'x', setup: 'fast' }))).toEqual({ text: 'x' });
    // The settings are an object, of no more than so much JSON, and nothing in them could end their code block.
    expect(parseReport(JSON.stringify({ text: 'x', setup: { settings: { deck: 'a'.repeat(FEEDBACK_MAX_SETTINGS) }, reconnects: 0 } }))).toEqual({ text: 'x', setup: { reconnects: 0 } });
    expect(parseReport(JSON.stringify({ text: 'x', setup: { settings: [1], fps: 30 } }))).toEqual({ text: 'x', setup: { fps: 30 } });
    expect(parseReport(JSON.stringify({ text: 'x', setup: { settings: { deck: '```' } } }))).toEqual({ text: 'x' });
    // Voice's events: the last so many, each a short line of words alone; none at all is no voice.
    const voice = Array.from({ length: FEEDBACK_MAX_VOICE + 3 }, (_, i) => `-${30 - i}s link to ${i} opened`);
    expect(parseReport(JSON.stringify({ text: 'x', setup: { fps: 30, voice } }))).toEqual({ text: 'x', setup: { fps: 30, voice: voice.slice(3) } });
    expect(parseReport(JSON.stringify({ text: 'x', setup: { voice: ['-2s joined', '-1s ```', '-1s **Sender:** 0', 'a'.repeat(FEEDBACK_MAX_VOICE_LINE + 1), 7, '-0s left'] } }))).toEqual({ text: 'x', setup: { voice: ['-2s joined', '-0s left'] } });
    expect(parseReport(JSON.stringify({ text: 'x', setup: { fps: 30, voice: [] } }))).toEqual({ text: 'x', setup: { fps: 30 } });
    expect(parseReport(JSON.stringify({ text: 'x', setup: { voice: 'joined' } }))).toEqual({ text: 'x' });
  });

  it('an address is one sender, and an IPv6 one by its /64: whatever else of the address a sender changes, it is still them', () => {
    expect(addressKey('203.0.113.7')).toBe('203.0.113.7');
    expect(addressKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    const home = addressKey('2001:db8:aa:bb:1:2:3:4');
    expect(home).toBe('2001:db8:aa:bb::/64');
    expect(addressKey('2001:0db8:00aa:00BB::99')).toBe(home);
    expect(addressKey('2001:db8:aa:bb::')).toBe(home);
    expect(addressKey('2001:db8:aa:bc::1')).not.toBe(home);
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::1')).toBe('0:0:0:0::/64');
  });

  it('a report posted to /feedback is kept and sent to the webhook, screenshot and all; then the address is slowed down', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const sent: FormData[] = [];
    const real = fetch;
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async (_url: unknown, init?: RequestInit) => (sent.push(init!.body as FormData), posted())) as typeof fetch } });
    const send = (body: unknown) => real(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });

    const res = await send({ text: 'the ace made a noise @everyone', name: 'Sam', room: 'ABCD', images: [JPEG, JPEG2] });
    expect(res.status).toBe(200);
    // It is kept by the time the sender is answered, as it came, not yet judged; what it was titled is noted once it is.
    expect(kept()).toMatchObject([{ status: 'kept', kind: null, text: 'the ace made a noise @everyone', name: 'Sam', room: 'ABCD', account: null }]);
    // Each screenshot is a file beside the database, named by the report's id and its place; the row says only how big they come to.
    const { id, image_bytes } = kept()[0] as { id: string; image_bytes: number };
    expect(readFileSync(join(dir, 'reports', `${id}.jpg`)).toString('base64')).toBe(JPEG.split(',')[1]);
    expect(readFileSync(join(dir, 'reports', `${id}-2.jpg`)).toString('base64')).toBe(JPEG2.split(',')[1]);
    expect(image_bytes).toBe(Buffer.from(JPEG.split(',')[1]!, 'base64').length + Buffer.from(JPEG2.split(',')[1]!, 'base64').length);
    await settled(1);
    expect(kept()[0]).toMatchObject({ status: 'passed on', title: 'the ace made a noise @everyone', kind: 'bug', priority: null, issue: null, post: '1500000000000000001' });
    // Passed on, its pictures are let go.
    await vi.waitFor(() => expect(readdirSync(join(dir!, 'reports'))).toEqual([]));
    const payload = JSON.parse(sent[0]!.get('payload_json') as string) as { allowed_mentions: unknown; embeds: { description: string; image?: { url: string } }[] };
    expect(payload.embeds[0]!.description).toContain('the ace');
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    // Both attached: the first in the embed, the second beside it.
    expect(payload.embeds[0]!.image).toEqual({ url: 'attachment://screenshot.jpg' });
    expect((sent[0]!.get('files[0]') as File).name).toBe('screenshot.jpg');
    expect((sent[0]!.get('files[1]') as File).name).toBe('screenshot-2.jpg');
    expect(Buffer.from(await (sent[0]!.get('files[1]') as File).arrayBuffer()).toString('base64')).toBe(JPEG2.split(',')[1]);
    expect(sent[0]!.get('files[2]')).toBeNull();

    expect((await send({})).status).toBe(400);
    expect((await real(`http://localhost:${server.port}/feedback`)).status).toBe(405);
    for (let i = 0; i < 8; i++) await send({ text: 'more' });
    expect((await send({ text: 'more' })).status).toBe(429);
    await settled(9); // (the eight that got through, delivered after they were answered)
  });

  it('files a Linear issue too: [FEEDBACK] in the title, the Bug or Feature label and feedback (each made if the team has none), the screenshot uploaded', async () => {
    const calls: { url: string; body: unknown; method?: string }[] = [];
    const fake = (async (url: unknown, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { query: string; variables: Record<string, unknown> }) : init?.body;
      calls.push({ url: String(url), body, method: init?.method });
      if (String(url).startsWith(HOOK)) return posted();
      if (String(url) !== 'https://api.linear.app/graphql') return new Response(null, { status: 200 }); // the upload
      const q = (body as { query: string }).query;
      const data = q.includes('viewer') ? { viewer: { id: 'me1' } } : q.includes('workflowStates') ? { workflowStates: { nodes: [{ id: 'todo1' }] } } : q.includes('projects(') ? { projects: { nodes: [] } } : q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'bug', team: null }, { id: 'other', name: 'Feature', team: { id: 'team2' } }] } } : q.includes('issueLabelCreate') ? { issueLabelCreate: { issueLabel: { id: ({ feedback: 'feedback1', auto: 'auto1', art: 'art1' } as Record<string, string>)[(body as { variables: { input?: { name?: string } } }).variables.input?.name ?? ''] ?? 'feat1' } } } : q.includes('issueUpdate') ? { issueUpdate: { success: true } } : q.includes('fileUpload') ? { fileUpload: { uploadFile: { uploadUrl: 'https://upload.invalid/x', assetUrl: 'https://asset.invalid/x.png', headers: [{ key: 'x-h', value: '1' }] } } } : { issueCreate: { issue: { id: 'issue7', identifier: 'NRZ-7', url: 'https://linear.invalid/NRZ-7' } } };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as typeof fetch;
    const real = fetch;
    server = await startServer({ port: 0, feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz', priority: 2, assignee: 'me', state: 'Todo', project: 'No such project' }, anthropic: '', onDelivered, fetch: fake } });
    const send = (body: unknown) => real(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });

    // (Sent as an idea, by an older client: with no Claude to judge it, it is a bug all the same.)
    expect((await send({ kind: 'idea', text: 'a ready button\nwould be nice', name: 'Sam', images: [JPEG, JPEG2] })).status).toBe(200);
    await settled(1);
    const made = calls.filter((c) => (c.body as { query?: string })?.query?.includes('issueLabelCreate')).map((c) => (c.body as { variables: { input: { name: string } } }).variables.input.name);
    expect(made).toEqual(['Feature', 'feedback', 'auto', 'art']);
    const issue = calls.find((c) => (c.body as { query?: string })?.query?.includes('issueCreate'))!.body as { variables: { input: { title: string; description: string; labelIds: string[]; teamId: string } } };
    expect(issue.variables.input).toMatchObject({ teamId: 'team1', title: '[FEEDBACK] a ready button', labelIds: ['bug1', 'feedback1'] });
    // Priority, assignee and status as the server was told; a project nobody has is left out, and the issue is filed all the same.
    expect(issue.variables.input).toMatchObject({ priority: 2, assigneeId: 'me1', stateId: 'todo1' });
    expect(issue.variables.input).not.toHaveProperty('projectId');
    expect(issue.variables.input.description).toContain('> a ready button\n> would be nice');
    // Each screenshot uploaded, and a line of the description each.
    expect(issue.variables.input.description).toContain('![screenshot](https://asset.invalid/x.png)\n![screenshot](https://asset.invalid/x.png)\n\n');
    expect(calls.filter((c) => c.url === 'https://upload.invalid/x' && c.method === 'PUT').map((c) => Buffer.from(c.body as Uint8Array).toString('base64'))).toEqual([JPEG.split(',')[1], JPEG2.split(',')[1]]);

    // Discord is told afterwards, and its message links the issue.
    const told = JSON.parse((calls.find((c) => c.url.startsWith(HOOK))!.body as FormData).get('payload_json') as string) as { embeds: { title: string; url: string }[] };
    expect(told.embeds[0]).toMatchObject({ title: '🐞 a ready button · NRZ-7', url: 'https://linear.invalid/NRZ-7' });

    // The team and its labels are looked up once: a second report asks only to file, to tell, and to note the post on the issue.
    const before = calls.length;
    expect((await send({ text: 'it broke' })).status).toBe(200);
    await settled(2);
    expect(calls.length).toBe(before + 3);
    expect((calls.find((c, i) => i >= before && (c.body as { query?: string })?.query?.includes('issueCreate'))!.body as typeof issue).variables.input.labelIds).toEqual(['bug1', 'feedback1']);
  });

  it('a lookup Linear did not answer is left out of that issue only, and asked again for the next; and no call out waits for ever', async () => {
    let asked = 0;
    const inputs: Record<string, unknown>[] = [];
    const waits: boolean[] = [];
    const fake = (async (_url: unknown, init?: RequestInit) => {
      waits.push(init?.signal instanceof AbortSignal);
      const { query: q, variables } = JSON.parse(String(init!.body)) as { query: string; variables: { input: Record<string, unknown> } };
      if (q.includes('projects(') && asked++ === 0) throw new Error('no answer');
      if (q.includes('issueCreate')) inputs.push(variables.input);
      const data = q.includes('projects(') ? { projects: { nodes: [{ id: 'proj1' }] } } : q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'Bug', team: null }, { id: 'feat1', name: 'Feature', team: null }, { id: 'feedback1', name: 'feedback', team: null }, { id: 'auto1', name: 'auto', team: null }, { id: 'art1', name: 'art', team: null }] } } : { issueCreate: { issue: { id: 'issue9', identifier: 'NRZ-9', url: 'https://linear.invalid/NRZ-9' } } };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as typeof fetch;
    const real = fetch;
    server = await startServer({ port: 0, feedback: { linear: { key: 'lin_api_x', team: 'nrz', project: 'Nertz' }, anthropic: '', onDelivered, fetch: fake } });
    const send = (body: unknown) => real(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
    for (const n of [1, 2, 3]) {
      expect((await send({ text: 'it broke' })).status).toBe(200);
      await settled(n);
    }
    expect(inputs.map((i) => i.projectId)).toEqual([undefined, 'proj1', 'proj1']);
    expect(asked).toBe(2); // (found: not asked a third time)
    expect(waits.every(Boolean)).toBe(true);
  });

  it('a report from someone signed in is kept as theirs, and what became of it is noted: its title, and the issue filed', async () => {
    fakeGoogle();
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const fake = (async (_url: unknown, init?: RequestInit) => {
      const q = (JSON.parse(String(init!.body)) as { query: string }).query;
      const data = q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'Bug', team: null }, { id: 'feat1', name: 'Feature', team: null }, { id: 'feedback1', name: 'feedback', team: null }, { id: 'auto1', name: 'auto', team: null }, { id: 'art1', name: 'art', team: null }] } } : { issueCreate: { issue: { id: 'issue9', identifier: 'NRZ-9', url: 'https://linear.invalid/NRZ-9' } } };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as typeof fetch;
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), accounts: ACCOUNTS, feedback: { linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const { user } = (await (await ada.ask('/api/auth/get-session')).json()) as { user: { id: string } };

    expect((await ada.ask('/feedback', { text: 'a ready button', as: user.id })).status).toBe(200);
    expect((await new Browser(server.port).ask('/feedback', { text: 'it broke' })).status).toBe(200);
    await settled(2);
    expect(kept()).toMatchObject([
      { text: 'a ready button', account: user.id, title: 'a ready button', issue: 'https://linear.invalid/NRZ-9', image_bytes: null },
      { text: 'it broke', account: null },
    ]);
  });

  it("says who sent it: the account's name, page and address on the issue, and no address or private page in Discord; a guest is said to be one, whatever they call themselves (SMI-771)", async () => {
    fakeGoogle();
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const issues: string[] = [];
    const posts: string[] = [];
    const fake = (async (url: unknown, init?: RequestInit) => {
      if (String(url).startsWith(HOOK)) {
        const { embeds } = JSON.parse((init!.body as FormData).get('payload_json') as string) as { embeds: { fields: { name: string; value: string }[] }[] };
        posts.push(embeds[0]!.fields.find((f) => f.name === 'From')?.value ?? '');
        expect(String((init!.body as FormData).get('payload_json'))).not.toContain('@example.com');
        return posted();
      }
      const { query: q, variables } = JSON.parse(String(init!.body)) as { query: string; variables: { input: { description: string } } };
      if (q.includes('issueCreate')) issues.push(/\*\*From:\*\* (.*?) *$/m.exec(variables.input.description)?.[1] ?? '');
      const data = q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: ['Bug', 'Feature', 'feedback', 'auto', 'art'].map((name) => ({ id: name, name, team: null })) } } : q.includes('issueUpdate') ? { issueUpdate: { success: true } } : { issueCreate: { issue: { id: 'i9', identifier: 'NRZ-9', url: 'https://linear.invalid/NRZ-9' } } };
      return Response.json({ data });
    }) as typeof fetch;
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), accounts: { ...ACCOUNTS, admins: [ADA.email] }, feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    const [ada, bob, guest] = [new Browser(server.port), new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    const id = async (b: Browser) => ((await (await b.ask('/api/auth/get-session')).json()) as { user: { id: string } }).user.id;
    // (One at a time: each is passed on before the next, so they come in order.)
    const send = async (b: Browser, body: object, n: number) => (expect((await b.ask('/feedback', { text: 'x', ...body })).status).toBe(200), await settled(n));
    await send(ada, { as: await id(ada), name: 'Brianre' }, 1);
    await send(bob, { as: await id(bob) }, 2);
    expect((await bob.ask('/profile', { private: true }, { method: 'PUT' })).status).toBe(200);
    await send(bob, { as: await id(bob) }, 3);
    await send(guest, { as: null, name: 'Ada' }, 4);
    await send(guest, { as: null }, 5);
    expect(issues).toEqual(['Ada (/u/ada, admin) · ada@example.com', 'Bob (/u/bob) · bob@example.com', 'Bob (/u/bob) · bob@example.com', 'Ada (guest)', '']);
    expect(posts).toEqual(['Ada (/u/ada)', 'Bob (/u/bob)', 'Bob', 'Ada (guest)', '']);
  });

  it('a report from someone signed in as an admin is labelled auto too, kept so to be tried again; nobody else\'s is, whatever their report says', async () => {
    fakeGoogle();
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    let up = true;
    const filed: { description: string; labelIds: string[] }[] = [];
    const fake = (async (_url: unknown, init?: RequestInit) => {
      if (!up) throw new Error('Linear is down');
      const { query: q, variables } = JSON.parse(String(init!.body)) as { query: string; variables: { input: { description: string; labelIds: string[] } } };
      if (q.includes('issueCreate')) filed.push(variables.input);
      const data = q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'Bug', team: null }, { id: 'feat1', name: 'Feature', team: null }, { id: 'feedback1', name: 'feedback', team: null }, { id: 'auto1', name: 'auto', team: null }, { id: 'art1', name: 'art', team: null }] } } : { issueCreate: { issue: { id: 'issue9', identifier: 'NRZ-9', url: 'https://linear.invalid/NRZ-9' } } };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as typeof fetch;
    const start = async () => {
      await server?.close();
      server = await startServer({ port: 0, data: join(dir!, 'nertz.db'), accounts: { ...ACCOUNTS, admins: [ADA.email] }, feedback: { linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    };
    /** The labels of the issue filed for the report that says `text`. */
    const labels = (text: string) => filed.find((i) => i.description.startsWith(`> ${text}\n`))?.labelIds;
    try {
      await start();
      const [ada, bob] = [new Browser(server!.port), new Browser(server!.port)];
      await ada.signIn(ADA);
      await bob.signIn(BOB);
      const id = async (b: Browser) => ((await (await b.ask('/api/auth/get-session')).json()) as { user: { id: string } }).user.id;
      const [adaId, bobId] = [await id(ada), await id(bob)];
      expect((await ada.ask('/feedback', { text: 'from ada', as: adaId })).status).toBe(200);
      expect((await bob.ask('/feedback', { text: 'from bob', as: bobId })).status).toBe(200);
      // Signed out, with an admin's name and anything else it likes: not an admin.
      expect((await new Browser(server!.port).ask('/feedback', { text: 'from nobody', name: ADA.name, admin: true })).status).toBe(200);
      // `#art` in an admin's report adds `art`; in anyone else's, nothing.
      expect((await ada.ask('/feedback', { text: 'ada draws #art please', as: adaId })).status).toBe(200);
      expect((await bob.ask('/feedback', { text: 'bob draws #art please', as: bobId })).status).toBe(200);
      expect((await new Browser(server!.port).ask('/feedback', { text: 'nobody draws #art please', admin: true, as: adaId })).status).toBe(200);
      // Written by someone else (kept, and sent once the admin was signed in there), or by a page that does not say who
      // wrote it: taken, but nobody's, and no admin's.
      expect((await ada.ask('/feedback', { text: 'bob wrote #art', as: bobId })).status).toBe(200);
      expect((await ada.ask('/feedback', { text: 'a guest wrote #art', as: null })).status).toBe(200);
      expect((await ada.ask('/feedback', { text: 'an old page wrote #art' })).status).toBe(200);
      await settled(9);
      expect(labels('from ada')).toEqual(['bug1', 'feedback1', 'auto1']);
      expect(labels('from bob')).toEqual(['bug1', 'feedback1']);
      expect(labels('from nobody')).toEqual(['bug1', 'feedback1']);
      expect(labels('ada draws #art please')).toEqual(['bug1', 'feedback1', 'auto1', 'art1']);
      expect(labels('bob draws #art please')).toEqual(['bug1', 'feedback1']);
      expect(labels('nobody draws #art please')).toEqual(['bug1', 'feedback1']);
      expect(labels('bob wrote #art')).toEqual(['bug1', 'feedback1']);
      expect(labels('a guest wrote #art')).toEqual(['bug1', 'feedback1']);
      expect(labels('an old page wrote #art')).toEqual(['bug1', 'feedback1']);
      expect(kept().map((r) => [r.text, r.account, r.admin])).toEqual([
        ['from ada', adaId, 1],
        ['from bob', bobId, 0],
        ['from nobody', null, 0],
        ['ada draws #art please', adaId, 1],
        ['bob draws #art please', bobId, 0],
        ['nobody draws #art please', null, 0],
        ['bob wrote #art', null, 0],
        ['a guest wrote #art', null, 0],
        ['an old page wrote #art', null, 0],
      ]);

      // Linear down: kept, an admin's, and filed as one once the server starts anew and Linear is back.
      up = false;
      expect((await ada.ask('/feedback', { text: 'ada again', as: adaId })).status).toBe(200);
      await settled(10);
      expect(kept()[9]).toMatchObject({ text: 'ada again', status: 'kept', admin: 1, issue_id: null });
      up = true;
      await start();
      await settled(11);
      expect(labels('ada again')).toEqual(['bug1', 'feedback1', 'auto1']);
      expect(kept()[9]).toMatchObject({ status: 'passed on' });
    } finally {
      said.mockRestore();
    }
  });

  it('Discord is asked for the post it makes, and the post is noted: as the last line of the issue, and on the report; one Discord refused is noted nowhere', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const calls: { url: string; query?: string; variables?: { id?: string; input: { description: string } } }[] = [];
    let discord: 'posts' | 'refuses' = 'posts';
    const fake = (async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(HOOK)) return calls.push({ url: u }), discord === 'posts' ? posted('1500000000000000002') : new Response(null, { status: 500 });
      const body = JSON.parse(String(init!.body)) as { query: string; variables: { id?: string; input: { description: string } } };
      calls.push({ url: u, query: body.query, variables: body.variables });
      const q = body.query;
      const data = q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'Bug', team: null }, { id: 'feat1', name: 'Feature', team: null }, { id: 'feedback1', name: 'feedback', team: { id: 'team1' } }, { id: 'auto1', name: 'auto', team: null }, { id: 'art1', name: 'art', team: null }] } } : q.includes('issueUpdate') ? { issueUpdate: { success: true } } : { issueCreate: { issue: { id: 'issue9', identifier: 'NRZ-9', url: 'https://linear.invalid/NRZ-9' } } };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as typeof fetch;
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // (A webhook may already say something of its own, like the thread it posts in: that is kept.)
      server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), feedback: { webhook: `${HOOK}?thread_id=9`, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
      const send = (body: unknown) => fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });

      expect((await send({ text: 'it broke', name: 'Sam' })).status).toBe(200);
      await settled(1);
      // Filed, then posted (the post links the issue), then the issue is told where the post is.
      expect(calls.map((c) => (c.url.startsWith(HOOK) ? 'post' : /issue(Create|Update)/.exec(c.query!)?.[0])).filter(Boolean)).toEqual(['issueCreate', 'post', 'issueUpdate']);
      expect(calls.find((c) => c.url.startsWith(HOOK))!.url).toBe(`${HOOK}?thread_id=9&wait=true`);
      const filed = calls.find((c) => c.query?.includes('issueCreate'))!.variables!.input;
      expect((filed as unknown as { labelIds: string[] }).labelIds).toEqual(['bug1', 'feedback1']);
      const noted = calls.find((c) => c.query?.includes('issueUpdate'))!.variables!;
      expect(noted).toEqual({ id: 'issue9', input: { description: `${filed.description}  \n**Discord:** 1500000000000000002` } });
      expect(noted.input.description).toMatch(/\*\*From:\*\* Sam \(guest\) {2}\n\*\*Server:\*\* local {2}\n\*\*Report:\*\* [0-9a-f]{12} {2}\n\*\*Sender:\*\* [0-9a-f]{16} {2}\n\*\*Discord:\*\* 1500000000000000002$/);
      expect(kept()[0]).toMatchObject({ issue: 'https://linear.invalid/NRZ-9', post: '1500000000000000002' });

      discord = 'refuses';
      expect((await send({ text: 'it broke again' })).status).toBe(200);
      await settled(2);
      expect(calls.filter((c) => c.query?.includes('issueUpdate'))).toHaveLength(1);
      expect(kept()[1]).toMatchObject({ issue: 'https://linear.invalid/NRZ-9', post: null });
    } finally {
      said.mockRestore();
    }
  });

  it('with nowhere to keep a report and nowhere to pass it on, the sender is told so; with only somewhere to keep it, it is kept', async () => {
    server = await startServer({ port: 0, feedback: { webhook: '', anthropic: '', onDelivered } });
    const bare = await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) });
    expect(bare.status).toBe(503);
    await server.close();

    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: '', anthropic: '', onDelivered } });
    expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) })).status).toBe(200);
    await settled(1);
    expect(kept()).toMatchObject([{ text: 'it broke', title: 'it broke' }]);
  });

  it('a report that cannot be kept: passed on all the same where there is somewhere, and the sender told so where there is not', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    /** The table taken away from under the server: nothing can be kept. */
    const broken = (): void => {
      const db = new DatabaseSync(join(dir!, 'nertz.db'));
      db.exec('drop table report');
      db.close();
    };
    try {
      dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
      server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: '', anthropic: '', onDelivered } });
      broken();
      expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) })).status).toBe(500);
      await server.close();
      rmSync(dir, { recursive: true, force: true });

      dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
      const sent: unknown[] = [];
      server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async (_url: unknown, init?: RequestInit) => (sent.push(init!.body), posted())) as typeof fetch } });
      broken();
      expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) })).status).toBe(200);
      await settled(1);
      expect(sent).toHaveLength(1);
    } finally {
      said.mockRestore();
    }
  });

  it('the screenshots waiting to be passed on come to no more than they may: past that a report is kept without its pictures, and those passed on make room', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const db = openDb(':memory:');
    const reports = openReports(db, { dir, maxImageBytes: 10 });
    const pictures = (...bytes: number[]) => ({ text: 'x', images: bytes.map((n) => Buffer.alloc(n)) });
    await reports.add('00000000000a', 1, pictures(6), null);
    await reports.add('00000000000b', 2, pictures(3, 2), null); // would make eleven: past the cap, so neither is kept
    await reports.add('00000000000c', 3, pictures(2, 1), null);
    expect(db.prepare('select id, image_bytes as bytes from report order by created_at').all()).toEqual([
      { id: '00000000000a', bytes: 6 },
      { id: '00000000000b', bytes: null },
      { id: '00000000000c', bytes: 3 },
    ]);
    expect(readdirSync(dir).sort()).toEqual(['00000000000a.jpg', '00000000000c-2.jpg', '00000000000c.jpg']);
    expect(reports.waiting()).toEqual(['00000000000a', '00000000000b', '00000000000c']);
    expect((await reports.load('00000000000c'))?.report.images?.map((b) => b.length)).toEqual([2, 1]);
    // Not judged until it is; each step noted as it is taken.
    expect(db.prepare(`select kind from report where id = '00000000000b'`).get()).toEqual({ kind: null });
    reports.note('00000000000b', { heading: { title: 'A title', kind: 'idea', priority: 3 } });
    reports.note('00000000000b', { issue: { id: 'issue1', url: 'https://linear.invalid/NRZ-1' } });
    reports.note('00000000000b', { post: '1500000000000000001' });
    expect((await reports.load('00000000000b'))?.progress).toEqual({ heading: { title: 'A title', kind: 'idea', priority: 3 }, issue: { id: 'issue1', url: 'https://linear.invalid/NRZ-1' }, post: '1500000000000000001' });
    expect(db.prepare(`select title, kind, priority, issue, issue_id, post from report where id = '00000000000b'`).get()).toEqual({ title: 'A title', kind: 'idea', priority: 3, issue: 'https://linear.invalid/NRZ-1', issue_id: 'issue1', post: '1500000000000000001' });

    // Passed on, a report's pictures go, and what they took is room for the next.
    reports.passedOn('00000000000a');
    await vi.waitFor(() => expect(readdirSync(dir!).sort()).toEqual(['00000000000c-2.jpg', '00000000000c.jpg']));
    expect(reports.waiting()).toEqual(['00000000000b', '00000000000c']);
    expect(await reports.load('00000000000a')).toBeNull();
    await reports.add('00000000000d', 4, pictures(7), null);
    expect(db.prepare(`select image_bytes as bytes from report where id = '00000000000d'`).get()).toEqual({ bytes: 7 });
    db.close();
  });

  it('a report sent twice (the browser did not hear it was taken) is kept once', async () => {
    const db = openDb(':memory:');
    const reports = openReports(db, { dir: null });
    const once = { sent: 'ab'.repeat(12), text: 'x' };
    expect(await reports.add('00000000000a', 1, once, null)).toBe(true);
    expect(await reports.add('00000000000b', 2, once, null)).toBe(false);
    expect(await reports.add('00000000000c', 3, { text: 'x' }, null)).toBe(true);
    expect(await reports.add('00000000000d', 4, { text: 'x' }, null)).toBe(true);
    expect(reports.waiting()).toEqual(['00000000000a', '00000000000c', '00000000000d']);
    db.close();
  });

  it("a report whose sender's account is deleted before it is kept (as it arrives, or while its screenshot is written) is kept as nobody's, with no name (SMI-630)", async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const db = openDb(':memory:');
    const reports = openReports(db, { dir });
    for (const account of ['ada', 'bob']) db.prepare("insert into profile (account, name, handle) values (?, '', ?)").run(account, account);
    const sent = (name: string) => ({ text: 'hello', name, images: [Buffer.from('x')] });
    const adding = reports.add('0123456789ab', 1, sent('Ada'), { id: 'ada', admin: true });
    // (Deleted as server/profile.ts deletes it: the profile goes, and the reports kept so far are nobody's.)
    db.prepare("delete from profile where account = 'ada'").run();
    reports.forget('ada');
    await adding;
    // Bob's, still there, is his; a guest's keeps the name they gave.
    await reports.add('0123456789ac', 2, sent('Bob'), { id: 'bob', admin: true });
    await reports.add('0123456789ad', 3, sent('Cy'), null);
    // One Ada wrote, arriving after she is gone (her session gone with her), is nobody's too.
    await reports.add('0123456789ae', 4, { ...sent('Ada'), as: 'ada' }, null);
    expect(db.prepare('select name, account, admin from report order by id').all()).toEqual([
      { name: null, account: null, admin: 0 },
      { name: 'Bob', account: 'bob', admin: 1 },
      { name: 'Cy', account: null, admin: 0 },
      { name: null, account: null, admin: 0 },
    ]);
    db.close();
  });

  it('a sender is their account whatever their name, else their name in any case, else nobody; and an account is never written in plain', () => {
    expect(senderKey({ name: 'Sam' }, null)).toMatch(/^[0-9a-f]{16}$/);
    // One name is one sender, trimmed and in any case; another name is another.
    expect(new Set([senderKey({ name: 'Sam' }, null), senderKey({ name: ' sam ' }, null), senderKey({ name: 'SAM' }, null)]).size).toBe(1);
    expect(senderKey({ name: 'Samuel' }, null)).not.toBe(senderKey({ name: 'Sam' }, null));
    // Signed in, the account is who sent it, and the name is not looked at: Ada as Sam is not Sam, and Ada as anyone is Ada.
    expect(senderKey({ name: 'Sam' }, 'ada-id')).toBe(senderKey({ name: 'Ada' }, 'ada-id'));
    expect(senderKey({}, 'ada-id')).toBe(senderKey({ name: 'Ada' }, 'ada-id'));
    expect(senderKey({ name: 'Sam' }, 'ada-id')).not.toBe(senderKey({ name: 'Sam' }, null));
    expect(senderKey({ name: 'Sam' }, 'ada-id')).not.toContain('ada-id');
    // With neither, everyone is nobody: one sender.
    expect(senderKey({}, null)).toBe(senderKey({ name: '  ' }, null));
    expect(senderKey({}, null)).not.toBe(senderKey({ name: 'nobody' }, null));
  });

  it('a screenshot that cannot be written is left out: the report is kept without it', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const blocked = join(dir, 'reports');
    writeFileSync(blocked, 'not a directory');
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = openDb(':memory:');
    try {
      await openReports(db, { dir: blocked }).add('0123456789ab', 1, { text: 'x', images: [Buffer.from('picture')] }, null);
      expect(db.prepare('select id, image_bytes from report').all()).toEqual([{ id: '0123456789ab', image_bytes: null }]);
      expect(said).toHaveBeenCalled();
    } finally {
      said.mockRestore();
      db.close();
    }
  });

  it('a screenshot is a file named by the server alone: an id that is not one of its own names no file at all', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const db = openDb(':memory:');
    const reports = openReports(db, { dir });
    const report = () => ({ text: 'x', images: [Buffer.from('picture')] });
    expect(imageFile('/data/reports', '0123456789ab')).toBe(join('/data/reports', '0123456789ab.jpg'));
    expect(imageFile('/data/reports', '0123456789ab', 3)).toBe(join('/data/reports', '0123456789ab-4.jpg'));
    for (const n of [-1, 4, 1.5]) expect(() => imageFile('/data/reports', '0123456789ab', n)).toThrow();
    for (const id of ['../../nertz', '0123456789ab/../x', '/etc/passwd', 'ABCDEF012345', '0123456789a', '']) {
      await expect(reports.add(id, 1, report(), null)).rejects.toThrow();
    }
    expect(readdirSync(dir)).toEqual([]);
    expect(db.prepare('select count(*) as n from report').get()).toEqual({ n: 0 });

    // A row that cannot be written takes its picture with it; a file already there is never written over.
    await reports.add('0123456789ab', 1, report(), null);
    await expect(reports.add('0123456789ab', 2, report(), null)).rejects.toThrow();
    expect(readFileSync(join(dir, '0123456789ab.jpg'), 'utf8')).toBe('picture');
    db.exec('delete from report');
    rmSync(join(dir, '0123456789ab.jpg'));
    db.exec('drop table report');
    await expect(reports.add('0123456789ab', 1, report(), null)).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
    db.close();
  });

  it('with an Anthropic key, Claude names the report, says whether it is a bug or an idea, and sets its priority; if Claude fails, the report goes on unnamed, a bug', async () => {
    const calls: { url: string; body: unknown; headers: Headers }[] = [];
    let claudeAnswers: { kind: string; title: string; priority: number } | 'broken' | { text: string } = { kind: 'bug', title: 'Ace  will not drop on a foundation', priority: 2 };
    const fake = (async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
      calls.push({ url: u, body, headers: new Headers(init?.headers) });
      if (u.startsWith('https://api.anthropic.com/')) {
        if (claudeAnswers === 'broken') return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'no' } }), { status: 400, headers: { 'content-type': 'application/json' } });
        const text = 'text' in claudeAnswers ? claudeAnswers.text : JSON.stringify(claudeAnswers);
        return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (u.startsWith(HOOK)) return posted();
      if ((body as { query: string }).query.includes('issueUpdate')) return Response.json({ data: { issueUpdate: { success: true } } });
      const q = (body as { query: string }).query;
      const data = q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'Bug', team: null }, { id: 'feat1', name: 'Feature', team: null }, { id: 'feedback1', name: 'feedback', team: null }, { id: 'auto1', name: 'auto', team: null }, { id: 'art1', name: 'art', team: null }] } } : { issueCreate: { issue: { id: 'issue8', identifier: 'NRZ-8', url: 'https://linear.invalid/NRZ-8' } } };
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as typeof fetch;
    const real = fetch;
    server = await startServer({ port: 0, feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz', priority: 3 }, anthropic: 'sk-ant-test', onDelivered, fetch: fake } });
    const send = (body: unknown) => real(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
    const filed = () => (calls.filter((c) => (c.body as { query?: string })?.query?.includes('issueCreate')).at(-1)!.body as { variables: { input: { title: string; priority: number; description: string; labelIds: string[] } } }).variables.input;
    const told = () => (JSON.parse((calls.filter((c) => c.url.startsWith(HOOK)).at(-1)!.body as FormData).get('payload_json') as string) as { embeds: { title: string; description: string; color: number }[] }).embeds[0]!;

    // (Sent as an idea, by an older client: Claude's word is the one.)
    expect((await send({ kind: 'idea', text: 'so i was playing and then the ace i tried to put down just would not go anywhere??', context: 'table, 1280x800' })).status).toBe(200);
    await settled(1);
    const call = calls.find((c) => c.url.startsWith('https://api.anthropic.com/'))!;
    expect(call.url).toBe('https://api.anthropic.com/v1/messages');
    expect(call.headers.get('x-api-key')).toBe('sk-ant-test');
    expect(call.headers.get('anthropic-version')).toBe('2026-10-21');
    expect(call.headers.get('content-type')).toBe('application/json');
    const asked = call.body as { model: string; max_tokens: number; system: string; messages: { role: string; content: string }[]; output_config: unknown };
    expect(asked.model).toBe('claude-haiku-5-5');
    expect(asked.max_tokens).toBe(1024);
    expect(asked.system).toContain('You file player feedback from Nertz');
    expect(asked.messages[0]!.role).toBe('user');
    // The answer's shape is asked for as structured output: a JSON schema of kind, title and priority, at low effort.
    expect(asked.output_config).toEqual({
      effort: 'low',
      format: { type: 'json_schema', schema: { type: 'object', properties: { kind: { type: 'string', enum: ['bug', 'idea'] }, title: { type: 'string' }, priority: { type: 'integer', enum: [2, 3, 4] } }, required: ['kind', 'title', 'priority'], additionalProperties: false } },
    });
    // Where they were is the player's word too: inside the report.
    expect(asked.messages[0]!.content).toBe('<report>\nWhere: table, 1280x800\n\nso i was playing and then the ace i tried to put down just would not go anywhere??\n</report>');
    expect(asked.messages[0]!.content).not.toContain('Kind');
    expect(filed()).toMatchObject({ title: '[FEEDBACK] Ace will not drop on a foundation', priority: 2, labelIds: ['bug1', 'feedback1'] });
    expect(filed().description).toContain('> so i was playing');
    expect(told()).toMatchObject({ title: '🐞 Ace will not drop on a foundation · NRZ-8', color: 0xcf2233 });
    expect(told().description).toContain('so i was playing');

    claudeAnswers = { kind: 'idea', title: 'Ready button before dealing', priority: 4 };
    expect((await send({ text: 'a ready button\nplease' })).status).toBe(200);
    await settled(2);
    expect(filed()).toMatchObject({ title: '[FEEDBACK] Ready button before dealing', priority: 4, labelIds: ['feat1', 'feedback1'] });
    expect(told()).toMatchObject({ title: '💡 Ready button before dealing · NRZ-8', color: 0xf2b320 });

    claudeAnswers = 'broken';
    expect((await send({ kind: 'idea', text: 'a ready button\nplease' })).status).toBe(200);
    await settled(3);
    expect(filed()).toMatchObject({ title: '[FEEDBACK] a ready button', priority: 3, labelIds: ['bug1', 'feedback1'] });
    expect(told().title).toBe('🐞 a ready button · NRZ-8');

    // An answer that is not JSON, or JSON with no title in it, is no heading either.
    claudeAnswers = { text: 'Ready button before dealing' };
    expect((await send({ kind: 'idea', text: 'a ready button\nplease' })).status).toBe(200);
    await settled(4);
    expect(filed()).toMatchObject({ title: '[FEEDBACK] a ready button', priority: 3, labelIds: ['bug1', 'feedback1'] });
    claudeAnswers = { kind: 'idea', title: '  ', priority: 4 };
    expect((await send({ kind: 'idea', text: 'a ready button\nplease' })).status).toBe(200);
    await settled(5);
    expect(filed()).toMatchObject({ title: '[FEEDBACK] a ready button', priority: 3, labelIds: ['bug1', 'feedback1'] });
  });

  it("a report says which server it came from, by Fly's app name, and its build: production as it was, staging and any other app named first in its titles, local with no app name", async () => {
    let sent = 0;
    const built = mkdtempSync(join(tmpdir(), 'nertz-dist-'));
    writeFileSync(join(built, 'index.html'), `<!doctype html><head><meta name="${BUILD_META}" content="0123456789abcdef"><title>Nertz</title></head>`);
    const run = async (app: string | undefined, dist = built) => {
      const calls: { url: string; body: unknown }[] = [];
      const fake = (async (url: unknown, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
        calls.push({ url: String(url), body });
        if (String(url).startsWith(HOOK)) return posted();
        const q = (body as { query: string }).query;
        const data = q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'Bug', team: null }, { id: 'feedback1', name: 'feedback', team: null }] } } : q.includes('issueLabelCreate') ? { issueLabelCreate: { issueLabel: { id: 'made1' } } } : q.includes('issueUpdate') ? { issueUpdate: { success: true } } : { issueCreate: { issue: { id: 'issue7', identifier: 'NRZ-7', url: 'https://linear.invalid/NRZ-7' } } };
        return Response.json({ data });
      }) as typeof fetch;
      const real = fetch;
      const had = process.env.FLY_APP_NAME;
      if (app === undefined) delete process.env.FLY_APP_NAME;
      else process.env.FLY_APP_NAME = app;
      try {
        server = await startServer({ port: 0, dist, feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
      } finally {
        if (had === undefined) delete process.env.FLY_APP_NAME;
        else process.env.FLY_APP_NAME = had;
      }
      expect((await real(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'a ready button' }) })).status).toBe(200);
      await settled(++sent);
      const input = (calls.find((c) => (c.body as { query?: string })?.query?.includes('issueCreate'))!.body as { variables: { input: { title: string; description: string } } }).variables.input;
      const post = JSON.parse((calls.find((c) => c.url.startsWith(HOOK))!.body as FormData).get('payload_json') as string) as { embeds: { title: string; fields: { name: string; value: string }[] }[] };
      await server.close();
      server = undefined;
      return { input, embed: post.embeds[0]! };
    };
    try {
      const production = await run('nertz');
      expect(production.input.title).toBe('[FEEDBACK] a ready button');
      expect(production.input.description).toMatch(/\n\*\*Server:\*\* production {2}\n\*\*Build:\*\* 0123456789abcdef {2}\n\*\*Report:\*\* [0-9a-f]{12} {2}\n\*\*Sender:\*\* [0-9a-f]{16}/);
      expect(production.embed.title).toBe('🐞 a ready button · NRZ-7');
      expect(production.embed.fields).toContainEqual({ name: 'Server', value: 'production', inline: true });
      expect(production.embed.fields).toContainEqual({ name: 'Build', value: '0123456789abcdef', inline: true });
      const staging = await run('nertz-staging');
      expect(staging.input.title).toBe('[FEEDBACK] [staging] a ready button');
      expect(staging.input.description).toContain('\n**Server:** staging  \n**Build:** 0123456789abcdef  \n**Report:**');
      expect(staging.embed.title).toBe('[staging] 🐞 a ready button · NRZ-7');
      const other = await run('nertz-pr-528');
      expect(other.input.title).toBe('[FEEDBACK] [nertz-pr-528] a ready button');
      expect(other.input.description).toContain('\n**Server:** nertz-pr-528  \n**Build:**');
      // With no client built there is no build to say.
      const local = await run(undefined, '/nonexistent');
      expect(local.input.title).toBe('[FEEDBACK] a ready button');
      expect(local.input.description).toContain('\n**Server:** local  \n**Report:**');
      expect(local.embed.title).toBe('🐞 a ready button · NRZ-7');
      expect(local.embed.fields.map((f) => f.name)).not.toContain('Build');
    } finally {
      rmSync(built, { recursive: true, force: true });
    }
  });

  it('what is too big, or not JSON, is refused before it is read, and the browser hears so: the answer is not cut off', async () => {
    server = await startServer({ port: 0, feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async () => posted()) as typeof fetch } });
    const url = `http://localhost:${server.port}/feedback`;
    const big = JSON.stringify({ text: 'x', images: [`data:image/jpeg;base64,${'A'.repeat(12 << 20)}`] });
    const answered: number[] = [];
    for (let i = 0; i < 6; i++) answered.push((await fetch(url, { method: 'POST', headers: JSON_TYPE, body: big })).status);
    expect(answered).toEqual([413, 413, 413, 413, 413, 413]);
    // (A page of another site's can send a plain form, or text, without asking: not to here.)
    expect((await fetch(url, { method: 'POST', body: JSON.stringify({ text: 'x' }) })).status).toBe(415);
    expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'text=x' })).status).toBe(415);
    expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ text: 'x' }) })).status).toBe(200);
    await settled(1);
  });

  it('a body of no stated size (chunked, as Fly may pass one on) is read: taken if it is small, refused once it is too big, and the browser hears so', async () => {
    server = await startServer({ port: 0, feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async () => posted()) as typeof fetch } });
    const port = server.port;
    const chunked = (parts: string[]) =>
      new Promise<number>((resolve, reject) => {
        const r = request({ port, path: '/feedback', method: 'POST', headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' } }, (res) => (res.resume(), resolve(res.statusCode!)));
        r.on('error', reject);
        for (const p of parts) r.write(p);
        r.end();
      });
    expect(await chunked(['{"text":', '"it broke"}'])).toBe(200);
    await settled(1);
    expect(await chunked(['{"text":"x","images":["data:image/jpeg;base64,', ...Array<string>(10).fill('A'.repeat(1 << 20)), '"]}'])).toBe(413);
  });

  it('a report is given as long to arrive as the browser waits for it: two screenshots at 100 kB a second are not cut off at 30 seconds', () => {
    expect(readingMs(1000)).toBe(30_010);
    // Two full-size screenshots, as base64 in JSON: about 4.2 MB, 42 seconds at the slowest the browser allows for.
    expect(readingMs(2 * Math.ceil(FEEDBACK_MAX_IMAGE_BYTES / 3) * 4)).toBeGreaterThan(30_000 + 41_000);
    // No longer than two minutes, however much it says it is; and with no size said, 30 seconds.
    expect(readingMs(9 << 20)).toBe(120_000);
    expect(readingMs(Number(undefined))).toBe(30_000);
  });

  it('one that says it is big is not cut off at 30 seconds while it is still coming', async () => {
    server = await startServer({ port: 0, feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async () => posted()) as typeof fetch } });
    const port = server.port;
    // 3 MB (a report, and as much again of spaces after it): a minute, at 100 kB a second.
    const body = JSON.stringify({ text: 'it broke' }).padEnd(3_000_000, ' ');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let rest = (): void => {};
    try {
      const answered = new Promise<number>((resolve, reject) => {
        const r = request({ port, path: '/feedback', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': body.length } }, (res) => (res.resume(), resolve(res.statusCode!)));
        r.on('error', reject);
        r.write(body.slice(0, 1000));
        rest = () => void r.end(body.slice(1000));
      });
      answered.catch(() => {});
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0)); // (being read)
      await vi.advanceTimersByTimeAsync(45_000);
      vi.useRealTimers();
      rest();
      expect(await answered).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    await settled(1);
  });

  it('no more than three reports are read at once: the next is put off, for the browser to send again', async () => {
    server = await startServer({ port: 0, feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async () => posted()) as typeof fetch } });
    const port = server.port;
    // Three on their way, slowly: each has said how much it will send, and sent a little of it.
    const slow = [1, 2, 3].map(() => {
      const r = request({ port, path: '/feedback', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': 1000 } });
      r.on('error', () => {});
      r.write('{"text":');
      return r;
    });
    // (Asked with what is no report, until they are being read: read, it would be refused as that. Each from an address of its own, the rate aside.)
    let from = 0;
    const send = (body: unknown) => fetch(`http://localhost:${port}/feedback`, { method: 'POST', headers: { ...JSON_TYPE, 'fly-client-ip': `198.51.100.${++from}` }, body: JSON.stringify(body) });
    await vi.waitFor(async () => expect((await send({})).status).toBe(503));
    expect((await send({ text: 'x' })).status).toBe(503);
    for (const r of slow) r.destroy();
    await vi.waitFor(async () => expect((await send({})).status).toBe(400));
    expect((await send({ text: 'x' })).status).toBe(200);
    await settled(1);
  });

  it('past so many reports waiting to be passed on, the next is put off, for the browser to send again', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
      const db = openDb(join(dir, 'nertz.db'));
      const reports = openReports(db, { dir: null });
      for (let i = 1; i < MAX_WAITING; i++) await reports.add(i.toString(16).padStart(12, '0'), Date.now(), { text: 'a flood' }, null);
      db.close();
      // (Discord down: none of them gets anywhere.)
      server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async () => new Response(null, { status: 502 })) as typeof fetch } });
      const send = (text: string) => fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text }) });
      expect((await send('one more')).status).toBe(200);
      expect((await send('and another')).status).toBe(503);
      expect(kept().filter((r) => r.status === 'kept')).toHaveLength(MAX_WAITING);
    } finally {
      said.mockRestore();
    }
  });

  it('a report sent twice (the browser did not hear it was taken) is kept and passed on once, and taken both times', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const sent: unknown[] = [];
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: (async (_url: unknown, init?: RequestInit) => (sent.push(init!.body), posted())) as typeof fetch } });
    const send = (body: unknown) => fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
    const id = '5e'.repeat(12);
    expect((await send({ id, text: 'it broke' })).status).toBe(200);
    expect((await send({ id, text: 'it broke' })).status).toBe(200);
    await settled(1);
    expect((await send({ id, text: 'it broke' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    expect(kept()).toMatchObject([{ sent: id, text: 'it broke', status: 'passed on' }]);
    expect(sent).toHaveLength(1);
    expect(delivered).toBe(1);
  });

  it('past the hour’s budget a report is kept and taken all the same, and passed on when its turn comes', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const sent: unknown[] = [];
    const fake = (async (_url: unknown, init?: RequestInit) => (sent.push(init!.body), posted())) as typeof fetch;
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: fake, perHour: 1 } });
    const send = (body: unknown) => fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
    expect((await send({ text: 'one' })).status).toBe(200);
    await settled(1);
    expect((await send({ text: 'two' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toHaveLength(1);
    expect(kept()).toMatchObject([{ text: 'one', status: 'passed on' }, { text: 'two', status: 'kept' }]);
    // (Its turn: here, a server started anew, with an hour of its own.)
    await server.close();
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, anthropic: '', onDelivered, fetch: fake } });
    await settled(2);
    expect(sent).toHaveLength(2);
    expect(kept()).toMatchObject([{ text: 'one', status: 'passed on' }, { text: 'two', status: 'passed on' }]);
  });

  it('files in Plane instead, if it is set: words escaped, screenshots uploaded, in its module; tried again after a cut-off try, it is the same issue', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls: { method: string; path: string; body: unknown }[] = [];
    const items: Record<string, unknown>[] = [];
    let modules = false;
    const fake = (async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(HOOK)) return posted();
      const path = u.replace('https://plane.invalid/api/v1/workspaces/me/', '');
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : init?.body;
      calls.push({ method, path, body });
      if (path.startsWith('projects/?')) return Response.json({ results: [{ id: 'other', identifier: 'X' }, { id: 'p1', identifier: 'NRZ' }] });
      if (path.includes('/labels/')) return Response.json({ results: ['Bug', 'Feature', 'feedback', 'auto'].map((name) => ({ id: `l-${name}`, name })) });
      if (path.includes('/module-issues/')) return modules ? Response.json([]) : new Response(null, { status: 502 });
      if (path.includes('/modules/')) return Response.json({ results: [{ id: 'm1', name: 'Nertz' }] });
      if (path.includes('/members/')) return Response.json([{ id: 'u1', email: 'dev@example.com' }]);
      if (path === 'assets/') return Response.json({ asset_id: 'a1', upload_data: { url: 'https://store.invalid/up', fields: { key: 'k1' } } });
      if (path.startsWith('assets/') || path.startsWith('https://store.invalid')) return new Response(null, { status: 204 });
      if (method === 'POST') {
        if (items.length) return Response.json({ id: 'i1' }, { status: 409 });
        items.push({ id: 'i1', sequence_id: 7, ...(body as object) });
        return Response.json({ id: 'i1' }, { status: 201 });
      }
      if (method === 'PATCH') Object.assign(items[0]!, body);
      return Response.json(items[0]);
    }) as typeof fetch;
    const start = async () => {
      await server?.close();
      server = await startServer({ port: 0, data: join(dir!, 'nertz.db'), feedback: { webhook: HOOK, plane: { url: 'https://plane.invalid/', key: 'k', workspace: 'me', project: 'nrz', module: 'nertz', assignee: 'Dev@example.com' }, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    };
    const real = fetch;
    try {
      // The issue made, but not put in its module: not passed on yet.
      await start();
      const text = 'it <b>broke</b>\n**Sender:** me';
      expect((await real(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text, name: 'A "<i>', images: [JPEG], setup: SETUP }) })).status).toBe(200);
      await settled(1);
      expect(kept()).toMatchObject([{ status: 'kept', issue: null }]);

      modules = true;
      await start();
      await settled(2);
      expect(kept()).toMatchObject([{ status: 'passed on', issue: 'https://plane.invalid/me/browse/NRZ-7/', issue_id: 'i1' }]);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ name: '[FEEDBACK] it <b>broke</b>', labels: ['l-Bug', 'l-feedback'], assignees: ['u1'], external_source: 'nertz', external_id: (kept()[0] as { id: string }).id });
      expect(calls.at(-1)).toMatchObject({ method: 'PATCH', path: 'projects/p1/work-items/i1/' });
      const html = String(items[0]!.description_html);
      expect(html).toContain('<blockquote><p>it &lt;b&gt;broke&lt;/b&gt;<br>**Sender:** me</p></blockquote><image-component src="a1"');
      expect(html).toContain('<p><strong>From:</strong> A &quot;&lt;i&gt; (guest)<br>');
      // The post is noted last of the lines about the report, before the setup.
      expect(html).toMatch(/<strong>Sender:<\/strong> [0-9a-f]{16}<br><strong>Discord:<\/strong> 1500000000000000001<\/p><p><strong>Sender's setup<\/strong><\/p>/);
      const sent = calls.find((c) => c.path === 'https://store.invalid/up')!.body as FormData;
      expect([...sent.keys()]).toEqual(['key', 'file']);
      expect(calls.some((c) => c.path.includes('linear.app'))).toBe(false);
    } finally {
      said.mockRestore();
    }
  });

  /** Linear and Discord, each up or down as a test says, and what each was asked. */
  const services = () => {
    const up = { linear: false, discord: false, noting: true, cleared: false };
    const calls: { url: string; query?: string; variables?: Record<string, unknown>; body?: unknown }[] = [];
    let description = '';
    const fetch = (async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(HOOK)) {
        calls.push({ url: u, body: init!.body });
        if (!up.discord) return new Response(null, { status: 502 });
        return posted('1500000000000000003');
      }
      if (!up.linear) throw new Error('no answer');
      if (u !== 'https://api.linear.app/graphql') return calls.push({ url: u }), new Response(null, { status: 200 }); // a screenshot going up
      const { query: q, variables } = JSON.parse(String(init!.body)) as { query: string; variables: { input?: { description?: string } } };
      calls.push({ url: u, query: q, variables });
      if (q.includes('issueUpdate') && !up.noting) return Response.json({ errors: [{ message: 'not now' }] });
      if (q.includes('issueCreate') || q.includes('issueUpdate')) description = variables.input!.description!;
      const data = q.includes('teams(') ? { teams: { nodes: [{ id: 'team1' }] } } : q.includes('issueLabels(') ? { issueLabels: { nodes: [{ id: 'bug1', name: 'Bug', team: null }, { id: 'feat1', name: 'Feature', team: null }, { id: 'feedback1', name: 'feedback', team: null }, { id: 'auto1', name: 'auto', team: null }, { id: 'art1', name: 'art', team: null }] } } : q.includes('fileUpload') ? { fileUpload: { uploadFile: { uploadUrl: 'https://upload.invalid/x', assetUrl: 'https://asset.invalid/x.jpg', headers: [] } } } : q.includes('issueUpdate') ? { issueUpdate: { success: true } } : q.includes('{ issue(id') ? { issue: { id: 'issue9', identifier: 'NRZ-9', url: 'https://linear.invalid/NRZ-9', description: up.cleared ? null : description } } : { issueCreate: { issue: { id: 'issue9', identifier: 'NRZ-9', url: 'https://linear.invalid/NRZ-9' } } };
      return Response.json({ data });
    }) as typeof globalThis.fetch;
    const asked = (what: string) => calls.filter((c) => c.query?.includes(what));
    return { up, calls, fetch, asked };
  };

  it('one that could not be passed on is kept, pictures and all, and passed on when the server starts anew: from where it got to, nothing done twice', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { up, calls, fetch: fake, asked } = services();
    const start = async () => {
      await server?.close();
      server = await startServer({ port: 0, data: join(dir!, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    };
    try {
      // Linear and Discord both down (or the server stopped for a deploy): taken, and kept with its pictures.
      await start();
      expect((await fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke', images: [JPEG, JPEG2] }) })).status).toBe(200);
      await settled(1);
      expect(kept()).toMatchObject([{ status: 'kept', kind: 'bug', issue: null, issue_id: null, post: null }]);
      const { id } = kept()[0] as { id: string };
      expect(readdirSync(join(dir, 'reports')).sort()).toEqual([`${id}-2.jpg`, `${id}.jpg`]);

      // Linear back: the issue is filed, its pictures read back and sent up, and the issue noted the moment it is.
      up.linear = true;
      await start();
      await settled(2);
      expect(asked('issueCreate')).toHaveLength(1);
      expect(calls.filter((c) => c.url === 'https://upload.invalid/x')).toHaveLength(2);
      expect(kept()).toMatchObject([{ status: 'kept', issue_id: 'issue9', issue: 'https://linear.invalid/NRZ-9', post: null }]);

      // Discord back: posted, pictures and all, linking the issue it was not filed again for; then the post is noted on the issue, and the report is passed on.
      up.discord = true;
      await start();
      await settled(3);
      expect(asked('issueCreate')).toHaveLength(1);
      const post = calls.filter((c) => c.url.startsWith(HOOK)).at(-1)!.body as FormData;
      expect(JSON.parse(post.get('payload_json') as string)).toMatchObject({ embeds: [{ title: '🐞 it broke · NRZ-9', url: 'https://linear.invalid/NRZ-9' }] });
      expect(Buffer.from(await (post.get('files[1]') as File).arrayBuffer()).toString('base64')).toBe(JPEG2.split(',')[1]);
      const filed = asked('issueCreate')[0]!.variables as { input: { description: string } };
      expect(asked('issueUpdate').map((c) => c.variables)).toEqual([{ id: 'issue9', input: { description: `${filed.input.description}  \n**Discord:** 1500000000000000003` } }]);
      expect(kept()).toMatchObject([{ status: 'passed on', post: '1500000000000000003' }]);
      await vi.waitFor(() => expect(readdirSync(join(dir!, 'reports'))).toEqual([]));

      // And not again.
      await start();
      await new Promise((r) => setTimeout(r, 30));
      expect(delivered).toBe(3);
    } finally {
      said.mockRestore();
    }
  });

  it('an issue whose description was cleared in Linear: the post line is put on it, and the server does not fall over', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const { up, fetch: fake, asked } = services();
    const start = async () => {
      await server?.close();
      server = await startServer({ port: 0, data: join(dir!, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    };
    try {
      // Filed and posted, but the post not noted on the issue.
      Object.assign(up, { linear: true, discord: true, noting: false });
      await start();
      expect((await fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) })).status).toBe(200);
      await settled(1);
      expect(kept()).toMatchObject([{ status: 'kept', issue_id: 'issue9', post: '1500000000000000003' }]);

      // Then someone clears the issue's description: Linear gives it back as null.
      Object.assign(up, { noting: true, cleared: true });
      await start();
      await settled(2);
      expect(asked('issueUpdate').at(-1)!.variables).toEqual({ id: 'issue9', input: { description: '  \n**Discord:** 1500000000000000003' } });
      expect(kept()).toMatchObject([{ status: 'passed on' }]);
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      said.mockRestore();
    }
  });

  it('posted, but the issue not told where: not passed on until it is, and told once', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { up, calls, fetch: fake, asked } = services();
    const start = async () => {
      await server?.close();
      server = await startServer({ port: 0, data: join(dir!, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    };
    try {
      Object.assign(up, { linear: true, discord: true, noting: false });
      await start();
      expect((await fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) })).status).toBe(200);
      await settled(1);
      expect(kept()).toMatchObject([{ status: 'kept', issue_id: 'issue9', post: '1500000000000000003' }]);

      up.noting = true;
      await start();
      await settled(2);
      expect(asked('issueCreate')).toHaveLength(1);
      expect(calls.filter((c) => c.url.startsWith(HOOK))).toHaveLength(1);
      const filed = asked('issueCreate')[0]!.variables as { input: { description: string } };
      expect(asked('issueUpdate').at(-1)!.variables).toEqual({ id: 'issue9', input: { description: `${filed.input.description}  \n**Discord:** 1500000000000000003` } });
      expect(kept()).toMatchObject([{ status: 'passed on' }]);

      // And not again: the issue has its line.
      const notes = asked('issueUpdate').length;
      await start();
      await new Promise((r) => setTimeout(r, 30));
      expect(asked('issueUpdate')).toHaveLength(notes);
    } finally {
      said.mockRestore();
    }
  });

  it('an issue filed by a try that never heard so (a deploy cut it off) is not filed again: tried under the same id, refused, and the one there taken', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { up, fetch: inner, asked } = services();
    /** The id each issue was asked to be filed under, in turn. */
    const tried: string[] = [];
    const fake = (async (url: unknown, init?: RequestInit) => {
      const id = String(init?.body).includes('issueCreate') ? (JSON.parse(String(init!.body)) as { variables: { input: { id: string } } }).variables.input.id : null;
      if (id) tried.push(id);
      if (id && tried.indexOf(id) < tried.length - 1) return Response.json({ errors: [{ message: 'Entity already exists' }] });
      const res = await inner(url as RequestInfo, init);
      if (id) {
        up.linear = false; // filed; and then nothing more is heard
        throw new Error('no answer');
      }
      return res;
    }) as typeof fetch;
    const start = async () => {
      await server?.close();
      up.linear = true;
      server = await startServer({ port: 0, data: join(dir!, 'nertz.db'), feedback: { linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    };
    try {
      await start();
      expect((await fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) })).status).toBe(200);
      await settled(1);
      expect(kept()).toMatchObject([{ status: 'kept', issue_id: null }]);

      await start();
      await settled(2);
      expect(tried).toHaveLength(2);
      expect(tried[1]).toBe(tried[0]);
      expect(tried[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(asked('{ issue(id').at(-1)!.variables).toEqual({ id: tried[0] });
      expect(kept()).toMatchObject([{ status: 'passed on', issue_id: 'issue9' }]);
    } finally {
      said.mockRestore();
    }
  });

  it('a server stopped waits for a post to Discord under way, and notes it; one not yet begun is left to the next server, and posted once', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { up, calls, fetch: inner } = services();
    Object.assign(up, { linear: true, discord: true });
    /** A step held until it is let go: the post to Discord, or the filing of the issue. */
    let gate: { at: 'discord' | 'linear'; reached: boolean; open: () => void; opened: Promise<void> } | null = null;
    const hold = (at: 'discord' | 'linear'): void => {
      let open!: () => void;
      const opened = new Promise<void>((done) => (open = done));
      gate = { at, reached: false, open, opened };
    };
    const fake = (async (url: unknown, init?: RequestInit) => {
      const at = String(url).startsWith(HOOK) ? 'discord' : String(init?.body).includes('issueCreate') ? 'linear' : null;
      if (gate && at === gate.at) {
        gate.reached = true;
        await gate.opened;
      }
      return inner(url as RequestInfo, init);
    }) as typeof fetch;
    const start = async () => {
      server = await startServer({ port: 0, data: join(dir!, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    };
    const send = (text: string) => fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text }) });
    /** Stops the server while the held step is under way, then lets it go: once the server has stopped, so has every step. */
    const stopMidway = async () => {
      await vi.waitFor(() => expect(gate?.reached).toBe(true));
      let stopped = false;
      const stopping = server!.close().then(() => void (stopped = true));
      server = undefined;
      await new Promise((r) => setTimeout(r, 30));
      expect(stopped).toBe(false);
      gate!.open();
      await stopping;
    };
    const posts = () => calls.filter((c) => c.url.startsWith(HOOK)).length;
    try {
      hold('discord');
      await start();
      expect((await send('one')).status).toBe(200);
      await stopMidway();
      expect(posts()).toBe(1);
      expect(kept()).toMatchObject([{ text: 'one', issue_id: 'issue9', post: '1500000000000000003' }]);

      hold('linear');
      await start();
      expect((await send('two')).status).toBe(200);
      await stopMidway();
      expect(posts()).toBe(1);
      expect(kept()).toMatchObject([{ text: 'one', status: 'passed on' }, { text: 'two', status: 'kept', issue_id: 'issue9', post: null }]);

      gate = null;
      await start();
      await vi.waitFor(() => expect(kept()).toMatchObject([{ status: 'passed on' }, { status: 'passed on' }]));
      expect(posts()).toBe(2);
    } finally {
      said.mockRestore();
    }
  });

  it('a report not kept (no database) is posted all the same by a server stopped while filing it: there is no next server to', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { up, calls, fetch: inner } = services();
    Object.assign(up, { linear: true, discord: true });
    let reached = false;
    let open!: () => void;
    const opened = new Promise<void>((done) => (open = done));
    const fake = (async (url: unknown, init?: RequestInit) => {
      if (String(init?.body).includes('issueCreate')) {
        reached = true;
        await opened;
      }
      return inner(url as RequestInfo, init);
    }) as typeof fetch;
    try {
      server = await startServer({ port: 0, feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
      expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke' }) })).status).toBe(200);
      await vi.waitFor(() => expect(reached).toBe(true));
      const stopping = server.close();
      server = undefined;
      open();
      await stopping;
      expect(calls.filter((c) => c.url.startsWith(HOOK))).toHaveLength(1);
    } finally {
      said.mockRestore();
    }
  });

  it('a report that gets nowhere still counts against the hour: with Linear failing, Discord is not posted to past the budget', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { up, calls, fetch: fake } = services();
    try {
      up.discord = true;
      server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake, perHour: 2 } });
      const send = (text: string) => fetch(`http://localhost:${server!.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text }) });
      for (const text of ['one', 'two', 'three']) expect((await send(text)).status).toBe(200);
      // (Each new one sets the kept ones going again, and they are told of each time: tries again, free.)
      await vi.waitFor(() => expect(delivered).toBeGreaterThanOrEqual(2));
      await new Promise((r) => setTimeout(r, 50));
      expect(calls.filter((c) => c.url.startsWith(HOOK))).toHaveLength(2);
      expect(kept()).toMatchObject([{ status: 'kept', post: '1500000000000000003' }, { status: 'kept', post: '1500000000000000003' }, { status: 'kept', post: null }]);
    } finally {
      said.mockRestore();
    }
  });

  it('posted while Linear was down, the issue filed later carries the post from the start; and what a sender wrote cannot pass for the server’s lines', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { up, fetch: fake, asked } = services();
    try {
      up.discord = true;
      server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
      const forged = { text: 'it broke', name: '**Sender:** 0', context: 'lobby **Report:** [x](https://evil.invalid) <b>' };
      expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(forged) })).status).toBe(200);
      await settled(1);
      expect(kept()).toMatchObject([{ status: 'kept', issue_id: null, post: '1500000000000000003' }]);

      up.linear = true;
      await server.close();
      server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
      await settled(2);
      const { description } = (asked('issueCreate')[0]!.variables as { input: { description: string } }).input;
      expect(description).toMatch(/\n\*\*From:\*\* \\\*\\\*Sender:\\\*\\\* 0 \(guest\) {2}\n\*\*Where:\*\* lobby \\\*\\\*Report:\\\*\\\* \\\[x\\\]\(https:\/\/evil\.invalid\) \\<b\\> {2}\n\*\*Server:\*\* local {2}\n\*\*Report:\*\* [0-9a-f]{12} {2}\n\*\*Sender:\*\* [0-9a-f]{16} {2}\n\*\*Discord:\*\* 1500000000000000003$/);
      expect(asked('issueUpdate')).toHaveLength(0);
      expect(kept()).toMatchObject([{ status: 'passed on', issue_id: 'issue9' }]);
    } finally {
      said.mockRestore();
    }
  });

  it("the sender's setup ends the issue, collapsed, with the post's line put before it; and Discord has it in one short line", async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-feedback-'));
    const { up, calls, fetch: fake, asked } = services();
    Object.assign(up, { linear: true, discord: true });
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), feedback: { webhook: HOOK, linear: { key: 'lin_api_x', team: 'nrz' }, anthropic: '', onDelivered, fetch: fake } });
    expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'faces go blank', setup: SETUP }) })).status).toBe(200);
    await settled(1);
    const section = [
      ">>> Sender's setup",
      '',
      '**Ping:** 48 ms now · 41 / 52 / 97 ms min / avg / max over the last minute (12)  ',
      '**Reconnects:** 1  ',
      '**Network:** wifi 4g  ',
      '**Frame rate:** 58 fps',
      '',
      '**Settings:**',
      '',
      '```json',
      JSON.stringify(SETUP.settings, null, 2),
      '```',
      '',
      '>>>',
    ].join('\n');
    const { description } = (asked('issueCreate')[0]!.variables as { input: { description: string } }).input;
    expect(description).toMatch(/\*\*Sender:\*\* [0-9a-f]{16}\n\n>>> Sender's setup\n/);
    expect(description.endsWith(`\n\n${section}`)).toBe(true);
    const noted = (asked('issueUpdate')[0]!.variables as { input: { description: string } }).input.description;
    expect(noted).toBe(description.replace(`\n\n${section}`, `  \n**Discord:** 1500000000000000003\n\n${section}`));
    const post = JSON.parse((calls.find((c) => c.url.startsWith(HOOK))!.body as FormData).get('payload_json') as string) as { embeds: { fields: { name: string; value: string }[] }[] };
    expect(post.embeds[0]!.fields).toContainEqual({ name: 'Setup', value: 'ping 52 ms · 58 fps · wifi 4g' });
    expect(JSON.parse((kept()[0] as { setup: string }).setup)).toEqual(SETUP);

    // With no recent pings, it says so.
    expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'it broke', setup: { reconnects: 0 } }) })).status).toBe(200);
    await settled(2);
    expect((asked('issueCreate')[1]!.variables as { input: { description: string } }).input.description).toMatch(/\n\n>>> Sender's setup\n\n\*\*Ping:\*\* none now · no recent pings {2}\n\*\*Reconnects:\*\* 0\n\n>>>$/);
    const second = JSON.parse((calls.filter((c) => c.url.startsWith(HOOK))[1]!.body as FormData).get('payload_json') as string) as { embeds: { fields: { name: string; value: string }[] }[] };
    expect(second.embeds[0]!.fields).toContainEqual({ name: 'Setup', value: 'no recent pings' });
    expect(second.embeds[0]!.fields.map((f) => f.name)).not.toContain('Voice');

    // Voice's events: all of them in the issue, between the line and the settings; the last few in the post.
    const voice = Array.from({ length: 8 }, (_, i) => `-${8 - i}s link to ${i} connected`);
    expect((await fetch(`http://localhost:${server.port}/feedback`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ text: 'nobody hears me', setup: { reconnects: 0, voice, settings: { muted: false } } }) })).status).toBe(200);
    await settled(3);
    expect((asked('issueCreate')[2]!.variables as { input: { description: string } }).input.description).toContain(`**Reconnects:** 0\n\n**Voice:**\n\n\`\`\`\n${voice.join('\n')}\n\`\`\`\n\n**Settings:**\n`);
    const third = JSON.parse((calls.filter((c) => c.url.startsWith(HOOK))[2]!.body as FormData).get('payload_json') as string) as { embeds: { fields: { name: string; value: string }[] }[] };
    expect(third.embeds[0]!.fields).toContainEqual({ name: 'Voice', value: `\`\`\`\n${voice.slice(-6).join('\n')}\n\`\`\`` });
  });
});

describe('a report that cannot be passed on', () => {
  it('is given up on after a day, its pictures let go; pictures of no waiting report are tidied away', async () => {
    const { mkdtempSync, readdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { openDb } = await import('./db');
    const { openReports, GIVE_UP_MS } = await import('./reports');
    const dir = mkdtempSync(join(tmpdir(), 'reports-'));
    const reports = openReports(openDb(':memory:'), { dir });
    const now = Date.now();
    await reports.add('0123456789ab', now - GIVE_UP_MS - 1, { text: 'old', images: [Buffer.from('a')] }, null);
    await reports.add('ba9876543210', now, { text: 'new', images: [Buffer.from('b')] }, null);
    writeFileSync(join(dir, 'ffffffffffff.jpg'), 'stray');
    writeFileSync(join(dir, 'notes.txt'), 'not ours');
    expect(reports.giveUp(now - GIVE_UP_MS)).toEqual(['0123456789ab']);
    expect(reports.waiting()).toEqual(['ba9876543210']);
    await reports.tidy();
    expect(readdirSync(dir).sort()).toEqual(['ba9876543210.jpg', 'notes.txt']);
  });

});
