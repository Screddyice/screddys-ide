#!/usr/bin/env bash
# Starter Harbor runner. --dry-run prints the planned commands and needs no keys,
# Docker, or Harbor install.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
SELF_PROMPT="off"
SUITE="all"
DRY_RUN=0
AGENT="${HARBOR_AGENT:-claude-code}"
MODEL="${HARBOR_MODEL:-anthropic/claude-sonnet-5-6}"

usage() {
  cat <<'EOF'
Usage: evals/harbor/run.sh [--dry-run] [--self-prompt on|off] [--suite swe|tb|hil|all]

  --dry-run         Print the Harbor commands. No install, keys, or network.
  --self-prompt     off sets SCREDDY_SELF_PROMPT_JEV=off. on leaves judging enabled.
  --suite           swe = SWE-bench Pro V2 HARD-51 starter slice
                    tb  = Terminal-Bench 2.0 starter slice
                    hil = HiL-Bench Ask-F1 hook
                    all = swe, tb, and the HiL-Bench Ask-F1 hook
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --self-prompt)
      SELF_PROMPT="${2:-}"
      shift
      ;;
    --suite)
      SUITE="${2:-}"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
  shift
done

if [[ "$SELF_PROMPT" != "on" && "$SELF_PROMPT" != "off" ]]; then
  echo "--self-prompt must be on or off" >&2
  exit 1
fi

if [[ "$SELF_PROMPT" == "off" ]]; then
  export SCREDDY_SELF_PROMPT_JEV=off
else
  unset SCREDDY_SELF_PROMPT_JEV || true
fi

run_cmd() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
  if [[ "$DRY_RUN" -eq 0 ]]; then
    "$@"
  fi
}

need_harbor() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    return
  fi
  if ! command -v harbor >/dev/null 2>&1; then
    echo "harbor is not on PATH. Install with: uv tool install harbor" >&2
    exit 1
  fi
}

run_swe() {
  local ids=()
  while IFS= read -r id; do
    [[ -z "$id" ]] && continue
    ids+=(--task-name "$id")
  done < "$HERE/hard51-starter-ids.txt"
  if [[ -n "${SWEBENCH_PRO_V2_ROOT:-}" ]]; then
    run_cmd harbor run --path "$SWEBENCH_PRO_V2_ROOT/v2/tasks" "${ids[@]}" \
      --agent "$AGENT" --model "$MODEL" --n-concurrent 2 \
      --job-name "sbp-v2-hard51-starter-self-prompt-${SELF_PROMPT}"
  else
    echo "SWEBENCH_PRO_V2_ROOT is unset; using the starter job file and public HARD-51 ids."
    run_cmd harbor run --config "$HERE/jobs/swebench-pro-v2-hard51-starter.yaml" \
      --path "${SWEBENCH_PRO_V2_TASKS:-./datasets/hard51}" "${ids[@]}" \
      --agent "$AGENT" --model "$MODEL" \
      --job-name "sbp-v2-hard51-starter-self-prompt-${SELF_PROMPT}"
  fi
}

run_tb() {
  run_cmd harbor run --config "$HERE/jobs/terminal-bench-2-starter.yaml" \
    --dataset terminal-bench@2.0 --agent "$AGENT" --model "$MODEL" \
    --n-concurrent 2 --n-tasks 2 \
    --job-name "terminal-bench-2-starter-self-prompt-${SELF_PROMPT}"
}

run_hil() {
  echo "HiL-Bench Ask-F1 hook: grade ask_human runs with question precision and blocker recall."
  run_cmd harbor run --config "$HERE/jobs/hil-bench-ask-f1.yaml" \
    --dataset scale-ai/hil-bench --agent "$AGENT" --model "$MODEL" \
    --n-concurrent 2 --n-tasks 2 \
    --job-name "hil-bench-ask-f1-self-prompt-${SELF_PROMPT}"
}

need_harbor
echo "self-prompt=${SELF_PROMPT} SCREDDY_SELF_PROMPT_JEV=${SCREDDY_SELF_PROMPT_JEV:-}"
echo "repo=${ROOT}"

case "$SUITE" in
  swe) run_swe ;;
  tb) run_tb ;;
  hil) run_hil ;;
  all)
    run_swe
    run_tb
    run_hil
    ;;
  *)
    echo "--suite must be swe, tb, hil, or all" >&2
    exit 1
    ;;
esac
