# Copperline Pi Model-Routing Plugin — Architecture & Design (`DESIGN.md`)

> **Pinned Platform:** `@earendil-works/pi-coding-agent@1.8.0` + **`harbor==0.28.0`** (`eval/copperline_pi_agent.py:CopperlinePiAgent`)  
> **Policy:** [`POLICY.md`](POLICY.md) / [`policy/policy.yaml`](policy/policy.yaml)  
> **Prices:** [`prices/prices.yaml`](prices/prices.yaml)  
> **Held-Out Tasks (unchanged):** [`HELDOUT.md`](HELDOUT.md)

---

## 1. Architecture Overview

Copperline's routing plugin (`plugin/src/index.ts`) sits inside Pi 1.8.0 as a first-class extension that registers:
1. **Level 1 (Per-call routing):** Virtual model `copperline/auto` via `pi.registerVirtualModel<RouterState>(...)`, invoked by Pi before every LLM call (`user`, `continuation`, `retry`, `direct`).
2. **Level 2 (Sub-task routing):** Tool `delegate_subtask` (`plugin/src/subtask.ts`), spawning an isolated fresh-context call with a bounded written spec (`<= 4,000` tokens) on an economy model without invalidating the main session's warm prompt cache.
3. **Observability & Governance:** Fail-closed startup loader (`plugin/src/config.ts`), multi-provider usage normalizer (`plugin/src/usage.ts`), cache-aware pre-switch estimator (`plugin/src/estimator.ts`), live signal tracker (`plugin/src/signals.ts`), JSONL trace logger + offline replay (`plugin/src/logger.ts`), and `/route` visibility + kill switch.

```
User / Harbor Task
        │
        ▼
  Pi 1.8.0 Session (--model copperline/auto)
        │
        ├──► Level 1: route(request, ctx)
        │       ├─► SignalTracker (touched paths, tool failures, failing tests, repeated edits, thinking blocks)
        │       ├─► Swappable DecisionEngine (ADVICE ONLY: rulesEngine | classifierEngine)
        │       ├─► CacheTracker + stayVsSwitch (warm TTL, compaction reset, thinking-drop penalty)
        │       └─► Policy Arbiter (policy/policy.yaml: kill switch, protected floors, step-up/down, retry fallback)
        │               └─► Physical model (Google Gemini Free | OpenRouter :free)
        │
        ├──► Read-only hooks:
        │       ├─► before_provider_request (prefix hash ONLY — returns undefined, NEVER mutates bytes!)
        │       ├─► after_provider_response (HTTP status & latency)
        │       ├─► message_end (multi-provider normalizeUsage -> actual cost vs estimate error)
        │       └─► session_compact (resets CacheTracker to cold)
        │
        └──► Level 2: delegate_subtask tool
                └─► Compact spec (<= 4k tokens) + protected-path floor check -> isolated fresh context
```

---

## 2. Platform Finding: `pi.setModel()` Timing vs. `pi.registerVirtualModel()` (Requirement 9)

We verified pinned **`@earendil-works/pi-coding-agent@1.8.0`** both **statically** (`dist/core/agent-session.js`) and **dynamically at runtime** (`plugin/test/setModelTiming.test.ts`, running a real 2-turn `@earendil-works/pi-agent-core@1.8.0` `Agent` loop with a mocked `streamFn` and tool call):

- **Runtime test & result:**
  1. **With Pi 1.8.0's `AgentSession` `prepareNextTurnWithContext` hook (`_installAgentNextTurnRefresh()`, line 606):** calling `setModel(modelB)` during Turn 1's tool callback (`afterToolCall` / `tool_execution_end`) **does** take effect on Turn 2's LLM call (`observedModels = ["model-strong-A", "model-cheap-B"]`).
  2. **Without `prepareNextTurnWithContext` (bare `Agent` loop):** mutating `agent.state.model` mid-run does **not** take effect on Turn 2 (`observedModels = ["model-strong-A", "model-strong-A"]`)—it only takes effect on the next user prompt.
  3. **Limitations of `pi.setModel()` for routing:** calling it inside `context` or `before_provider_request` is too late for the current call; it cannot cleanly route `retry` or `direct` (compaction summary) calls; and it overwrites the user's selected model (`model_change` entry) and resets thinking level via `_getThinkingLevelForModelSwitch()`.
- **Why Copperline routes via `pi.registerVirtualModel()` instead:**
  - `route(request, ctx)` runs **immediately before every single LLM request** (`user`, `continuation`, `retry`, `direct`), keeping virtual selection (`copperline/auto`) separate from physical dispatch (`google/gemini-3.5-flash`, `google/gemini-3.5-flash-lite`, `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, `openrouter/recursive/flint-v1.1:free`).
  - Router `state` is branch-aware and survives `session_compact`.
- **Harbor Pin & Adapter:** All container evaluations run through pinned **`harbor==0.28.0`** using our custom adapter [`eval/copperline_pi_agent.py`](eval/copperline_pi_agent.py) (`CopperlinePiAgent`), which installs `@earendil-works/pi-coding-agent@1.8.0`, mounts `models/models.json`, and writes `copperline-decisions.jsonl` directly to Harbor's `agent/` log directory (`5/5` held-out `Best` traces contain `recordType: "plugin_loaded"`).

---

## 3. Two Levels of Routing: Exact Context & Cost Comparison (Requirement 4)

| Routing Level | Mechanism | Context Received | Prompt Cache Behavior | Reference Cost Formula (and Live Measurement) |
| :--- | :--- | :--- | :--- | :--- |
| **Level 1 (Per-call in session)** | `pi.registerVirtualModel("copperline/auto")` | Full Pi conversation transcript (`system + tools + user + assistant + toolResults`), left untouched by our plugin (`before_provider_request` is read-only). | **Warm** on consecutive same-model calls within TTL (`cache_read` = 25% of input on Gemini); **Cold** on cross-model switch or after `session_compact` (full prefix re-billed at `cache_write`/`input` + `2,000`-token thinking-drop penalty). | `sharedPrefix * cache_read + delta * input + out * output` (stay) vs. `fullPrefix * cache_write + delta * input + (out + thinkingPenalty) * output` (switch). Held-out `Best` mean: `$0.00082/call` ref (`$0.00` billed). |
| **Level 2 (Isolated sub-task)** | `delegate_subtask` tool (`plugin/src/subtask.ts`) | **Fresh context**: short system prompt + compact written spec (`objective`, `files`, `constraints`, `expected_output`, `context_excerpt`), hard-capped at `policy.subtask_routing.max_spec_tokens` (`4,000` tokens). Main transcript is **never** sent. | **Always cold** (`cacheRead = 0`), avoiding any cache miss on the main session's warm prefix. Protected paths in `files` enforce `strong` floor automatically. | `specTokens * input + out * output` at `openrouter/recursive/flint-v1.1:free` (`$0.08/$0.32`) or `strong` if floor applies. Measured live in `runs/smoke/subtask_and_classifier.jsonl`: **65 spec tokens, 0 cached, `$0.000251` ref** (economy) and **`$0.001339` ref** (`payments/settlement.py` floor-enforced). |

---

## 4. Policy Separation, Two Swappable Engines & Prompt-Injection Threat Model (Requirements 1 & 2)

- **Hard separation:** `policy/policy.yaml` is loaded fail-closed by `plugin/src/config.ts`. Any unknown top-level key (e.g., a silently renamed `protected_path_rules` key), missing model, or empty `protected_paths` list throws `PolicyValidationError` at startup.
- **Engine 1 — `rules` (`plugin/src/engines/rulesEngine.ts`):** Zero-LLM logistic/feature scorer (< 1 ms, `$0` overhead) emitting `{ recommendedTier, recommendedModel, recommendedEffort, confidence, rationale, features }`.
- **Engine 2 — `classifier` (`plugin/src/engines/classifierEngine.ts`):** Hosted classifier calling a lightweight model (`gemini-3.5-flash-lite` or `recursive/flint-v1.1:free`) with a 3,500 ms timeout and fail-safe fallback to `strong` (never fails open to `cheap`). Live-verified in `runs/smoke/subtask_and_classifier.jsonl` (`715 ms`, `fallback=false`).
- **Hot-swappable without touching policy:** Switch via `--route-engine rules|classifier`, `COPPERLINE_ENGINE=...`, or `/route engine rules|classifier` (replayed offline over all 53 held-out decisions in `plugin/test/replayAndIntegrity.test.ts`).
- **Prompt-injection threat model (Brief Question `[64]`):** Because policy floors prevent task text from pushing a protected path *below* `strong`, an attacker injecting persuasive text into an issue cannot force a silent quality downgrade—**but they CAN still gain cost inflation (denial-of-wallet)** by injecting complex keywords ("race condition, distributed deadlock, security refactor") to push routine work *up* to `strong`/`heavy`. Copperline bounds this asymmetric risk through `budgets.per_task_reference_usd_ceiling` (`$0.75`, blocking further escalation to `heavy`), `budgets.max_switches_per_task` (`4`), and ignoring prompt claims of cheapness/complexity when live failure signals are absent during warm continuations.

---

## 5. Cache-Aware Switching, Numeric Break-Even Rule & Context Integrity (Requirements 3 & 5)

- **Pre-switch `stayVsSwitch` (`plugin/src/estimator.ts`):** Prices staying on the warm current model (`sharedPrefix * cache_read + delta * input + expectedOut * output`) against switching to a cold candidate (`fullPrefix * cache_write + delta * input + (expectedOut + thinkingDropPenalty) * output`), both for the next call and amortized over `amortization_turns` (3).
- **Explicit numeric break-even rule (`estimateStayVsSwitch` & `policyEngine.ts`):**
  - `upfrontSwitchPenaltyUsd = switchNextCallUsd - stayNextCallUsd`
  - `perTurnWarmSavingsUsd = staySubsequentWarmTurnUsd - switchSubsequentWarmTurnUsd`
  - `breakEvenTurns = 1` if `upfrontSwitchPenaltyUsd <= 0` (cold cache); else `1 + ceil(upfrontSwitchPenaltyUsd / perTurnWarmSavingsUsd)` when `perTurnWarmSavingsUsd > 0`; else `null`.
  - A down-switch is permitted only when `breakEvenTurns !== null && breakEvenTurns <= amortization_turns` (3) and amortized savings ≥ 15% (`stay_exceeds_break_even_turns` / `stay_insufficient_amortized_savings`).
- **60k-token warm-cache paradox verified (`plugin/test/estimator.test.ts`):** Reproduces the brief's exact numbers (`3,000` units staying warm vs. `15,000` units switching cold = 5× dearer next call; `upfrontSwitchPenalty = 12,000` units, `perTurnWarmSavings = 1,500` units → **`breakEvenTurns = 9` turns**, vs. **`1` turn** after `session_compact` resets cache to cold).
- **Context integrity guarantees:**
  1. `before_provider_request` is strictly **read-only** (computes a SHA-256 prefix hash and returns `undefined`; never alters system prompt or tool declarations).
  2. `session_compact` calls `cacheTracker.markCompacted()`, marking all per-model caches cold so post-compaction step-down is priced accurately.
  3. Cross-model switches off a thinking-enabled model include a `2,000`-token `thinking_drop_penalty_tokens` cost to account for Pi dropping incompatible thinking blocks.
  4. Effort/thinking changes on Gemini (`effort_breaks_cache: true`) are priced like a cache-breaking switch.

---

## 6. Continuity from Wednesday's Interim Incidents

All three failure mechanisms authored in `interim/world/scenarios/` directly shaped our plugin's safeguards and regression tests (`plugin/test/policyAndScenarios.test.ts`):

| Interim Incident | Safeguard Built Into Plugin | Automated Test |
| :--- | :--- | :--- |
| `policy-floor-silent-downgrade` | Fail-closed YAML key validator (`loadAndValidatePolicy`) + prompt-immune `evaluateProtectedPathFloor()` | `plugin/test/policyAndScenarios.test.ts` |
| `provider-usage-schema-drift` | Multi-provider `normalizeUsage()` (Pi, OpenAI/OpenRouter, Anthropic, Gemini) + `usageSchemaWarning` on phantom zero-cache | `plugin/test/policyAndScenarios.test.ts` |
| `gateway-dropped-model-routes` | Registry availability check + lateral/upward `retry_floor_preserving_fallback` across Google ↔ OpenRouter | `plugin/test/policyAndScenarios.test.ts` |

---

## 7. Two-Provider Free-Tier Model Pool & Cost Accounting

To keep evaluation **100% free ($0.00 actual billed)** while preserving realistic routing economics (`>= 3x` spread between strong and cheap):
- `prices/prices.yaml` pairs each free-tier model with published reference list prices (`google/gemini-3.5-flash` at `$0.30/$2.50` vs `google/gemini-3.5-flash-lite` at `$0.10/$0.40` = 3.0×/6.25×; `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` at `$0.60/$2.40` vs `openrouter/recursive/flint-v1.1:free` at `$0.08/$0.32` = 7.5×).
- Every JSONL decision record, end-of-task receipt, and `RESULTS.md` table reports **both** `reference_usd` (used by `stayVsSwitch` and baseline comparisons) and `actual_billed_usd` (`$0.00`).

---

## 8. Non-Held-Out Tuning Observations (`BerriAI__litellm-14715`)

Before running any task in `HELDOUT.md`, we executed a full Harbor tuning run on `swe-rebench/BerriAI__litellm-14715` (kept strictly outside `RESULTS.md`):
- **Plugin proof & caching:** `copperline-pi-router@1.0.0` loaded cleanly (`pi-stderr.log` empty), executed 67 routed calls, achieved an **89.4% prompt cache hit rate** (`1,731,255 / 1,937,213` tokens cached), and median call latency of **3,172 ms** (below our 4,000 ms target).
- **Live cross-provider failover:** On Turn 7, `google/gemini-3.5-flash` returned HTTP `503`; `retry_floor_preserving_fallback` automatically switched to `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (HTTP `200` in 3,041 ms) without terminating the task.
- **Tuning adjustments made from this run (before held-out evaluation):**
  1. Initial read/grep/find exploration during the first 6 turns was previously counted as `stagnantTurns`, causing premature escalation advice; updated `SignalTracker` to treat initial exploration as progress.
  2. Calibrated `rulesEngine.ts` (`strong` threshold `0.52 -> 0.65`, prior `-0.35 -> -0.65`) so localized single-issue tasks start on `cheap` (`google/gemini-3.5-flash-lite`) and escalate to `strong`/`heavy` via live failure signals rather than over-allocating `strong` on turn 0.

