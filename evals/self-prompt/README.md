# Self-prompt

Scores the iMessage self-prompt path in `apps/server/src/selfPrompt`: the drafted follow-up against the judge rubric (`specific`, `grounded`, `testable`, `model_fit`) and the post-turn decision (`continue`, `done`, `blocked`, `cap`, `no_progress`, `skip`). Escalations and replies go through a mock transport that records what would have been posted to the loopback `/notify` route. Nothing is sent over iMessage.

## Run

```sh
cd evals
pnpm self-prompt --dry-run --out runs/self-prompt
pnpm self-prompt --mock --case billing-continue --out runs/self-prompt-one
```

- `--dry-run` and `--mock` are the same path: heuristic drafts, a mock JEV receipt, and a mock iMessage transport. No API keys, Codex login, BlueBubbles, or phone numbers.
- `--case <id>` is repeatable.
- A run writes `results.ndjson` and `summary.md`. The summary counts false escalations, missed escalations, premature stops, loop catches, and cap hits.
- Cost: $0. CI typechecks this package and runs `run.test.ts`.

## Add a case

Add an entry to `cases.ts` with an `id`, `kind`, `source`, the continuation `input`, the expected action, and whether the mock transport should notify or send a self-prompt. Use `acme/app` paths and invented thread ids. After a blocked case, `reply` plus `afterReply` checks that a user text resumes the thread.
