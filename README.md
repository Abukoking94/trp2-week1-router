# TRP2 Week 1: Copperline Pi Model Router (`week1-router`)

Cache-aware, policy-governed model-routing plugin for the Pi coding agent (`@earendil-works/pi-coding-agent@1.8.0`), built for Copperline's agent platform and evaluated through pinned **`harbor==0.28.0`** (`eval/copperline_pi_agent.py:CopperlinePiAgent`) on SWE-rebench using 100% free-tier APIs (Google Gemini Free Tier + OpenRouter `:free`).

## Repository Layout

| Path | Description |
| :--- | :--- |
| [`DESIGN.md`](DESIGN.md) | Full architecture, Pi 1.8.0 `setModel()` vs `registerVirtualModel()` timing findings, cache-aware math, tuning lessons, and interim safeguards |
| [`RESULTS.md`](RESULTS.md) | Held-out evaluation results (`A` vs. `B` vs. `Best` on the 5 `HELDOUT.md` tasks), programmatically verified from `runs/heldout/` |
| [`FAILURES.md`](FAILURES.md) | Real failures encountered during tuning & held-out runs + **Brier score (`0.1467`)** scored against Wednesday's untouched `PREDICTIONS.md` |
| [`runs/`](runs/) | Committed Harbor run artifacts (`runs/oracle/`, `runs/tuning/`, and `runs/heldout/{A,B,Best}/` with `result.json` + `copperline-decisions.jsonl`) |
| [`POLICY.md`](POLICY.md) / [`policy/policy.yaml`](policy/policy.yaml) | Human-readable and machine-enforced (fail-closed) Copperline routing policy |
| [`prices/prices.yaml`](prices/prices.yaml) | 2-provider model pool (Google Gemini + OpenRouter `:free`) with reference list pricing (≥ 3× spread) and `$0.00` free-tier billing flag |
| [`models/models.json`](models/models.json) | Pi 1.8.0 provider/model catalog configuration (`$GEMINI_API_KEY` + `$OPENROUTER_API_KEY`) |
| [`plugin/`](plugin/) | TypeScript Pi 1.8.0 extension (`copperline/auto` virtual model, `delegate_subtask` Level 2 tool, `rules` + `classifier` swappable engines, `/route` + kill switch, JSONL trace logger + replay) |
| [`eval/`](eval/) | Custom Harbor agent (`eval/copperline_pi_agent.py`), Codespaces runner (`eval/run_heldout.sh`), price tests (`eval/tests/test_prices.py`), and programmatic results aggregator (`eval/checks/aggregate_results.py`) |
| [`HELDOUT.md`](HELDOUT.md) | Shared 5 SWE-rebench held-out tasks (committed unchanged) |
| [`PREDICTIONS.md`](PREDICTIONS.md) | Calibrated failure probabilities committed before Wednesday 20:00 UTC (**unmodified**; scored on Saturday against `FAILURES.md`) |
| [`interim/`](interim/) | Wednesday Week 1 Interim Sim Hours world v2, 3 admitted scenarios, admission verdicts, sources, plays, and live API observations |

## Local Verification (Unit Tests & Platform Checks)

```bash
# 1. Python price & policy validation
python eval/tests/test_prices.py

# 2. TypeScript typecheck + full unit & Pi 1.8.0 setModel timing suite
cd plugin
npm ci
npm run typecheck
npm test
```

## Running Harbor Evaluations (Free GitHub Codespaces)

1. Open this repository in **GitHub Codespaces** (`.devcontainer/devcontainer.json` pre-installs Docker-in-Docker, Python 3.12, Node 22, Harbor, and plugin dependencies).
2. Export your free provider API keys in the Codespaces terminal:
   ```bash
   export GEMINI_API_KEY="your-gemini-key"
   export OPENROUTER_API_KEY="your-openrouter-key"
   ```
3. Run the oracle sanity check, then Configs `A`, `B`, and `Best` on the 5 `HELDOUT.md` tasks:
   ```bash
   bash eval/run_heldout.sh oracle
   bash eval/run_heldout.sh A
   bash eval/run_heldout.sh B
   bash eval/run_heldout.sh Best
   python3 eval/checks/aggregate_results.py --runs-dir runs/heldout
   ```
