# Copperline Model Routing Policy (`POLICY.md`)

> **Version:** `1.0.0` (`policy_id: copperline-routing-policy-v1`, `schema_version: 1`)  
> **Owner:** Copperline Platform Engineering  
> **Machine-readable source of truth:** [`policy/policy.yaml`](policy/policy.yaml)  
> **Price table:** [`prices/prices.yaml`](prices/prices.yaml)  
> **Enforcement mode:** **Fail-closed** — if the policy file is missing, malformed, contains renamed/unknown keys, or references an unknown model, the plugin throws `PolicyValidationError` at startup rather than silently falling back to an economy model.

---

## 1. Core Principle: Policy vs. Decision Engine

The routing policy and the decision engine are strictly separated:

- **The Decision Engine** (swappable: `rules` or `classifier`) inspects the prompt and live session signals and emits **advice** (`recommended_tier`, `confidence`, `reason`).
- **The Policy Layer** (`policy/policy.yaml`) is the **authority**. It validates every recommendation against allowed models, path floors, cost ceilings, cache-warmth rules, and step-up/step-down rules.
- **No prompt-driven floor bypass:** Nothing written inside an issue description, ticket comment, or user prompt can push a request below a protected path's minimum tier.
- **Cost-inflation bound:** Because task text can still attempt to push routine work *up* to a pricier tier (denial-of-wallet), escalation is bounded by `budgets.per_task_reference_usd_ceiling` (`$0.75`), `budgets.max_switches_per_task` (`4`), and warm-continuation stickiness.

---

## 2. Allowed Model Pool (2 Providers, $0.00 Free Tiers + Reference List Pricing)

| Tier | Model ID | Provider | Role | Reference Input / Output ($/1M) | Actual Billed | Prompt Cache TTL / Min Tokens |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Heavy (`S`)** | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | OpenRouter | Escalation & strong cross-provider fallback | $0.60 / $2.40 | $0.00 (`:free`) | 5 min / 1,024 *(upstream `:free` typically reports 0 cached)* |
| **Strong (`A`)** | `google/gemini-3.5-flash` | Google Gemini | Pinned `A` baseline & default strong tier | $0.30 / $2.50 | $0.00 (Free Tier) | 5 min / 1,024 *(75% implicit cache read discount)* |
| **Cheap (`B`)** | `google/gemini-3.5-flash-lite` | Google Gemini | Pinned `B` baseline & primary economy tier | $0.10 / $0.40 | $0.00 (Free Tier) | 5 min / 1,024 *(75% implicit cache read discount)* |
| **Cheap (`B2`)** | `openrouter/recursive/flint-v1.1:free` | OpenRouter | Cross-provider economy & Level 2 sub-task worker | $0.08 / $0.32 | $0.00 (`:free`) | 5 min / 1,024 *(upstream `:free` reports 0 cached)* |

- **Price spread:** `gemini-3.5-flash` is **3.0× input / 6.25× output** more expensive than `gemini-3.5-flash-lite`; `nemotron-3-ultra` is **7.5×** more expensive than `flint-v1.1`.
- **Fallback direction:** On provider `404` / `429` / `503` (regression guard for our Wednesday `gateway-dropped-model-routes` incident), fallback moves **laterally or upward** within or above the required tier — never downward across a floor.

---

## 3. Protected Paths (Hard Minimum Tiers) & Human Override Exception

Any task whose prompt or tool activity touches these paths enforces a **minimum tier of `strong`** (`evaluateProtectedPathFloor()` in `plugin/src/signals.ts`, applied in `plugin/src/policyEngine.ts` **after** engine advice):

- `payments/**` — PCI-scoped payment processing logic
- `auth/**` — authentication, tokens, and session security
- `ledger/**` — double-entry accounting invariants
- `crypto/**` — cryptographic signing and key handling
- `migrations/**` — database schema migrations

**Why untrusted prompt text cannot bypass a floor, while an explicit human `/route pin` can:**
- **Untrusted prompt text & engine advice:** Tickets, issues, and LLM outputs are untrusted inputs. Policy floors run *after* the decision engine and override any `cheap` recommendation on protected paths (`floorEnforced: true`).
- **Explicit human-operator emergency exception (`/route pin <model>`):** Only an authenticated engineer typing `/route pin <provider/model>` interactively in their Pi session may intentionally override a path floor (for example, during a strong-tier provider outage or incident triage). This path (`kill_switch_manual_pin`) never fires from prompt text or engine output, sets `killSwitchActive: true`, displays a persistent warning banner (`route:PIN`), and logs an explicit `[HUMAN OVERRIDE]` audit note in `traces/*.jsonl`. By contrast, `/route off` (`kill_switch_off_pinned_A`) pins to `google/gemini-3.5-flash` (`strong`) and therefore **preserves** every `strong` path floor automatically.

*(Regression guard for our Wednesday `policy-floor-silent-downgrade` incident.)*

---

## 4. Budgets & Targets

- **Per-task reference cost ceiling:** `$0.75` (at reference list prices; `$0.00` actual cash on free tier). Reaching 100% of the reference ceiling blocks further escalation to `heavy` (`budgetCeilingHit: true`), while still honoring protected path floors.
- **Latency target:** p50 ≤ `4,000 ms` per LLM call *(observability SLA target tracked in receipts; does not trigger mid-session rerouting by itself)*.
- **Anti-thrashing cap:** Maximum `4` model switches per task (`stay_max_switches_cap`, excluding safety floors, live step-ups, and provider retry failovers).
- **Direct internal requests:** Out-of-loop Pi requests (`reason === "direct"`, such as compaction summaries) route to `compaction_summary_model` (`google/gemini-3.5-flash-lite`, rule `direct_compaction_summary`).

---

## 5. Cache-Aware Stay-vs-Switch & No-Switch Rules

Before switching from the currently warm model `M_curr` to a candidate model `M_cand`, the plugin computes:

1. **`stay_cost`**: If `M_curr` has a warm cache (time since last call `< ttl_min`, no compaction since last call, and prefix ≥ `min_cache_tokens`), the shared prefix is priced at `cache_read` and only the new delta tokens are priced at full `input`.
2. **`switch_cost`**: Switching to `M_cand` loses `M_curr`'s warm prefix cache, so the **entire prefix** is re-billed at `M_cand`'s `cache_write` (or `input`) rate. If `M_curr` produced reasoning/thinking blocks that Pi drops on cross-model switch, an additional `2,000`-token re-derivation penalty is included.
3. **Numeric Break-Even Rule (`plugin/src/estimator.ts` & `plugin/src/policyEngine.ts`):**
   - `upfrontSwitchPenaltyUsd = switchNextCallUsd - stayNextCallUsd`
   - `perTurnWarmSavingsUsd = staySubsequentWarmTurnUsd - switchSubsequentWarmTurnUsd`
   - `breakEvenTurns = 1` if `upfrontSwitchPenaltyUsd <= 0` (cold cache — pays off immediately); otherwise `1 + ceil(upfrontSwitchPenaltyUsd / perTurnWarmSavingsUsd)` when `perTurnWarmSavingsUsd > 0`, or `null` if the candidate never saves money per warm turn.
   - A down-switch is **blocked** (`stay_exceeds_break_even_turns`) whenever `breakEvenTurns === null` or `breakEvenTurns > amortization_turns` (`3`), and also blocked (`stay_insufficient_amortized_savings`) unless 3-turn amortized savings are ≥ **15%**.
4. **Explicit No-Switch Rules (1-to-1 with `plugin/src/policyEngine.ts`):**
   - `stay_same_model_keep_cache` / `stay_protected_path_floor`: Candidate matches current warm model -> stay.
   - `stay_warm_continuation_no_failure`: Engine suggests an upgrade during a warm tool `continuation` with no live failure signals -> stay to keep cache warm.
   - `stay_warm_continuation_blocks_downswitch`: Never switch down mid-turn (`reason === "continuation"`) when cache is warm.
   - `stay_warm_cache_blocks_step_down`: Never step down while current model's cache is warm (`require_cold_cache: true`).
   - `stay_insufficient_clean_turns_for_step_down`: Block step-down until ≥ `2` clean turns pass after a step-up.
   - `stay_exceeds_break_even_turns`: Block step-down when numeric `breakEvenTurns` exceeds `amortization_turns` (`3`) or is `null`.
   - `stay_insufficient_amortized_savings`: Block step-down unless amortized savings over `3` turns are ≥ **15%**.
   - `stay_avoid_lateral_cache_miss`: Never switch laterally between two models in the same tier while warm (except on `retry_floor_preserving_fallback` after a provider error).
   - `stay_max_switches_cap`: Stop engine-only switches once `max_switches_per_task` (`4`) is reached.
   - **Always permit step-up** (`allow_step_up_on_warm_cache: true`) immediately when live failure signals or protected-path floors fire, even on a warm cache.

---

## 6. Live Step-Up and Step-Down Rules

### Step-Up (Automatic Escalation)
Any of the following live signals promotes `cheap → strong` (or `strong → heavy` on persistent failure):
1. **Failing test after cheap edit:** Running tests (`pytest`, `unittest`, `npm test`, `vitest`, `jest`, `cargo test`, `go test`, `node --test`) fails after an edit made by a `cheap`-tier model (`failing_test_after_cheap_edit: true`).
2. **Consecutive tool failures:** `≥ 2` consecutive bash/tool calls returning errors.
3. **Repeated edits to the same file:** `≥ 3` edits to the same file without passing tests.
4. **Stagnant turns:** `≥ 3` consecutive turns with no progress *(note: initial `read`/`grep`/`find`/`ls` exploration during turns 0–5 counts as progress, not stagnation)*.

### Step-Down (Controlled De-Escalation)
Stepping down from `strong/heavy → cheap` is allowed **only** when ALL four conditions hold:
1. No protected path floor is active.
2. The prompt cache is **cold** (right after compaction, idle past provider TTL, or when delegating a fresh Level 2 sub-task).
3. At least `2` clean passing turns have elapsed since the last step-up.
4. Pre-switch `stayVsSwitch` confirms switching down is cheaper.

---

## 7. Level 2 Sub-Task Routing

When the main session needs bounded, self-contained work (e.g., searching a codebase, summarizing a module, drafting unit-test scaffolding, or checking a small helper), the `delegate_subtask` tool spawns an isolated fresh context with a compact written spec (`≤ 4,000` tokens) on `openrouter/recursive/flint-v1.1:free` (or `strong` if a protected path is listed). This avoids paying a full-session cache miss on the main conversation while logging exact sub-task spec size, model, and cost.

---

## 8. Engineer Visibility & Kill Switch

- **Per-decision summary:** Every route prints/stores a concise one-line status (`[route] strong(google/gemini-3.5-flash) | rule=... | stay=$... vs switch=$...`).
- **`/route` command:** Explains the latest routing decisions in plain English, shows current engine, policy floor status, and cache warmth.
- **Kill switch:**
  - `/route off` — disables dynamic routing immediately and pins the session to `google/gemini-3.5-flash` (Strong `A`).
  - `/route pin <provider/model>` — pins all subsequent calls to the chosen allowed model.
  - `/route auto` — re-enables policy-governed routing.
- **End-of-task receipt:** Prints model mix, reference cost, actual billed cost (`$0.00` free tier), cache hit rate, switch count, and **Estimated Pinned-A Cost (explicitly labeled as an estimate)**.
