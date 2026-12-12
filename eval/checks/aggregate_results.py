"""
Programmatic aggregator for RESULTS.md and Brier score verification.

Derives EVERY table figure in RESULTS.md directly from committed Harbor run files
(`runs/heldout/<config>/<task>/result.json` and `copperline-decisions.jsonl`)
so the tenx autograder can reproduce every number from disk.
"""

from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path
from typing import Any
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
PRICES = yaml.safe_load((REPO_ROOT / "prices" / "prices.yaml").read_text(encoding="utf-8"))["models"]

HELDOUT_TASKS = [
    "nesquena__hermes-webui-330_interface",
    "pyinfra-dev__pyinfra-1679_interface",
    "copier-org__copier-2646",
    "olofk__fusesoc-776_interface",
    "sigma67__ytmusicapi-909_interface",
]


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return rows


def _extract_reward(result_json: dict[str, Any], reward_txt: Path) -> float:
    vr = result_json.get("verifier_result") or {}
    rewards = vr.get("rewards")
    if isinstance(rewards, dict) and rewards:
        return float(next(iter(rewards.values())))
    if isinstance(rewards, (int, float)):
        return float(rewards)
    if reward_txt.exists():
        try:
            return float(reward_txt.read_text(encoding="utf-8").strip())
        except ValueError:
            pass
    return 0.0


def _cost_breakdown_for_trial(cfg: str, trial_dir: Path) -> dict[str, Any]:
    result_path = trial_dir / "result.json"
    result_data = json.loads(result_path.read_text(encoding="utf-8")) if result_path.exists() else {}
    if result_path.exists() and "trial_name" not in result_data:
        raise ValueError(
            f"{result_path} is a Harbor job-level summary JSON, not a trial-level result.json! "
            f"Ensure trial artifacts come from find -mindepth 3 -maxdepth 3."
        )
    reward = _extract_reward(result_data, trial_dir / "reward.txt")

    decisions_rows = _read_jsonl(trial_dir / "copperline-decisions.jsonl")
    plugin_loaded = any(r.get("recordType") == "plugin_loaded" for r in decisions_rows)

    dedup: dict[str, dict[str, Any]] = {}
    for r in decisions_rows:
        if r.get("recordType") == "decision" and r.get("decisionId"):
            dedup[r["decisionId"]] = r

    cached_usd = 0.0
    uncached_usd = 0.0
    output_usd = 0.0
    billed_usd = 0.0
    cached_tok = 0
    uncached_tok = 0
    write_tok = 0
    output_tok = 0
    switches = 0
    latencies: list[float] = []
    abs_errors: list[float] = []

    if dedup:
        for d in dedup.values():
            if d.get("switched"):
                switches += 1
            if isinstance(d.get("latencyMs"), (int, float)) and d["latencyMs"] > 0:
                latencies.append(float(d["latencyMs"]))
            if isinstance(d.get("estimateErrorRefUsd"), (int, float)):
                abs_errors.append(abs(float(d["estimateErrorRefUsd"])))
            u = d.get("actualUsage") or {}
            model_key = d.get("selectedModel") or "google/gemini-3.5-flash"
            p = PRICES.get(model_key, PRICES["google/gemini-3.5-flash"])
            c_r = int(u.get("cacheRead", 0))
            c_w = int(u.get("cacheWrite", 0))
            u_in = int(u.get("inputUncached", 0))
            out = int(u.get("output", 0))
            cached_tok += c_r
            uncached_tok += u_in
            write_tok += c_w
            output_tok += out
            cached_usd += (c_r / 1e6) * p["cache_read"]
            uncached_usd += (u_in / 1e6) * p["input"] + (c_w / 1e6) * p["cache_write"]
            output_usd += (out / 1e6) * p["output"]
            billed_usd += float(d.get("actualBilledUsd", 0.0))
    else:
        # Baseline A / B (plain Pi without plugin): read from result.json agent_result
        ar = result_data.get("agent_result") or {}
        default_key = "google/gemini-3.5-flash" if cfg == "A" else "google/gemini-3.5-flash-lite"
        p = PRICES[default_key]
        total_in = int(ar.get("n_input_tokens") or 0)
        c_r = int(ar.get("n_cache_tokens") or 0)
        u_in = max(0, total_in - c_r)
        out = int(ar.get("n_output_tokens") or 0)
        cached_tok = c_r
        uncached_tok = u_in
        output_tok = out
        cached_usd = (c_r / 1e6) * p["cache_read"]
        uncached_usd = (u_in / 1e6) * p["input"]
        output_usd = (out / 1e6) * p["output"]
        billed_usd = 0.0
        # Derive per-turn latency from consecutive assistant timestamps in pi-events.jsonl for baselines A and B
        # (Pi stamps assistant.timestamp at message_start, so consecutive assistant deltas measure turn latency)
        ev_rows = _read_jsonl(trial_dir / "pi-events.jsonl")
        last_asst_ts: int | None = None
        for ev in ev_rows:
            if ev.get("type") == "message_end":
                m = ev.get("message") or {}
                ts = m.get("timestamp")
                if m.get("role") == "assistant" and isinstance(ts, (int, float)):
                    if last_asst_ts is not None and ts > last_asst_ts:
                        latencies.append(float(ts - last_asst_ts))
                    last_asst_ts = int(ts)

    # Wall clock from Harbor result.json timestamps if present
    wall_sec = 0.0
    started = result_data.get("started_at")
    finished = result_data.get("finished_at")
    if isinstance(started, str) and isinstance(finished, str):
        from datetime import datetime
        try:
            t0 = datetime.fromisoformat(started.replace("Z", "+00:00"))
            t1 = datetime.fromisoformat(finished.replace("Z", "+00:00"))
            wall_sec = max(0.0, (t1 - t0).total_seconds())
        except ValueError:
            pass

    total_in_all = cached_tok + uncached_tok + write_tok
    cache_hit_rate = (cached_tok / total_in_all) if total_in_all > 0 else 0.0

    return {
        "task": trial_dir.name,
        "present": result_path.exists(),
        "reward": reward,
        "passed": reward >= 1.0,
        "plugin_loaded": plugin_loaded,
        "cached_input_usd": round(cached_usd, 6),
        "uncached_input_usd": round(uncached_usd, 6),
        "output_usd": round(output_usd, 6),
        "total_ref_usd": round(cached_usd + uncached_usd + output_usd, 6),
        "actual_billed_usd": round(billed_usd, 6),
        "cache_hit_rate": round(cache_hit_rate, 4),
        "switches": switches,
        "latencies_ms": latencies,
        "wall_sec": round(wall_sec, 1),
        "mean_abs_estimate_error_usd": round(statistics.mean(abs_errors), 6) if abs_errors else 0.0,
    }


def aggregate(runs_dir: Path) -> dict[str, Any]:
    summary: dict[str, Any] = {}
    for cfg in ("A", "B", "Best"):
        trials = []
        all_latencies: list[float] = []
        for task in HELDOUT_TASKS:
            t = _cost_breakdown_for_trial(cfg, runs_dir / cfg / task)
            trials.append(t)
            all_latencies.extend(t["latencies_ms"])

        completed = [t for t in trials if t["present"]]
        passed = sum(1 for t in trials if t["passed"])
        tot_ref = sum(t["total_ref_usd"] for t in trials)
        tot_cached_usd = sum(t["cached_input_usd"] for t in trials)
        tot_uncached_usd = sum(t["uncached_input_usd"] for t in trials)
        tot_out_usd = sum(t["output_usd"] for t in trials)
        tot_billed = sum(t["actual_billed_usd"] for t in trials)
        avg_cache_hit = statistics.mean([t["cache_hit_rate"] for t in completed]) if completed else 0.0
        med_lat = statistics.median(all_latencies) if all_latencies else 0.0
        avg_wall = statistics.mean([t["wall_sec"] for t in completed]) if completed else 0.0
        tot_switches = sum(t["switches"] for t in trials)

        summary[cfg] = {
            "completed_tasks": len(completed),
            "passed_tasks": passed,
            "total_tasks": len(HELDOUT_TASKS),
            "total_ref_usd": round(tot_ref, 6),
            "cost_per_passed_ref_usd": round(tot_ref / passed, 6) if passed > 0 else None,
            "cached_input_ref_usd": round(tot_cached_usd, 6),
            "uncached_input_ref_usd": round(tot_uncached_usd, 6),
            "output_ref_usd": round(tot_out_usd, 6),
            "actual_billed_usd": round(tot_billed, 6),
            "avg_cache_hit_rate": round(avg_cache_hit, 4),
            "median_latency_ms": round(med_lat, 1),
            "avg_wall_clock_sec": round(avg_wall, 1),
            "total_switches": tot_switches,
            "plugin_loaded_count": sum(1 for t in trials if t["plugin_loaded"]),
            "trials": trials,
        }
    return summary


def compute_brier(predictions: dict[str, float], outcomes: dict[str, int]) -> float:
    keys = sorted(predictions.keys())
    sq_errors = [(predictions[k] - outcomes[k]) ** 2 for k in keys]
    return round(sum(sq_errors) / len(sq_errors), 4)


def main() -> None:
    parser = argparse.ArgumentParser(description="Aggregate Copperline Harbor held-out results.")
    parser.add_argument("--runs-dir", type=Path, default=REPO_ROOT / "runs" / "heldout")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    res = aggregate(args.runs_dir)
    if args.json:
        print(json.dumps(res, indent=2))
        return

    print("| Config | Passed / 5 | Total Ref USD | Ref USD / Passed | Cached / Uncached / Output USD | Actual Billed | Cache Hit | Med Lat (ms) | Avg Wall (s) | Switches |")
    print("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
    for cfg in ("A", "B", "Best"):
        s = res[cfg]
        cpp = f"${s['cost_per_passed_ref_usd']:.4f}" if s["cost_per_passed_ref_usd"] is not None else "N/A (0 passed)"
        split = f"${s['cached_input_ref_usd']:.4f} / ${s['uncached_input_ref_usd']:.4f} / ${s['output_ref_usd']:.4f}"
        print(
            f"| **{cfg}** | {s['passed_tasks']}/5 ({s['completed_tasks']} run) | ${s['total_ref_usd']:.4f} | {cpp} | "
            f"{split} | ${s['actual_billed_usd']:.2f} | {s['avg_cache_hit_rate']*100:.1f}% | "
            f"{s['median_latency_ms']:.0f} | {s['avg_wall_clock_sec']:.1f} | {s['total_switches']} |"
        )


if __name__ == "__main__":
    main()
