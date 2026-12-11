#!/usr/bin/env bash
set -euo pipefail

# Copperline Week 1 Held-Out Evaluation Runner (for GitHub Codespaces / Docker)
# Runs Harbor on the 5 shared HELDOUT.md tasks for:
#   - Config A:    Pinned Strong (google/gemini-3.5-flash)
#   - Config B:    Pinned Cheap  (google/gemini-3.5-flash-lite)
#   - Config Best: Pi 1.8.0 + Copperline Router (copperline/auto)
#
# Prerequisites:
#   export GEMINI_API_KEY="..."
#   export OPENROUTER_API_KEY="..."
#
# Usage:
#   bash eval/run_heldout.sh oracle   # Sanity check (must score 1.0 on 1 task)
#   bash eval/run_heldout.sh A        # Run Config A on all 5 held-out tasks
#   bash eval/run_heldout.sh B        # Run Config B on all 5 held-out tasks
#   bash eval/run_heldout.sh Best     # Run Config Best (routed) on all 5 held-out tasks
#   bash eval/run_heldout.sh all      # Run oracle -> A -> B -> Best

MODE="${1:-oracle}"
ENGINE="${COPPERLINE_ENGINE:-rules}"
DATASET="swe-rebench-leaderboard"

TASKS=(
  "nesquena__hermes-webui-330_interface"
  "pyinfra-dev__pyinfra-1679_interface"
  "copier-org__copier-2646"
  "olofk__fusesoc-776_interface"
  "sigma67__ytmusicapi-909_interface"
)

export PYTHONPATH="${PWD}:${PYTHONPATH:-}"

if [[ -z "${GEMINI_API_KEY:-}" || -z "${OPENROUTER_API_KEY:-}" ]]; then
  echo "ERROR: Please export GEMINI_API_KEY and OPENROUTER_API_KEY before running."
  exit 1
fi

run_oracle() {
  local task="${TASKS[0]}"
  echo "=== [Oracle Check] Running oracle on ${task} ==="
  harbor run \
    --dataset "${DATASET}" \
    --task-name "${task}" \
    --agent oracle \
    --jobs-dir "jobs/oracle_${task}"
  docker image prune -af >/dev/null 2>&1 || true
}

run_config() {
  local cfg="$1"
  local agent_mode="$2"
  for task in "${TASKS[@]}"; do
    echo "=== [Config ${cfg}] Task: ${task} (mode=${agent_mode}, engine=${ENGINE}) ==="
    local job_dir="jobs/${cfg}_${task}"
    harbor run \
      --dataset "${DATASET}" \
      --task-name "${task}" \
      --agent-import-path "eval.copperline_pi_agent:CopperlinePiAgent" \
      --agent-kwarg "mode=${agent_mode}" \
      --agent-kwarg "engine=${ENGINE}" \
      --jobs-dir "${job_dir}" || true

    # Copy compact verifiable artifacts into runs/heldout/<cfg>/<task>/ for git commit
    local out_dir="runs/heldout/${cfg}/${task}"
    mkdir -p "${out_dir}"
    local trial_dir
    trial_dir=$(find "${job_dir}" -maxdepth 3 -name "result.json" -printf "%h\n" | head -n 1 || true)
    if [[ -n "${trial_dir}" ]]; then
      cp -f "${trial_dir}/result.json" "${out_dir}/result.json" 2>/dev/null || true
      cp -f "${trial_dir}/config.json" "${out_dir}/config.json" 2>/dev/null || true
      cp -f "${trial_dir}/verifier/reward.txt" "${out_dir}/reward.txt" 2>/dev/null || true
      cp -f "${trial_dir}/agent/copperline-decisions.jsonl" "${out_dir}/copperline-decisions.jsonl" 2>/dev/null || true
      cp -f "${trial_dir}/agent/pi-events.jsonl" "${out_dir}/pi-events.jsonl" 2>/dev/null || true
      cp -f "${trial_dir}/agent/pi-stderr.log" "${out_dir}/pi-stderr.log" 2>/dev/null || true
    fi

    # Free Docker disk space between SWE-rebench task images
    docker container prune -f >/dev/null 2>&1 || true
    docker image prune -af >/dev/null 2>&1 || true
  done
}

case "${MODE}" in
  oracle) run_oracle ;;
  A)      run_config "A" "pinned_A" ;;
  B)      run_config "B" "pinned_B" ;;
  Best)   run_config "Best" "routed" ;;
  all)
    run_oracle
    run_config "A" "pinned_A"
    run_config "B" "pinned_B"
    run_config "Best" "routed"
    python3 eval/checks/aggregate_results.py --runs-dir runs/heldout
    ;;
  *)
    echo "Unknown mode '${MODE}'. Use: oracle | A | B | Best | all"
    exit 1
    ;;
esac
