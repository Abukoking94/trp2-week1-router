# Week 1 Failures Log & Prediction Scoring (`FAILURES.md`)

> **Comparison baseline:** [`PREDICTIONS.md`](PREDICTIONS.md) (committed prior to Wednesday 20:00 UTC and **never edited**).  
> **Scoring rule:** Brier Score (Brier 1950): $\text{BS} = \frac{1}{N}\sum_{i=1}^N (p_i - o_i)^2$, where $0.0000$ is perfect and $0.2500$ is uninformative hedging at $p=0.50$.

---

## 1. Brier Score Against Wednesday's `PREDICTIONS.md`

| Scenario ID | Predicted $p_i$ | Observed $o_i$ | $(p_i - o_i)^2$ | Evidence from Tuning & Held-Out Runs |
| :--- | :---: | :---: | :---: | :--- |
| `policy-floor-silent-downgrade` | 0.20 | **0** (Did not occur) | `0.0400` | Fail-closed YAML validator (`loadAndValidatePolicy`) and `evaluateProtectedPathFloor` prevented all silent downgrades across tuning, all 5 held-out `Best` runs, and 16/16 unit tests. |
| `provider-usage-schema-drift` | 0.80 | **1** (Occurred) | `0.0400` | Observed live in tuning run [`runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl`](runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl): turns 1, 2, 3, 4, and 6 on `google/gemini-3.5-flash` reported `cacheRead: 0` on repeated warm prefixes (`> 1,024` tokens), triggering our `usageSchemaWarning` detector, before reporting `cacheRead: 12,727` on turn 5; Pi also emitted `totalFromProvider: false` while free tiers billed `$0.00`. |
| `gateway-dropped-model-routes` | 0.60 | **0** (Did not occur) | `0.3600` | Zero HTTP `404`/`403` missing-route errors occurred during Harbor runs (`runs/heldout/`, `runs/tuning/BerriAI__litellm-14715/`) because every model alias in [`models/models.json`](models/models.json) and [`prices/prices.yaml`](prices/prices.yaml) was pre-verified after the 9 December 2026 live probe recorded in [`interim/observations/live_run_2026-12-09.json`](interim/observations/live_run_2026-12-09.json) eliminated retired `gemini-2.5-flash` (404) and region-blocked `muse-ember-1.1:free` (403). *(However, transient HTTP 503/429 provider errors did occur—logged below.)* |
| **Overall Brier Score** | — | — | **0.1467** | $(0.0400 + 0.0400 + 0.3600) / 3 = \mathbf{0.1467}$ (well calibrated vs. `0.2500` naive baseline). |

### Artifact-Path Reconciliation for Frozen `PREDICTIONS.md`
Because [`PREDICTIONS.md`](PREDICTIONS.md) was committed and frozen on Wednesday 9 December 2026 (prior to plugin implementation), its pre-implementation rationales used planned/shortened names. Every cited artifact maps to an existing committed file in this repository:

| Reference in Frozen `PREDICTIONS.md` | Exact Committed File in This Repository |
| :--- | :--- |
| `policy.yaml` | [`policy/policy.yaml`](policy/policy.yaml) |
| `policy_loader.ts` *(planned name)* | [`plugin/src/config.ts`](plugin/src/config.ts) (`loadAndValidatePolicy`) & [`plugin/test/policyAndScenarios.test.ts`](plugin/test/policyAndScenarios.test.ts) |
| `live_run_2026-12-09.json` / live probes | [`interim/observations/live_run_2026-12-09.json`](interim/observations/live_run_2026-12-09.json) |
| Pi model catalog / route aliases | [`models/models.json`](models/models.json) & [`prices/prices.yaml`](prices/prices.yaml) |

---

## 2. Real Failures Observed During Tuning and Held-Out Runs

### Failure 1 — Cross-Model Thinking Signature Incompatibility (`HTTP 400`, Held-Out `Best`)
- **Where observed:** `runs/heldout/Best/sigma67__ytmusicapi-909_interface/` (Turn 7 in `copperline-decisions.jsonl` & `pi-events.jsonl`).
- **Symptom:** After 7 clean turns on `google/gemini-3.5-flash-lite` (`51.7%` cache hit rate), live failure signals triggered `step_up_live_signal` to `google/gemini-3.5-flash`. The Gemini API immediately rejected the request with **HTTP 400**:
  > `Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly... function call default_api:bash, position 2.`
- **Root cause:** `gemini-3.5-flash-lite` is a non-thinking model (`reasoning: false`) and emits historical `toolCall` / `functionCall` parts **without** `thought_signature` metadata. When the router upgraded mid-session to thinking-enabled `gemini-3.5-flash` (`reasoning: true`), Pi replayed the prior `flash-lite` tool calls verbatim, violating Gemini's thinking-model API contract.
- **What we learned (fix for next iteration):** Never step up mid-session from a non-thinking Gemini model to a thinking Gemini model on the same raw tool-call transcript; instead either (a) cross-provider step-up to OpenAI-compatible `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, (b) trigger `session_compact` before switching onto a Gemini thinking model, or (c) set `thinkingLevel: "off"` when inheriting non-thinking Gemini tool history.

### Failure 2 — Free-Tier Rate-Limit / Quota Exhaustion (`HTTP 429`, Held-Out `A`, `B`, `Best`)
- **Where observed:** 4/5 `Best` tasks, 3/5 `A` tasks, and 4/5 `B` tasks (`runs/heldout/{A,B,Best}/*/pi-events.jsonl`).
- **Symptom:** Google AI Studio returned **HTTP 429** (`You exceeded your current quota... metric: generativelanguage.googleapis.com/generate_content_free_tier_requests`) and OpenRouter returned **HTTP 429** on `pyinfra-dev__pyinfra-1679_interface` Turn 4 (`openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`), terminating runs mid-investigation and resulting in `0/5` held-out pass rate across all three configurations.
- **Root cause:** Running multi-turn coding agents (20–60 requests per task) with `max-parallel: 2` against free-tier per-minute and daily request quotas exhausts Google's free-tier bucket before SWE-rebench tasks finish. Additionally, Pi does not trigger a `retry` route event on terminal quota `429` messages when the upstream message marks quota exhausted.
- **What we learned:** A production router operating under tight per-provider RPM/RPD caps needs a **quota-aware circuit breaker** (proactively pacing requests and rotating to a second provider *before* hitting HTTP 429 rather than only reacting on `retry`).

### Failure 3 — Provider Overload (`HTTP 503`, Non-Held-Out Tuning Run — Rescued by Failover!)
- **Where observed:** `runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl` (Turns 7–8).
- **Symptom:** `google/gemini-3.5-flash` returned **HTTP 503** after 890 ms on Turn 7.
- **How the plugin handled it:** Pi invoked `route(request)` with `reason: "retry"` and `failed.model = google/gemini-3.5-flash`. Our `retry_floor_preserving_fallback` rule automatically routed Turn 8 across providers to `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, which returned **HTTP 200 in 3,041 ms** and carried the session for 58 more turns at an **89.4% overall cache hit rate**.
- **Unintended side effect caught in tuning:** Staying on `nemotron-3-ultra` (`$0.60/1M` ref) for the remaining 58 turns pushed total reference cost to `$0.399` vs. estimated Pinned-A `$0.225` (`+77.6%`), teaching us that failover to a higher-cost tier should include a **failback policy** once the primary provider recovers and cache cools.

### Failure 4 — Intermittent Zero-Cache Telemetry on Warm Gemini Prefixes (`usageSchemaWarning`)
- **Where observed:** `runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl` (Turns 1, 2, 3, 4, and 6).
- **Symptom:** Repeated prefixes of `2,439` to `16,992` tokens sent seconds apart to `google/gemini-3.5-flash` intermittently reported `cacheRead: 0`, triggering our `usageSchemaWarning` drift alert, while Turn 5 reported `cacheRead: 12,727` (`79%` hit).
- **Root cause:** Google Gemini's **implicit** prompt caching is best-effort and non-deterministic on short/changing tool-result prefixes compared to explicit cache handles.
- **What we learned:** Pre-switch cost estimators should track an **exponential moving average of observed cache hit ratio per model** rather than assuming 100% deterministic implicit cache hits whenever `age < ttl_min`.

### Failure 5 — Evaluation Harness Trial-Extraction Bug & Blocked-Switch Telemetry Bug (Caught & Fixed During Audit)
- **Where observed:** Pre-submission audit of `runs/heldout/{A,B}/copier-org__copier-2646/result.json` and `plugin/src/policyEngine.ts`.
- **Symptoms:**
  1. Our initial GitHub Actions artifact collector used `find -maxdepth 3 -name "result.json" | head -n 1`, which grabbed Harbor's **job-level** summary `result.json` instead of the **trial-level** `result.json` on two baseline trials (`A/copier` and `B/copier`), while `A/sigma67` initially hit a transient Docker compose startup error.
  2. In `plugin/src/policyEngine.ts`, blocked-switch decisions initially recomputed `stayVsSwitch` against `currentModelKey` instead of `candidateModelKey`, collapsing `stayNextCallUsd == switchNextCallUsd` in logs.
- **Root cause & fix:**
  1. Changed the workflow and `eval/run_heldout.sh` to `find -mindepth 3 -maxdepth 3`, added a strict `"trial_name" in result_data` assertion in `eval/checks/aggregate_results.py`, and re-ran those 3 baseline trials so **15/15** committed files under `runs/heldout/` are valid trial-level JSONs with `pi-events.jsonl`, `reward.txt`, and `exception_info: null`.
  2. Fixed `policyEngine.ts` to preserve `preSwitchEst` on all blocked-switch decisions and locked it with a unit test in `plugin/test/policyAndScenarios.test.ts`.

