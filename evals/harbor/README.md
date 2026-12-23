# Harbor runner (starter)

Runs a small Harbor slice of SWE-bench Pro V2 HARD-51 and Terminal-Bench 2.0, with Screddy self-prompting toggled off versus on. This is a starter setup: it does not download datasets or spend model quota unless you drop `--dry-run`.

HiL-Bench (`Ask-F1`) is wired as a hook for minimal-HITL calibration. Ask-F1 is the harmonic mean of question precision and blocker recall. Use it when you want to know whether the agent asks only when it is truly blocked.

## Prerequisites

- [Harbor](https://github.com/harbor-framework/harbor): `uv tool install harbor`
- Docker, or a Harbor cloud environment (`--env daytona` / Modal for the locked SWE-bench Pro V2 protocol)
- A model key in the repo root `.env` (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`). See [`env.example`](env.example).
- Optional: a checkout of [SWE-bench_Pro-os](https://github.com/scaleapi/SWE-bench_Pro-os) and `SWEBENCH_PRO_V2_ROOT` pointing at it. HARD-51 ids are in `v2/hard51_ids.txt`. This starter uses the three ids in [`hard51-starter-ids.txt`](hard51-starter-ids.txt).

`--dry-run` needs none of the above.

## Self-prompting toggle

| Flag                | Environment                     | Effect                                                                                                                          |
| ------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--self-prompt off` | `SCREDDY_SELF_PROMPT_JEV=off`   | Judge is skipped; prompts pass through unchanged.                                                                               |
| `--self-prompt on`  | `SCREDDY_SELF_PROMPT_JEV` unset | Judge stays on. Live judging needs the host JEV setup in [Local Mac setup](../../docs/user/local-mac-setup.md#self-prompt-jev). |

Harbor tasks are not iMessage-origin threads, so the iMessage continuation worker does not auto-send during these runs. The toggle still controls the self-prompt judge used when the IDE rewrites a prompt it is about to send itself. Pair a Harbor run with `pnpm self-prompt --dry-run` to score the iMessage continuation decisions.

## Run

```sh
# Print the planned commands. Safe in CI.
evals/harbor/run.sh --dry-run --self-prompt off --suite all
evals/harbor/run.sh --dry-run --self-prompt on --suite all

# Small live slices (needs Harbor, Docker, and a model key)
evals/harbor/run.sh --self-prompt off --suite swe
evals/harbor/run.sh --self-prompt on --suite tb
```

From `evals/`:

```sh
pnpm harbor -- --dry-run --self-prompt off
```

Job files:

- [`jobs/swebench-pro-v2-hard51-starter.yaml`](jobs/swebench-pro-v2-hard51-starter.yaml)
- [`jobs/terminal-bench-2-starter.yaml`](jobs/terminal-bench-2-starter.yaml)
- [`jobs/hil-bench-ask-f1.yaml`](jobs/hil-bench-ask-f1.yaml) — HiL-Bench Ask-F1 hook

## HiL-Bench Ask-F1

```sh
evals/harbor/run.sh --dry-run --suite hil
# Live, after Harbor auth and the ask_human judge backend:
# ASK_HUMAN_BACKEND=provider_native
harbor run --config evals/harbor/jobs/hil-bench-ask-f1.yaml --dataset scale-ai/hil-bench
```

Score Ask-F1 from the `ask_human` mode only. A baseline run with no `ask_human` tool is not an Ask-F1 result. Published dataset: `scale-ai/hil-bench`. Public runner: [hilbenchauthors/hil-bench](https://github.com/hilbenchauthors/hil-bench).
