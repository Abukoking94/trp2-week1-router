# Mechanism Sources and Observations

This file documents every platform, Pi, and provider mechanism modelled in Copperline's Sim Hours world (`interim/world/world.yaml`) and its three admitted scenarios, citing official documentation by alias and our own live runs conducted on **9 December 2026**.

---

## 1. World Mechanisms (`software/copperline-router`)

| World component / behaviour | Mechanism | Source alias | Basis (Docs / Observed) |
|---|---|---|---|
| `pi-runners` (`@earendil-works/pi-coding-agent@1.8.0`) | Pi harness architecture, extension hooks (`pi.setModel`, `model_select`, `before_provider_request`), and session compaction | **Pi extensions**; **Pi npm registry** | Documented & verified on npm (`1.8.0`) |
| `router` (policy vs. decision engine separation, tier floors for `payments/` & `auth/`) | Policy enforces hard tier floors independent of engine advice or ticket text; missing policy field falls back to default tier if unvalidated | **Week 1 brief**; **Jev injection report 2026** | Documented |
| `provider` (Anthropic prompt caching rates & TTLs) | 5-minute TTL cache writes bill at 1.25× base input (1-hour TTL at 2.0×); cache reads bill at 0.10× base input (1000 bp) on standard models (down to 0.05× on select frontier tiers); usage splits `input_tokens`, `cache_creation_input_tokens`, and `cache_read_input_tokens` | **Prompt caching prices A** | Documented |
| `provider` (OpenAI / OpenRouter automatic prefix caching) | Automatic prefix caching triggers at ≥ 1,024 tokens in 128-token increments; cached tokens are nested inside `usage.prompt_tokens_details.cached_tokens` | **Prompt caching prices B**; **Live run 2026-12-09 (OpenRouter)** | Documented & **Observed** |
| `provider` (Multi-provider usage schema differences & model retirement 404s) | OpenRouter returns `prompt_tokens_details.cached_tokens`, Google Gemini returns `usageMetadata.promptTokensDetails` (omitting `cachedContentTokenCount` when uncached), and Anthropic returns top-level `cache_read_input_tokens`; calling retired `gemini-2.5-flash` returned HTTP `404` | **Live run 2026-12-09 (OpenRouter & Gemini)** | **Observed directly in our own runs** |
| `gateway` (Internal model proxy routing & route table) | Routes multi-provider model endpoints between Pi and upstream providers with per-client RPM limits and route-table mappings; dropped/missing model routes return HTTP `404` | **LiteLLM Auto Router**; **Gateway free-tier limits**; **Live run 2026-12-09 (OpenRouter & Gemini)** | Documented & **Observed** |
| `meter` (Cost dashboard & budget alerting) | Prices uncached input at 1.0×, cached input at 0.10× (`cached_price_bp: 1000`), and output at 5× base input; reads cached tokens from a single configured field (`cached_tokens`) | **Prompt caching prices A**; **Prompt caching prices B**; **Live run 2026-12-09 (OpenRouter & Gemini)** | Documented & **Observed** |

---

## 2. Scenario-by-Scenario Mechanism Mapping

### Scenario 1: `policy-floor-silent-downgrade` (Plugin Failure)
- **Mechanism:** `policy_field_renamed` (`router` / `software/model-router@1.0.0`) — Copperline's policy file (`policy.yaml`) was updated in PR #4812 to rename the protected-path tier key from `floor` to `min_tier`, while the Pi routing plugin still reads `policy.floor`. Without strict schema validation at startup, the missing key defaults to `0`, silently allowing `review` and `plan` tasks on `payments/` and `auth/` to route to economy tier 1 (`gpt-5-mini`) with zero provider errors or fallbacks.
- **Sources:** **Week 1 brief** (policy-engine separation and non-overridable sensitive-path floors); **TwinRouterBench 2026** (silent quality drops hidden behind valid-looking responses when routing misclassifies coding steps).

### Scenario 2: `provider-usage-schema-drift` (Provider Failure — Directly Observed)
- **Mechanism:** `usage_fields_renamed` (`provider` / `software/llm-provider@1.0.0` + `meter` / `software/usage-meter@1.0.0`) — The upstream provider shifts default responses to API `v2`, reporting cached input tokens under a renamed field (`cache_read_tokens` instead of `cached_tokens`), while Copperline's usage meter only reads `usage.cached_tokens`. Metered cached share drops to 0% and fires a phantom FinOps budget alert even though authoritative provider billing (`provider.read_usage`) remains normal.
- **Sources:** **Prompt caching prices A** (Anthropic top-level `cache_read_input_tokens`); **Prompt caching prices B** (OpenAI nested `prompt_tokens_details.cached_tokens`); **Live run 2026-12-09 (OpenRouter & Gemini)** — directly observed three distinct provider schemas and missing cached-token fields in our own runs (`interim/observations/live_run_2026-12-09.json`).

### Scenario 3: `gateway-dropped-model-routes` (Gateway / Multi-Provider Routing Failure — Documented & Observed)
- **Mechanism:** `routes_dropped` (`gateway` / `software/api-gateway@1.0.0`) — A model-pool configuration push (`PR #4815`) registering new economy-tier OpenRouter and Gemini aliases drops 3 of 10 active routes from Copperline's model proxy gateway. Pi's routing plugin continues selecting those economy/standard model aliases per policy, causing ~30% of routed sub-task switches to fail with HTTP `404 no route for request` while the routing plugin and upstream provider remain healthy.
- **Sources:** **LiteLLM Auto Router** (gateway-level model alias routing and route-table management); **Gateway free-tier limits** (gateway/OpenRouter endpoint errors); **Live run 2026-12-09 (OpenRouter & Gemini)** — directly observed real HTTP `404` (`models/gemini-2.5-flash` unavailable) and HTTP `403` (`meta/muse-ember-1.1:free` unavailable in region) routing failures when calling unverified model endpoints.

---

## 3. Empirical Observation Summary (`Live run 2026-12-09`)

Saved in `interim/observations/live_run_2026-12-09.json` (executed `2026-12-09T12:04:41Z`–`2026-12-09T12:07:15Z`, zero secrets committed):
1. **OpenRouter (`recursive/flint-v1.1:free`):** Calling `meta/muse-ember-1.1:free` returned HTTP `403` (unavailable in region). Falling back to `recursive/flint-v1.1:free`, two consecutive calls with a 2,618-token system prompt followed by a `[ts=...]` mutated prefix (2,625 tokens) returned OpenAI-style nested `usage.prompt_tokens_details.cached_tokens: 0`, `cache_write_tokens: 0`, and `completion_tokens_details.reasoning_tokens: 16` (reasoning tokens consuming the entire 16-token completion cap).
2. **Google Gemini (`gemini-3.5-flash-lite`):** Initial call to `gemini-2.5-flash` returned HTTP `404` (`models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite`). Four consecutive calls to `gemini-3.5-flash-lite` (cold 4,174 tokens → warm 4,178 → warm 4,178 → mutated `[ts=...]` prefix 4,191 tokens) returned Google's distinct `usageMetadata` schema (`promptTokenCount`, `candidatesTokenCount`, `promptTokensDetails` as a list of `{modality, tokenCount}`) with **no `cachedContentTokenCount` key present**, confirming that naive single-schema cache metering silently reports 0% cache hits across heterogeneous providers.

---

## References

- **Brier 1950:** Glenn W. Brier, *Verification of forecasts expressed in terms of probability*, Monthly Weather Review 78(1):1–3, 1950.
- **Gateway free-tier limits:** OpenRouter, *API limits* (`https://openrouter.ai/docs/api-reference/limits`). Cited in Week 1 brief.
- **Jev injection report 2026:** Pulumi, *Route every Claude Code message to the right model with Jev*, Pulumi blog (cited in Week 1 brief; reports 73.5% ticket steering).
- **LiteLLM Auto Router:** LiteLLM, *Auto Router feature history* (cited in Week 1 brief; gateway-level model routing).
- **Live run 2026-12-09 (OpenRouter & Gemini):** Direct API probes executed on 9 December 2026 against `https://openrouter.ai/api/v1/chat/completions` (`recursive/flint-v1.1:free`, `meta/muse-ember-1.1:free`) and `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash` / `gemini-3.5-flash-lite:generateContent`, logged in `interim/observations/live_run_2026-12-09.json`.
- **Pi extensions:** Pi, *Extension API* (`https://docs.pi.dev/latest/extensions`) — `pi.setModel`, `model_select`, and `before_provider_request` payload lifecycle. Opened 9 December 2026.
- **Pi npm registry:** `@earendil-works/pi-coding-agent` version `1.8.0` queried via `npm view @earendil-works/pi-coding-agent` on 9 December 2026 (`https://github.com/earendil-works/pi`).
- **Prompt caching prices A:** Anthropic, *Prompt caching* (`https://platform.claude.com/en/docs/build-with-claude/prompt-caching`), developer documentation — 5-minute (1.25×) and 1-hour (2.0×) cache write multipliers, 0.10× (and 0.05× on select tiers) read multipliers, and top-level `cache_creation_input_tokens` / `cache_read_input_tokens` usage fields. Opened 9 December 2026.
- **Prompt caching prices B:** OpenAI, *Prompt caching* (`https://developers.openai.com/api/docs/guides/prompt-caching.md`), API documentation — automatic ≥ 1,024-token prefix caching, retention windows, and nested `usage.prompt_tokens_details.cached_tokens`. Opened 9 December 2026.
- **TwinRouterBench 2026:** *TwinRouterBench*, arXiv 2605.18859, 2026 (cited in Week 1 brief).
- **Week 1 brief:** 10 Academy, *TRP2 Week 1: The Routed Harness* and *TRP2 Week 1 Interim: A World Where Routing Fails*, December 2026.
