// The models a bot can be played by (server/llm.ts has the harness), each a code `provider:model`, and how each
// provider is asked. A provider is a line of `PROVIDERS`: its key's name in the environment and the request it takes.
// Which models a server offers is `MODELS` (or `BOTS_MODELS`, codes comma-separated, where it is set), less those whose
// provider has no key: the keys are the server's, the list is the code's.
import Anthropic from '@anthropic-ai/sdk';
import { isModelCode } from '../shared/protocol';
import { testing } from './aids';
import type { Ask, Asked, Llm, Prompt } from './llm';

/** The most a model may write in answer: a few numbers, with room for one that thinks first. */
const MAX_TOKENS = 1024;

type Fetch = typeof fetch;
/** Asks the model `model` of one provider, with its `key`. */
type Provider = (model: string, key: string, prompt: Prompt, signal: AbortSignal, fetch: Fetch) => Promise<Asked>;

/** POSTs `body` as JSON and reads the answer as JSON; throws on anything but a 2xx. */
async function post(fetch: Fetch, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

/** A provider with OpenAI's chat completions API, at `base`. */
const openAiLike =
  (base: string): Provider =>
  async (model, key, prompt, signal, fetch) => {
    const got = await post(
      fetch,
      `${base}/chat/completions`,
      { authorization: `Bearer ${key}` },
      { model, max_completion_tokens: MAX_TOKENS, messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }] },
      signal,
    );
    return { text: String(got.choices?.[0]?.message?.content ?? ''), tokensIn: got.usage?.prompt_tokens, tokensOut: got.usage?.completion_tokens };
  };

/** Claude, by Anthropic's own SDK (the server has it already, for server/feedback.ts; the key here is another, for bot play alone). */
const anthropic: Provider = async (model, key, prompt, signal, fetch) => {
  const client = new Anthropic({ apiKey: key, fetch, maxRetries: 0 });
  const got = await client.messages.create({ model, max_tokens: MAX_TOKENS, system: prompt.system, messages: [{ role: 'user', content: prompt.user }] }, { signal });
  const text = got.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
  return { text, tokensIn: got.usage.input_tokens, tokensOut: got.usage.output_tokens };
};

const google: Provider = async (model, key, prompt, signal, fetch) => {
  const got = await post(
    fetch,
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': key },
    { systemInstruction: { parts: [{ text: prompt.system }] }, contents: [{ role: 'user', parts: [{ text: prompt.user }] }], generationConfig: { maxOutputTokens: MAX_TOKENS } },
    signal,
  );
  const parts: { text?: string }[] = got.candidates?.[0]?.content?.parts ?? [];
  return {
    text: parts.map((p) => p.text ?? '').join(''),
    tokensIn: got.usageMetadata?.promptTokenCount,
    // (A model that thinks first is billed for its thoughts too, which are not counted with the answer.)
    tokensOut: got.usageMetadata && (got.usageMetadata.candidatesTokenCount ?? 0) + (got.usageMetadata.thoughtsTokenCount ?? 0),
  };
};

/**
 * TypeSafe AI's Jev: a "System One" model, which is not written to but asked typed questions of a state. Here one
 * question, a choice, its options the moves (named `m0`, `m1`, … and described in words): the option it names is the
 * move. It picks one move, never a few. (Written from https://docs.typesafe.ai; not yet tried against the API.)
 */
const typesafe: Provider = async (model, key, prompt, signal, fetch) => {
  const lines = prompt.user.split('\n');
  const got = await post(
    fetch,
    'https://api.typesafe.ai/v1/systemone',
    { authorization: `Bearer ${key}` },
    {
      model,
      state: lines.slice(0, lines.indexOf('moves')).join('\n'),
      questions: { move: { type: 'choice', instructions: `${prompt.system} Which move do you make?`, criteria: Object.fromEntries(prompt.choices.map((says, i) => [`m${i}`, says])) } },
    },
    signal,
  );
  // (The option's name is `m` and the move's number: the number is the answer, as server/llm.ts `parse` reads one.)
  return { text: String(got.answers?.move?.choice ?? '').replace(/^m/, ''), tokensIn: got.usage?.input_tokens, tokensOut: got.usage?.output_tokens };
};

/**
 * Stand-ins that ask nobody, for tests and for trying the harness with no key: `stub:first` always takes the first
 * move listed (the built-in bot's first choice, were it to miss nothing), `stub:random` any of them, `stub:wrong`
 * answers with no move at all, and `stub:slow` never in time.
 */
const stub: Provider = async (model, _key, prompt, signal) => {
  if (model === 'first') return { text: '0' };
  if (model === 'random') return { text: String(Math.floor(Math.random() * prompt.choices.length)) };
  if (model === 'slow') return new Promise<Asked>((_, reject) => signal.addEventListener('abort', () => reject(new Error('called off'))));
  return { text: 'pass' };
};

/** Every provider: the name of its key in the environment (none: it needs no key) and how it is asked. */
export const PROVIDERS: Record<string, { key: string | null; ask: Provider }> = {
  openai: { key: 'BOTS_OPENAI_KEY', ask: openAiLike('https://api.openai.com/v1') },
  groq: { key: 'BOTS_GROQ_KEY', ask: openAiLike('https://api.groq.com/openai/v1') },
  cerebras: { key: 'BOTS_CEREBRAS_KEY', ask: openAiLike('https://api.cerebras.ai/v1') },
  anthropic: { key: 'BOTS_ANTHROPIC_KEY', ask: anthropic },
  google: { key: 'BOTS_GOOGLE_KEY', ask: google },
  typesafe: { key: 'BOTS_TYPESAFE_KEY', ask: typesafe },
  stub: { key: null, ask: stub },
};

/**
 * The models offered, of those whose provider has its key, where `BOTS_MODELS` does not say otherwise. Each was timed
 * answering a table's question within `LLM_TIMEOUT_MS` (December 2026). Left out for answering late every time:
 * google:gemini-3.5-flash, google:gemini-flash-latest, openai:gpt-5.5. (gemini-2.5-flash is refused to new accounts.)
 */
export const MODELS = [
  'google:gemini-3.5-flash-lite',
  'openai:gpt-5.4-mini',
  'openai:gpt-5.4-nano',
  'anthropic:claude-sonnet-5-5',
  // (It thinks first, and answered in 3.9 to 4.7 s: some of its answers will be late.)
  'anthropic:claude-haiku-5-5',
  'typesafe:jev-latest',
];

/** The stand-ins offered as well where `BOTS_MODELS` is not set and the aids for trying things out are on. */
const STUBS = ['stub:first', 'stub:random'];

/** A code's provider and the model's name with it (`openai:gpt-x` is `openai`, `gpt-x`). */
const split = (code: string): [provider: string, model: string] => [code.slice(0, code.indexOf(':')), code.slice(code.indexOf(':') + 1)];

/** A model that cannot be asked is said in the log no oftener than this, ms: a key revoked fails every bot's every question. */
const SAID_EVERY_MS = 60_000;

/**
 * The models this server's bots can be played by, going by its environment: those `MODELS` lists (and the stand-ins,
 * where testing is on), or `BOTS_MODELS` in its place where it is set, whose provider is known and has its key. A model whose key is missing is not
 * offered, and cannot be asked; nor is one whose code a table would not take from a window (`isModelCode`), which is
 * said in the log. A model that fails when asked is said there too (`SAID_EVERY_MS`): what the provider answered, never the key.
 */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env, fetch: Fetch = globalThis.fetch): Llm {
  const listed = env.BOTS_MODELS === undefined ? [...MODELS, ...(testing(env) ? STUBS : [])] : env.BOTS_MODELS.split(',').map((code) => code.trim());
  const keyOf = (code: string): string | null | undefined => {
    const provider = PROVIDERS[split(code)[0]];
    return provider && split(code)[1] ? (provider.key === null ? null : env[provider.key] || undefined) : undefined;
  };
  const taken = (code: string): boolean => {
    const shaped: boolean = isModelCode(code);
    if (!shaped && code) console.warn(`llm-bot: BOTS_MODELS has ${JSON.stringify(code.slice(0, 100))}, which is no model's code (provider:model, 80 characters at most): not offered`);
    return shaped;
  };
  const models = [...new Set(listed)].filter((code) => keyOf(code) !== undefined && taken(code));
  const said = new Map<string, number>();
  const ask: Ask = (code, prompt, signal) => {
    const [provider, model] = split(code);
    const key = keyOf(code);
    if (!models.includes(code) || key === undefined) return Promise.reject(new Error(`no model ${code} here`));
    return PROVIDERS[provider]!.ask(model, key ?? '', prompt, signal, fetch).catch((err: unknown) => {
      // (Called off, it did not fail. Only the error's message is written, which has the status the provider answered
      // with (`post`, and the SDK's errors): never the error itself, which may hold the request and its key.)
      if (!signal.aborted && Date.now() - (said.get(code) ?? -Infinity) >= SAID_EVERY_MS) {
        said.set(code, Date.now());
        const message = String((err as { message?: unknown } | null)?.message ?? err);
        console.warn(`llm-bot: ${code} could not be asked: ${(key ? message.split(key).join('***') : message).slice(0, 300)}`);
      }
      throw err;
    });
  };
  return { models: () => models, ask };
}
