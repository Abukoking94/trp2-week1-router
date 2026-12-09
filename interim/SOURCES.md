# Mechanism Sources and Observations

This file documents every platform, Pi, and provider mechanism modelled in Copperline's Sim Hours world (`interim/world/world.yaml` v1.1.0) and its three admitted scenarios, citing official documentation by alias, our source inspection of `@earendil-works/pi-coding-agent@1.8.0`, and our live provider API probes executed on **9 December 2026**.

---

## 1. World Mechanisms (`software/copperline-router` v1.1.0)

| World component / behaviour | Mechanism | Source alias | Basis (Docs / Observed) |
|---|---|---|---|
| `pi-runners` (`@earendil-works/pi-coding-agent@1.8.0`) | Runtime model switching via `AgentSession.setModel()` (`dist/core/agent-session.js`, emitting `model_select` after auth check); outbound payload hook `before_provider_request` (`dist/core/sdk.js`, `dist/core/extensions/runner.js`); session compaction (`session_compact` / `docs/compaction.md`) resetting provider prefix caches | **Pi extensions**; **Pi 1.8.0 source audit** | Documented & **Verified in unpacked npm package (`1.8.0`)** |
| `router` (policy vs. decision engine separation, tier floors for `payments/` & `auth/`) | Policy enforces hard tier floors independent of engine advice or ticket text; missing policy field falls back to default tier if unvalidated; zero-LLM session-feature logistic model vs. hosted classifier | **Week 1 brief**; **TwinRouterBench 2026**; **Jev injection report 2026** | Documented |
| `provider` (Anthropic prompt caching rates & TTLs) | 5-minute TTL cache writes bill at 1.25× base input (1-hour TTL at 2.0×); cache reads bill at 0.10× base input (1000 bp) on standard models (down to 0.05× on select frontier tiers); usage splits `input_tokens`, `cache_creation_input_tokens`, and `cache_read_input_tokens` | **Prompt caching prices A** | Documented |
| `provider` (OpenAI / OpenRouter automatic prefix caching) | Automatic prefix caching triggers at ≥ 1,024 tokens in 128-token increments; cached tokens are nested inside `usage.prompt_tokens_details.cached_tokens` | **Prompt caching prices B**; **Live run 2026-12-09 (OpenRouter)** | Documented & **Observed** |
| `provider` (Multi-provider usage schema differences & model retirement 404s) | OpenRouter returns `prompt_tokens_details.cached_tokens` (+ `completion_tokens_details.reasoning_tokens`), Google Gemini returns list-shaped `usageMetadata.promptTokensDetails` (omitting `cachedContentTokenCount` when uncached), and Anthropic returns top-level `cache_read_input_tokens`; calling retired `models/gemini-2.5-flash` returned HTTP `404` | **Live run 2026-12-09 (OpenRouter & Gemini)** | **Observed directly in our own runs** |
| `gateway` (LiteLLM-style model proxy routing & route table) | Routes multi-provider model endpoints between Pi and upstream providers (`gateway/routes.yaml` GitOps sync & hot-reload, per-team RPM limits, 3,000 ms deadlines); dropped/unmapped model aliases return HTTP `404` | **LiteLLM Auto Router**; **Gateway free-tier limits**; **Live run 2026-12-09 (OpenRouter & Gemini)** | Documented & **Observed** |
| `meter` (Cost dashboard & budget alerting) | Prices uncached input at 1.0×, cached input at 0.10× (`cached_price_bp: 1000`), and output at 5× base input; reads cached tokens from a single configured field (`usage.cached_tokens`) | **Prompt caching prices A**; **Prompt caching prices B**; **Live run 2026-12-09 (OpenRouter & Gemini)** | Documented & **Observed** |

---

## 2. Scenario-by-Scenario Mechanism Mapping

### Scenario 1: `policy-floor-silent-downgrade` (Plugin Failure)
- **Mechanism:** `policy_field_renamed` (`router` / `software/model-router@1.0.0`) — Copperline's policy file (`policy.yaml`) was updated in PR #4812 at 13:20 to rename the protected-path tier key from `floor` to `min_tier`, while the Pi v1.8.0 routing plugin still reads `policy.floor`. Without strict fail-closed startup validation, the missing key evaluates to `0`, silently allowing `review` and `plan` tasks on `payments/` and `auth/` to route to economy tier 1 (`gpt-5-mini`) with `fallback=false` and zero provider errors.
- **Sources:** **Week 1 brief**; **Pi 1.8.0 source audit** (`model_select` / `setModel`); **TwinRouterBench 2026**; **Jev injection report 2026**.

### Scenario 2: `provider-usage-schema-drift` (Provider Failure — Directly Observed)
- **Mechanism:** `usage_fields_renamed` (`provider` / `software/llm-provider@1.0.0` + `meter` / `software/usage-meter@1.0.0`) — The upstream provider shifts default responses to API `v2`, reporting cached input tokens under a renamed field (`cache_read_tokens` instead of `cached_tokens`), while Copperline's usage meter only reads `usage.cached_tokens`. Metered cached share drops to 0% and fires a phantom FinOps budget alert (`5097 > 5000`) even though authoritative provider billing (`provider.read_usage`) remains normal (`3439`) with ~75% cached input.
- **Sources:** **Prompt caching prices A** (Anthropic top-level `cache_read_input_tokens`); **Prompt caching prices B** (OpenAI nested `prompt_tokens_details.cached_tokens`); **Live run 2026-12-09 (OpenRouter & Gemini)** (`interim/observations/live_run_2026-12-09.json`).

### Scenario 3: `gateway-dropped-model-routes` (Gateway / Multi-Provider Routing Failure — Documented & Observed)
- **Mechanism:** `routes_dropped` (`gateway` / `software/api-gateway@1.0.0`) — A LiteLLM-style proxy config push (`PR #4815` at 13:30) registering economy OpenRouter and Gemini aliases drops 3 of 10 active routes from Copperline's model proxy gateway (`7 of 10 routes loaded`). Pi's routing plugin continues selecting those economy/standard model aliases per policy, causing ~30% of routed sub-task switches to fail with HTTP `404 no route for request` while the routing plugin and upstream provider remain healthy.
- **Sources:** **LiteLLM Auto Router**; **Gateway free-tier limits**; **Live run 2026-12-09 (OpenRouter & Gemini)** — directly observed real HTTP `404` (`models/gemini-2.5-flash` unavailable) and HTTP `403` (`meta/muse-ember-1.1:free` unavailable in region).

---

## 3. Primary Empirical Evidence (Executed 9 December 2026)

### A. Live Provider API Probes (`interim/observations/live_run_2026-12-09.json`)
Executed `2026-12-09T12:04:41Z`–`2026-12-09T12:07:15Z` (zero secrets committed):
1. **OpenRouter (`recursive/flint-v1.1:free` & `meta/muse-ember-1.1:free`):** Calling `meta/muse-ember-1.1:free` returned HTTP `403` (*"This model is not available in your region"*). On `recursive/flint-v1.1:free`, two consecutive calls with a 2,618-token system prompt followed by a `[ts=...]` mutated prefix (2,625 tokens) returned OpenAI-style nested `usage.prompt_tokens_details.cached_tokens: 0`, `cache_write_tokens: 0`, and `completion_tokens_details.reasoning_tokens: 16` (consuming the full 16-token completion cap).
2. **Google Gemini (`gemini-2.5-flash` & `gemini-3.5-flash-lite`):** Calling `models/gemini-2.5-flash` returned HTTP `404` (*"no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite"*). Four consecutive calls to `gemini-3.5-flash-lite` (cold 4,174 → warm 4,178 → warm 4,178 → mutated `[ts=...]` prefix 4,191 tokens) returned Google's distinct `usageMetadata` schema (`promptTokenCount`, `candidatesTokenCount`, list-shaped `promptTokensDetails`) with **no `cachedContentTokenCount` field present**.

### B. `@earendil-works/pi-coding-agent@1.8.0` Read-Only Source Audit
Inspected unpacked npm tarball (`earendil-works-pi-coding-agent-1.8.0.tgz`) on 9 December 2026:
- `dist/core/agent-session.js`: `async setModel(model, options = {})` checks `this._modelRuntime.checkAuth(model.provider)` and emits `{ type: "model_select", model: nextModel, previousModel, source }` via `this._extensionRunner.emit(...)`.
- `dist/core/sdk.js` & `dist/core/extensions/runner.js`: `before_provider_request` runs handlers sequentially over `payload`; any non-`undefined` return replaces the outbound provider request payload (confirming that mutating bytes at the front of `payload` breaks prefix caching).
- `dist/core/agent-session.js` & `docs/compaction.md`: emits `session_compact` / `session_compact_failed` lifecycle events when history is compacted.

---

## References

- **Brier 1950:** Glenn W. Brier, *Verification of forecasts expressed in terms of probability*, Monthly Weather Review 78(1):1–3, 1950.
- **Gateway free-tier limits:** OpenRouter, *API limits* (`https://openrouter.ai/docs/api-reference/limits`). Opened 9 December 2026.
- **Jev injection report 2026:** Pulumi, *Route every Claude Code message to the right model with Jev*, Pulumi blog (cited in Week 1 brief; reports 73.5% ticket steering).
- **LiteLLM Auto Router:** LiteLLM, *Auto Router feature history* (cited in Week 1 brief; gateway-level model routing & route config).
- **Live run 2026-12-09 (OpenRouter & Gemini):** Direct API probes logged in `interim/observations/live_run_2026-12-09.json`.
- **Pi 1.8.0 source audit:** Read-only inspection of `@earendil-works/pi-coding-agent@1.8.0` (`https://github.com/earendil-works/pi`), unpacked via `npm pack` on 9 December 2026.
- **Pi extensions:** Pi, *Extension API* (`https://docs.pi.dev/latest/extensions`) — `pi.setModel`, `model_select`, and `before_provider_request`. Opened 9 December 2026.
- **Prompt caching prices A:** Anthropic, *Prompt caching* (`https://platform.claude.com/en/docs/build-with-claude/prompt-caching`), developer documentation. Opened 9 December 2026.
- **Prompt caching prices B:** OpenAI, *Prompt caching* (`https://developers.openai.com/api/docs/guides/prompt-caching.md`), API documentation. Opened 9 December 2026.
- **TwinRouterBench 2026:** *TwinRouterBench*, arXiv 2605.18859, 2026 (cited in Week 1 brief).
- **Week 1 brief:** 10 Academy, *TRP2 Week 1: The Routed Harness* and *TRP2 Week 1 Interim: A World Where Routing Fails*, December 2026.
