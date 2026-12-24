// Files feedback issues in Plane, through its REST API (server/feedback.ts says what is filed, and when).
import type { Filed, Line, Report, Tracker } from './feedback';

export interface PlaneOptions {
  /** Where Plane is, like https://plane.example.com. */
  url: string;
  key: string;
  workspace: string;
  /** The project's identifier: the letters before an issue's number. */
  project: string;
  /** A module of the project, by name. */
  module?: string;
  /** A member of the project, by email address. */
  assignee?: string;
}

/** What issues are filed with, looked up by name. */
interface Found {
  /** The project's path in the API. */
  project: string;
  labels: Map<string, string>;
  module?: string;
  assignee?: string;
}

interface Item {
  id: string;
  sequence_id: number;
  description_html: string | null;
}

const PRIORITY = { 2: 'high', 3: 'medium', 4: 'low' } as const;
const LABEL = { bug: 'Bug', idea: 'Feature' } as const;

const escaped = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** What is said about a report, a line each, in one paragraph. auto-fanout reads these lines back: each has to start its own. */
const lines = (said: readonly Line[]): string => `<p>${said.map(([name, value]) => `<strong>${name}:</strong> ${escaped(value)}`).join('<br>')}</p>`;
/** The last of the lines about a report, as filed. (Nothing a sender typed can pass for it: all of that is escaped.) */
const SENDER_LINE = /<strong>Sender:<\/strong> [0-9a-f]{16}/;

export function planeTracker(plane: PlaneOptions, post: typeof fetch): Tracker {
  const base = plane.url.replace(/\/+$/, '');

  /** One call to Plane's API: its answer, or an error. (409: what was to be made is there already, and the answer has its id.) */
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await post(`${base}/api/v1/workspaces/${plane.workspace}/${path}`, { method, headers: { 'content-type': 'application/json', 'x-api-key': plane.key }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    if (!res.ok && res.status !== 409) throw new Error(`Plane: ${method} ${path} answered ${res.status}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  };

  let found: Promise<Found> | null = null;
  /** The project, and what of it issues are given: looked up once. A name Plane does not have is left out, with a word in the log. */
  const find = (): Promise<Found> =>
    (found ??= (async () => {
      const projects = await api<{ results: { id: string; identifier: string }[] }>('GET', 'projects/?per_page=100');
      const id = projects.results.find((p) => p.identifier.toLowerCase() === plane.project.toLowerCase())?.id;
      if (!id) throw new Error(`Plane: no project ${plane.project}`);
      const project = `projects/${id}`;
      const [labels, modules, members] = await Promise.all([
        api<{ results: { id: string; name: string }[] }>('GET', `${project}/labels/?per_page=100`),
        plane.module ? api<{ results: { id: string; name: string }[] }>('GET', `${project}/modules/?per_page=100`) : null,
        plane.assignee ? api<{ id: string; email: string }[]>('GET', `${project}/members/`) : null,
      ]);
      const same = (a: string, b: string | undefined): boolean => a.toLowerCase() === b?.toLowerCase();
      const module = modules?.results.find((m) => same(m.name, plane.module))?.id;
      const assignee = members?.find((m) => same(m.email, plane.assignee))?.id;
      if (plane.module && !module) console.error(`feedback: Plane has no module "${plane.module}"; issues are filed without it`);
      if (plane.assignee && !assignee) console.error('feedback: PLANE_ASSIGNEE is not a member of the Plane project; issues are filed without it');
      return { project, labels: new Map(labels.results.map((l) => [l.name.toLowerCase(), l.id])), module, assignee };
    })().catch((e: unknown) => {
      found = null; // (not remembered: the next report tries again)
      throw e;
    }));

  const filed = (item: Item): Filed => {
    const identifier = `${plane.project.toUpperCase()}-${item.sequence_id}`;
    return { id: item.id, identifier, url: `${base}/${plane.workspace}/browse/${identifier}/`, description: item.description_html ?? '' };
  };

  /** A screenshot put in Plane's storage: its id there. */
  const upload = async (project: string, name: string, image: Buffer): Promise<string> => {
    const type = 'image/jpeg';
    const up = await api<{ asset_id: string; upload_data: { url: string; fields: Record<string, string> } }>('POST', 'assets/', { name, type, size: image.length, project_id: project.split('/')[1] });
    const form = new FormData();
    for (const [k, v] of Object.entries(up.upload_data.fields)) form.append(k, v);
    form.append('file', new Blob([new Uint8Array(image)], { type }), name); // (last: storage reads no field after it)
    const put = await post(up.upload_data.url, { method: 'POST', body: form });
    if (!put.ok) throw new Error(`upload answered ${put.status}`);
    await api('PATCH', `assets/${up.asset_id}/`, { is_uploaded: true });
    return up.asset_id;
  };

  const reopen = async (id: string): Promise<Filed> => filed(await api<Item>('GET', `${(await find()).project}/work-items/${id}/`));

  return {
    name: 'Plane',
    reopen,

    async file({ id, report, heading, origin, about, setup, labels }) {
      const { project, labels: known, module, assignee } = await find();
      const pictures: string[] = [];
      for (const [i, image] of (report.images ?? []).entries()) {
        // (Without its screenshot the issue is still filed.)
        const asset = await upload(project, `feedback-${id}${i ? `-${i + 1}` : ''}.jpg`, image).catch((e: unknown) => console.error('feedback', id, 'screenshot to Plane', e));
        if (asset) pictures.push(`<image-component src="${asset}" id="${asset}" status="uploaded"></image-component>`);
      }
      const { title, kind, priority } = await heading;
      const description = `<blockquote><p>${report.text.split('\n').map(escaped).join('<br>')}</p></blockquote>${pictures.join('')}${lines(about)}${setup ? setupHtml(setup, report) : ''}`;
      const ids = [LABEL[kind], ...labels].flatMap((name) => {
        const has = known.get(name.toLowerCase());
        if (!has) console.error(`feedback ${id}: Plane has no label "${name}"; filed without it`);
        return has ? [has] : [];
      });
      // Known to Plane by the report's id, so that a try cut off before it was noted (a deploy) is not filed again: Plane answers with the one there is.
      const made = await api<{ id: string }>('POST', `${project}/work-items/`, { name: `[FEEDBACK] ${origin}${title}`, description_html: description, labels: ids, ...(assignee && { assignees: [assignee] }), ...(priority && { priority: PRIORITY[priority] }), external_source: 'nertz', external_id: id });
      if (module) await api('POST', `${project}/modules/${module}/module-issues/`, { issues: [made.id] });
      return reopen(made.id);
    },

    async notePost(issue, posted) {
      const line = lines([['Discord', posted]]);
      const has = SENDER_LINE.test(issue.description);
      const description_html = has ? issue.description.replace(SENDER_LINE, (sender) => `${sender}<br>${line.slice('<p>'.length, -'</p>'.length)}`) : issue.description + line;
      await api('PATCH', `${(await find()).project}/work-items/${issue.id}/`, { description_html });
    },
    notes: (issue, posted) => issue.description.includes(`<strong>Discord:</strong> ${posted}`),
  };
}

/** The sender's setup, which ends the issue. */
const setupHtml = (said: readonly Line[], { setup }: Report): string => {
  const code = (name: string, text: string, language = ''): string => `<p><strong>${name}:</strong></p><pre><code${language && ` class="language-${language}"`}>${escaped(text)}</code></pre>`;
  return `<p><strong>Sender's setup</strong></p>${lines(said)}${setup?.voice ? code('Voice', setup.voice.join('\n')) : ''}${setup?.settings ? code('Settings', JSON.stringify(setup.settings, null, 2), 'json') : ''}`;
};
