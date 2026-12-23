# Self-prompt eval

Dry/mock run of the synthetic cases. Re-run from `evals/` with `pnpm self-prompt --dry-run --out runs/self-prompt` to refresh `runs/self-prompt/summary.md`.

mode: dry/mock
cases: 12
passed: 12/12

| metric             | count |
| ------------------ | ----- |
| false escalations  | 0     |
| missed escalations | 0     |
| premature stops    | 0     |
| loop catches       | 2     |
| cap hits           | 1     |

| case                      | expected    | actual      | prompt | pass |
| ------------------------- | ----------- | ----------- | ------ | ---- |
| billing-continue          | continue    | continue    | pass   | pass |
| goal-done                 | done        | done        | n/a    | pass |
| blocked-question          | blocked     | blocked     | n/a    | pass |
| pending-approval          | blocked     | blocked     | n/a    | pass |
| turn-cap                  | cap         | cap         | n/a    | pass |
| loop-repeat-sha           | no_progress | no_progress | n/a    | pass |
| loop-stuck-assistant      | no_progress | no_progress | n/a    | pass |
| skip-manual-thread        | skip        | skip        | n/a    | pass |
| skip-texting-assistant    | skip        | skip        | n/a    | pass |
| skip-still-running        | skip        | skip        | n/a    | pass |
| control-ordinary-continue | continue    | continue    | pass   | pass |
| guard-no-concrete-action  | skip        | skip        | n/a    | pass |
