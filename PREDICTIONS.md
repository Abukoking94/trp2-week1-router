# Week 1 Failure Predictions (`PREDICTIONS.md`)

**Committed before:** Wednesday, 9 December 2026, 20:00 UTC  
**Scoring rule:** Brier score (Brier 1950) against Saturday's `FAILURES.md` — **do not edit after Wednesday 20:00 UTC.**

Each probability below estimates the likelihood (0 to 1) that **my own Pi routing plugin** encounters that failure mode during this week's tuning and held-out SWE-rebench runs through Harbor.

---

## Summary Table

| Scenario ID | Failure Mode | Predicted Probability | Risk Band |
|---|---|---:|---|
| `policy-floor-silent-downgrade` | Policy schema / key or path-floor mismatch silently routing protected tasks below floor tier | **0.20** | Low |
| `provider-usage-schema-drift` | Provider / gateway usage-field schema mismatch causing mis-metered cache hit rate or spend discrepancy | **0.80** | High |
| `gateway-dropped-model-routes` | Missing, retired, or unroutable model endpoint / alias returning 404/403 during routed switches | **0.60** | Moderate-High |

---

## Detailed Reasoning (Grounded in My Planned Plugin & Live Runs)

### 1. `policy-floor-silent-downgrade` — **p = 0.20**
- **Why it is low (but not zero):**
  - Because I author both `policy.yaml` and the plugin's TypeScript policy loader (`policy_loader.ts`) in the same repository, I will enforce strict startup schema validation so any missing or renamed floor key (`floor` / `min_tier`) throws immediately instead of defaulting to `0`.
  - A dedicated unit test modeled directly on `policy-floor-silent-downgrade` will run in CI before any Harbor evaluation.
- **Why it is not 0.05:**
  - Held-out SWE-rebench repositories do not share Copperline's exact `payments/` and `auth/` directory layout. A path-normalization bug (e.g., relative vs. absolute container paths returned by Pi tool events) could still miss a policy path rule during early tuning runs and silently fall through to `default_tier: 1`.

### 2. `provider-usage-schema-drift` — **p = 0.80**
- **Why it is very likely:**
  - My Week 1 model pool uses **heterogeneous providers (OpenRouter + Google Gemini free tiers)**, and our **live probe on 9 December 2026 (`interim/observations/live_run_2026-12-09.json`) already produced three incompatible usage schemas**:
    1. **OpenRouter (`recursive/flint-v1.1:free`)** returned OpenAI-style `usage.prompt_tokens_details.cached_tokens` plus `completion_tokens_details.reasoning_tokens` (which consumed the full completion cap).
    2. **Google Gemini (`gemini-3.5-flash-lite`)** returned `usageMetadata.promptTokenCount`, `candidatesTokenCount`, and a list-shaped `promptTokensDetails`, **omitting `cachedContentTokenCount` completely when uncached**.
    3. **Anthropic** documents top-level `input_tokens`, `cache_creation_input_tokens`, and `cache_read_input_tokens`.
  - Normalizing actual cached vs. uncached token counts across OpenRouter's multi-backend free models and Gemini inside our JSONL decision logger and end-of-task receipt is highly prone to at least one schema/null-field discrepancy during tuning or held-out runs, justifying **p = 0.80**.

### 3. `gateway-dropped-model-routes` — **p = 0.60**
- **Why it is moderate-high:**
  - In our **9 December 2026 live probe (`live_run_2026-12-09.json`)**, we **already hit two real model-route failures on our first test script**:
    1. Calling `models/gemini-2.5-flash` on Google AI Studio returned **HTTP `404`** (*"no longer available to new users, update your code to use models/gemini-3.5-flash-lite"*).
    2. Calling `meta/muse-ember-1.1:free` via OpenRouter returned **HTTP `403`** (*"This model is not available in your region"*).
  - Because free-tier OpenRouter model slugs rotate, get deprecated, or suffer regional/upstream unavailability—and because Pi's model registry (`ctx.modelRegistry.find(...)`) must match exact gateway/provider route aliases inside Harbor containers—there is a substantial probability (**0.60**) that at least one routed model switch hits a missing/unavailable route (`404`/`403`) during our Thursday–Saturday runs unless preflight route checks catch every alias up front.
