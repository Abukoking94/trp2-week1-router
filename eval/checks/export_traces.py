"""
Exports clean, deduplicated per-decision JSONL traces into root `traces/<task>.jsonl`
and end-of-task receipts into `runs/heldout/Best/<task>/receipt.json` directly from
committed Harbor runs under `runs/heldout/Best/`.

Each line in `traces/<task>.jsonl` is ONE decision record containing:
  - engine inputs & output
  - policy rule that fired
  - stay & switch cost estimates
  - provider-reported actual usage & cost error
  - task_outcome (from Harbor verifier `result.json`)
"""

from __future__ import annotations

import json
import statistics
from pathlib import Path
from typing import Any
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
PRICES = yaml.safe_load((REPO_ROOT / "prices" / "prices.yaml").read_text(encoding="utf-8"))["models"]
POLICY = yaml.safe_load((REPO_ROOT / "policy" / "policy.yaml").read_text(encoding="utf-8"))

HELDOUT_TASKS = [
    "nesquena__hermes-webui-330_interface",
    "pyinfra-dev__pyinfra-1679_interface",
    "copier-org__copier-2646",
    "olofk__fusesoc-776_interface",
    "sigma67__ytmusicapi-909_interface",
]


def _extract_reward(result_data: dict[str, Any]) -> float:
    rewards = (result_data.get("verifier_result") or {}).get("rewards")
    if isinstance(rewards, dict) and rewards:
        return float(next(iter(rewards.values())))
    if isinstance(rewards, (int, float)):
        return float(rewards)
    return 0.0


def main() -> None:
    traces_dir = REPO_ROOT / "traces"
    traces_dir.mkdir(parents=True, exist_ok=True)
    pinned_a_key = POLICY["pinned_a_baseline"]
    pinned_a = PRICES[pinned_a_key]

    total_decisions = 0
    for task in HELDOUT_TASKS:
        trial_dir = REPO_ROOT / "runs" / "heldout" / "Best" / task
        result_data = json.loads((trial_dir / "result.json").read_text(encoding="utf-8"))
        reward = _extract_reward(result_data)
        task_outcome = {
            "task": task,
            "trial_name": result_data.get("trial_name"),
            "reward": reward,
            "passed": reward >= 1.0,
        }

        raw_lines = [
            json.loads(line)
            for line in (trial_dir / "copperline-decisions.jsonl").read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]

        # Deduplicate pending + finalized pairs, keeping the finalized decision in chronological order
        ordered_ids: list[str] = []
        by_id: dict[str, dict[str, Any]] = {}
        existing_receipt: dict[str, Any] | None = None

        for rec in raw_lines:
            rt = rec.get("recordType")
            if rt == "decision" and rec.get("decisionId"):
                did = rec["decisionId"]
                if did not in by_id:
                    ordered_ids.append(did)
                by_id[did] = rec
            elif rt == "receipt" and isinstance(rec.get("receipt"), dict):
                existing_receipt = rec["receipt"]

        out_trace = traces_dir / f"{task}.jsonl"
        clean_records: list[dict[str, Any]] = []
        for did in ordered_ids:
            d = dict(by_id[did])
            d["task_outcome"] = task_outcome
            clean_records.append(d)

        out_trace.write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in clean_records) + "\n",
            encoding="utf-8",
        )
        total_decisions += len(clean_records)

        # Write canonical end-of-task receipt.json into runs/heldout/Best/<task>/receipt.json
        if existing_receipt is None:
            model_counts: dict[str, int] = {}
            in_u = c_r = c_w = out_t = reas_t = switches = 0
            tot_ref = tot_billed = 0.0
            lats: list[float] = []
            for d in clean_records:
                m = d.get("selectedModel") or pinned_a_key
                model_counts[m] = model_counts.get(m, 0) + 1
                if d.get("switched"):
                    switches += 1
                if isinstance(d.get("latencyMs"), (int, float)) and d["latencyMs"] > 0:
                    lats.append(float(d["latencyMs"]))
                u = d.get("actualUsage") or {}
                in_u += int(u.get("inputUncached", 0))
                c_r += int(u.get("cacheRead", 0))
                c_w += int(u.get("cacheWrite", 0))
                out_t += int(u.get("output", 0))
                reas_t += int(u.get("reasoningTokens", 0))
                tot_ref += float(d.get("actualRefUsd", 0.0))
                tot_billed += float(d.get("actualBilledUsd", 0.0))

            tot_in = in_u + c_r + c_w
            est_a = (
                (in_u / 1e6) * pinned_a["input"]
                + (c_r / 1e6) * pinned_a["cache_read"]
                + (c_w / 1e6) * pinned_a["cache_write"]
                + (out_t / 1e6) * pinned_a["output"]
            )
            sav = est_a - tot_ref
            existing_receipt = {
                "sessionId": clean_records[0].get("sessionId") if clean_records else task,
                "generatedAt": clean_records[-1].get("timestamp") if clean_records else "",
                "totalCalls": len(clean_records),
                "subtaskCalls": 0,
                "switches": switches,
                "compactions": 0,
                "modelCallCounts": model_counts,
                "tokens": {
                    "inputUncached": in_u,
                    "cacheRead": c_r,
                    "cacheWrite": c_w,
                    "output": out_t,
                    "reasoning": reas_t,
                },
                "cacheHitRate": round((c_r / tot_in) if tot_in else 0.0, 4),
                "medianLatencyMs": round(statistics.median(lats)) if lats else 0,
                "totalReferenceUsd": round(tot_ref, 6),
                "totalActualBilledUsd": round(tot_billed, 6),
                "pinnedABaselineModel": pinned_a_key,
                "estimatedPinnedAReferenceUsd": round(est_a, 6),
                "estimatedSavingsRefUsd": round(sav, 6),
                "estimatedSavingsPct": round((sav / est_a * 100) if est_a else 0.0, 2),
                "estimateDisclaimer": (
                    "ESTIMATE ONLY: Pinned-A cost is a counterfactual estimate pricing this session's "
                    "observed token mix at pinned-A rates (a real pinned-A run may take different turns "
                    "and cache hits). Free-tier actual billed cash is $0.00."
                ),
            }

        receipt_payload = {**existing_receipt, "task_outcome": task_outcome}
        (trial_dir / "receipt.json").write_text(json.dumps(receipt_payload, indent=2) + "\n", encoding="utf-8")
        print(f"Exported traces/{task}.jsonl ({len(clean_records)} decisions) + runs/heldout/Best/{task}/receipt.json")

    print(f"DONE: {total_decisions} deduplicated decision records across {len(HELDOUT_TASKS)} tasks.")


if __name__ == "__main__":
    main()
