// The models a bot can be played by (server/llm.ts has the harness), each a code `provider:model`, and how each
// provider is asked. A provider is a line of `PROVIDERS`: its key's name in the environment and the request it takes.
// A server asks any model of a provider whose key it has: an admin types the code at the seat, and `SUGGESTED` is only
// what the seat picker offers to fill it in with. The keys are the server's; the model is the seat's.
import { isModelCode } from '../shared/protocol';
import { testing } from './aids';
import { RULES, type Ask, type Asked, type Llm, type Prompt } from './llm';

/** The most a model may write in answer: a few moves, with room for one that thinks first (Haiku 5.5 thinks by default, and ran out at 1024 with no answer written). The answer's time is what keeps it short (`LLM_TIMEOUT_MS`). */
const MAX_TOKENS = 4096;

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

/** Claude, by Anthropic's Messages API (the key here is not the one server/feedback.ts titles reports with: it is for bot play alone). */
const anthropic: Provider = async (model, key, prompt, signal, fetch) => {
  const got = await post(
    fetch,
    'https://api.anthropic.com/v1/messages',
    { 'x-api-key': key, 'anthropic-version': '2026-10-21' },
    { model, max_tokens: MAX_TOKENS, system: prompt.system, messages: [{ role: 'user', content: prompt.user }] },
    signal,
  );
  const blocks: { type: string; text?: string }[] = got.content ?? [];
  return { text: blocks.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join(''), tokensIn: got.usage?.input_tokens, tokensOut: got.usage?.output_tokens };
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
 * question, a choice, its options every move its hand could be asked to make, legal or not (named `m0`, `m1`, … and
 * described in words): so it, too, has to see which are moves. The option it names is its answer, written as a model
 * that writes one would. It picks one move, never a few.
 */
const typesafe: Provider = async (model, key, prompt, signal, fetch) => {
  const got = await post(
    fetch,
    'https://api.typesafe.ai/v1/systemone',
    { authorization: `Bearer ${key}` },
    {
      model,
      state: prompt.user,
      questions: { move: { type: 'choice', instructions: `${RULES} Which move do you make?`, criteria: Object.fromEntries(prompt.says.map((says, i) => [`m${i}`, says])) } },
    },
    signal,
  );
  const named = /^m(\d+)$/.exec(String(got.answers?.move?.choice ?? ''));
  return { text: (named && prompt.moves[Number(named[1])]) ?? '', tokensIn: got.usage?.input_tokens, tokensOut: got.usage?.output_tokens };
};

/**
 * Stand-ins that ask nobody, for tests and for trying the harness with no key. They see which moves are legal, as no
 * model does: `stub:first` takes the first (its nertz top to the middle before anything else, the pass last),
 * `stub:random` any of them, `stub:wrong` answers with no move at all, and `stub:slow` never in time.
 */
const stub: Provider = async (model, _key, prompt, signal) => {
  const legal = prompt.moves.filter((_, i) => prompt.legal[i]);
  if (model === 'first') return { text: legal[0] ?? '' };
  if (model === 'random') return { text: legal[Math.floor(Math.random() * legal.length)] ?? '' };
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

/** A model the seat picker suggests: its code, and a word on its pace and price, as measured. */
export interface Suggestion {
  code: string;
  note: string;
}

/**
 * What the seat picker suggests, for the providers that have their key (any other model of theirs can be typed in).
 * Each was timed answering a table's question three times (December 2026), within 5 s; the price is per hour of one
 * bot at its pace, from the provider's price per token and the tokens it used. Left out for taking over 5 s every
 * time (untried against `LLM_TIMEOUT_MS`'s 10): google:gemini-3.5-flash, gemini-4-neon, gemini-4-carbon,
 * openai:gpt-5.5, gpt-6.1-terra, gpt-5.6-luna.
 */
export const SUGGESTED: readonly Suggestion[] = [
  { code: 'google:gemini-3.5-flash-lite', note: '~1 s, ~$0.25/h' },
  { code: 'google:gemini-3.8-flash', note: '~3 s' },
  { code: 'openai:gpt-5.4-mini', note: '~1 s, ~$0.65/h' },
  { code: 'openai:gpt-6.2-sol', note: '~2 s, ~$1.70/h' },
  { code: 'openai:gpt-6.3-astra', note: '~2 s, ~$4.35/h' },
  { code: 'anthropic:claude-haiku-5-5', note: '~4 s, ~$0.35/h' },
  { code: 'anthropic:claude-sonnet-5-5', note: '~2 s, ~$3.15/h' },
  { code: 'anthropic:claude-opus-5-5', note: '~3 s, ~$6/h' },
  { code: 'anthropic:claude-fable-5-2', note: '~4 s, ~$13/h' },
  { code: 'typesafe:jev-latest', note: '~0.1 s, ~$0.09/h' },
  { code: 'stub:first', note: 'asks nobody: the first move' },
  { code: 'stub:random', note: 'asks nobody: any move' },
];

/** A code's provider and the model's name with it (`openai:gpt-x` is `openai`, `gpt-x`). */
const split = (code: string): [provider: string, model: string] => [code.slice(0, code.indexOf(':')), code.slice(code.indexOf(':') + 1)];

/** A model that cannot be asked is said in the log no oftener than this, ms: a key revoked fails every bot's every question. */
const SAID_EVERY_MS = 60_000;

/**
 * The language models this server can ask, going by its environment: any model of a provider whose key it has (the
 * stand-ins, which need none, only where testing is on), and the `SUGGESTED` of those providers for the seat picker.
 * Never the key the feedback is titled with (`ANTHROPIC_API_KEY`). A model that fails when asked is said in the log
 * (`SAID_EVERY_MS`): what the provider answered, never the key. A model the provider does not have fails so.
 */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env, fetch: Fetch = globalThis.fetch): Llm {
  const keyed = (name: string): boolean => (PROVIDERS[name]!.key === null ? testing(env) : Boolean(env[PROVIDERS[name]!.key!]));
  const providers = Object.keys(PROVIDERS).filter(keyed);
  const can = (code: string): boolean => isModelCode(code) && providers.includes(split(code)[0]);
  const suggested = SUGGESTED.filter((s) => can(s.code));
  const said = new Map<string, number>();
  const ask: Ask = (code, prompt, signal) => {
    if (!can(code)) return Promise.reject(new Error(`no model ${code} here`));
    const [provider, model] = split(code);
    const key = PROVIDERS[provider]!.key === null ? '' : env[PROVIDERS[provider]!.key!]!;
    return PROVIDERS[provider]!.ask(model, key, prompt, signal, fetch).catch((err: unknown) => {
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
  return { providers: () => providers, suggested: () => suggested, can, ask };
}
