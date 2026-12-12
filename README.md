# TRP2 Week 1: Copperline Pi Model Router (`week1-router`)

Cache-aware, policy-governed model-routing plugin for the Pi coding agent, built for Copperline's engineering platform and evaluated through Harbor on the 5 shared held-out SWE-rebench tasks using 100% free-tier APIs (Google Gemini Free Tier + OpenRouter `:free`, `$0.00` actual cash spent).

## Pinned Platform

- **Pi version:** `@earendil-works/pi-coding-agent@1.8.0`
- **Harbor version:** `harbor==0.28.0`
- **Harbor agent adapter:** [`eval/copperline_pi_agent.py`](eval/copperline_pi_agent.py) (`eval.copperline_pi_agent:CopperlinePiAgent`)

## Quick Commands

### 1. Install the plugin into pinned Pi `1.8.0` (one command)
```bash
npm install -g @earendil-works/pi-coding-agent@1.8.0 && npm --prefix plugin ci --no-audit --no-fund && mkdir -p ~/.pi/agent && cp models/models.json ~/.pi/agent/models.json
```
*(Run inside a container: `pi -e ./plugin/src/index.ts --model copperline/auto`.)*

### 2. Run a configuration through Harbor `0.28.0` on a list of task IDs (one command)
```bash
# Replace `Best` with `A`, `B`, or `oracle` (reads the 5 IDs from HELDOUT.md)
bash eval/run_heldout.sh Best
```

### 3. Reproduce all tests, traces, and `RESULTS.md` numbers locally
```bash
python eval/tests/test_prices.py && python eval/checks/export_traces.py && python eval/checks/aggregate_results.py --runs-dir runs/heldout && npm --prefix plugin run typecheck && npm --prefix plugin test
```

## Repository Map (All Required Deliverables)

| Path | Purpose |
| :--- | :--- |
| [`MEMO.md`](MEMO.md) | One-page memo to Copperline's VP of Engineering (leads with recommendation, savings/costs, engineer visibility, kill switch) |
| [`POLICY.md`](POLICY.md) / [`policy/policy.yaml`](policy/policy.yaml) | Human-readable (`v1.0.0`) and fail-closed machine-enforced Copperline routing policy |
| [`DESIGN.md`](DESIGN.md) | Concise (≤ 2 pages) architecture: shared `DecisionEngine` interface, Level 1 & 2 context/costs, switch-cost math, compaction, and Pi `1.8.0` `setModel()` runtime proof |
| [`HELDOUT.md`](HELDOUT.md) | Shared 5 SWE-rebench held-out task IDs (committed unchanged) |
| [`RESULTS.md`](RESULTS.md) | Held-out evaluation table (`A`, `B`, and `Best` on the 5 `HELDOUT.md` IDs only), matching `runs/heldout/` and `traces/` row-by-row |
| [`runs/`](runs/) | Harbor outputs (`runs/heldout/{A,B,Best}/` with `result.json`, `reward.txt`, `pi-events.jsonl`, and `receipt.json` for `Best`; plus separated `runs/oracle/`, `runs/tuning/`, and `runs/smoke/`) |
| [`traces/`](traces/) | One deduplicated JSONL record per decision for all 5 `Best` held-out runs (engine inputs/output, policy rule, stay/switch estimates, reported usage, and `task_outcome`) |
| [`PREDICTIONS.md`](PREDICTIONS.md) | Calibrated failure probabilities committed prior to Wednesday 20:00 UTC (**untouched**; verified in git history before held-out runs) |
| [`FAILURES.md`](FAILURES.md) | Every failure observed across tuning and held-out runs, matched to `PREDICTIONS.md` with Brier score **`0.1467`** |
| [`CLAIMS.md`](CLAIMS.md) | Calibrated claims table with explicit confidence levels, backing files, scope limits, and Code Confidence statement |
| [`KNOWN_GAPS.md`](KNOWN_GAPS.md) | Complete disclosure of all 11 known evaluation, routing, context, and estimator gaps |
| [`prices/prices.yaml`](prices/prices.yaml) / [`models/models.json`](models/models.json) | 2-provider free-tier model pool with reference list rates (≥ 3× spread), cache TTLs, and Pi catalog config |
| [`plugin/`](plugin/) | Original TypeScript Pi `1.8.0` extension + 19/19 unit, trace-integrity, replay, and runtime `setModel()` tests |
| [`eval/`](eval/) | Custom Harbor adapter, held-out runner, price/policy tests, trace exporter, and `RESULTS.md` aggregator |
| [`interim/`](interim/) | Wednesday Sim Hours world v2, 3 admitted scenarios, admission verdicts, sources, and plays |

## Credits & Authorship

- **Reference material consulted (not forked):** We read Pi `1.8.0`'s bundled reference examples (`examples/extensions/jev-router.ts`, `examples/extensions/provider-payload.ts`, and `examples/extensions/subagent/index.ts`) and docs (`docs/virtual-models.md`, `docs/models-configuration.md`) solely to verify official Pi `1.8.0` extension hook signatures (`pi.registerVirtualModel`, `before_provider_request`, `session_compact`, `appendUsage`). No third-party router package was forked or copied.
- **100% original code authored for this repository:** All files under `plugin/src/`, `plugin/test/`, `policy/`, `prices/`, `models/`, `eval/`, `.github/workflows/harbor-eval.yml`, and all root Markdown documents.
