# Lab

Code the game never runs: hand-run tools, measurements and work in progress. Lab code may import from `server/`,
`client/` and `shared/`; nothing there may import from `lab/` (`server/lab.test.ts` keeps to it), so deleting `lab/`
can never break the game. Its tests run apart: `npm run test:lab`. It is not in the production image.

## Language-model benchmark

Plays bots driven by language models against each other and against the built-in bots, headless, on the engine, to
see how a model plays Nertz. A model is shown only what a person in its seat would see, writes the move it makes, and
the engine takes it or not, as anyone's. Bots played by models were in the game until SMI-626 took them out; this is
what was kept of them.

```sh
npx tsx --env-file-if-exists=.env lab/llmsim.ts 20 openai:gpt-x anthropic:claude-y stub:first fast
```

plays 20 rounds with the seats rotated and prints, per seat, its mean score, cards played, share of Nertz calls and,
for a model, how many answers were illegal, late or errors, its time to answer and its tokens. A seat is a built-in
level or a model's code, `provider:model`; a provider asks with its key from the environment (`BOTS_OPENAI_KEY`,
`BOTS_ANTHROPIC_KEY`, …: `PROVIDERS` in `models.ts`). `stub:first` and `stub:random` ask nobody and need no key.
`llm.ts` is the harness (what a model is shown, how its answer is read), `models.ts` the providers.

Status: parked.
