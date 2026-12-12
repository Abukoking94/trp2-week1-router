# Known Gaps & Limitations (`KNOWN_GAPS.md`)

> Honest disclosure of every known gap, unverified path, and shortcut in this submission. Every gap below is tied to its concrete file(s) and the exact remediation required before Copperline production rollout.

---

## 1. Evaluation & Pass-Rate Gaps

1. **Zero held-out tasks passed (`0/5` on `A`, `B`, and `Best`) due to free-tier API quotas (`HTTP 429`).**
   - **Evidence:** [`RESULTS.md`](RESULTS.md), [`runs/heldout/`](runs/heldout/). All 5 `A` runs, 5 `B` runs, and 4/5 `Best` runs terminated early with Google AI Studio's free-tier quota error (`generate_content_free_tier_requests`) after 1–27 turns—well below the 30–60 turns typical for SWE-rebench solves.
   - **Impact:** Cost per passed task is undefined (`N/A (0 passed)`), and pass-rate parity between `Best` and `A` is **not proven**.
   - **Fix:** Re-run the exact unchanged `HELDOUT.md` harness (`eval/run_heldout.sh`) using provisioned/paid RPM quotas (or add a proactive quota-aware circuit breaker that paces calls and rotates providers before hitting 429).

2. **Baseline `A` and `B` model-pinning vs. full 4-model pool extremes.**
   - **Evidence:** [`prices/prices.yaml`](prices/prices.yaml), [`eval/copperline_pi_agent.py`](eval/copperline_pi_agent.py).
   - **Gap:** `A` was pinned to our primary strong model `google/gemini-3.5-flash` (`$0.30/$2.50` ref) and `B` to `google/gemini-3.5-flash-lite` (`$0.10/$0.40` ref, 3.0× input / 6.25× output spread), whereas `prices/prices.yaml` also includes `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (`$0.60/$2.40` ref, heavy escalation/failover) and `openrouter/recursive/flint-v1.1:free` (`$0.08/$0.32` ref, sub-task/economy fallback). We did not pin `A` to `nemotron-3-ultra` across 5 tasks because OpenRouter's `:free` tier caps free accounts at 50 requests/day (already hit in `runs/heldout/Best/pyinfra-dev__pyinfra-1679_interface/`).
   - **Fix:** On a paid/provisioned tier, run `A` on the highest-cost model (`heavy`) and `B` on the lowest-cost model, or keep the primary pool strictly to the pinned pair.

3. **Free-tier `$0.00` billing vs. published reference list pricing.**
   - **Evidence:** [`prices/prices.yaml`](prices/prices.yaml) (`free_tier_mode: true`, `actual_billed_multiplier: 0.0`).
   - **Gap:** Actual cash paid was `$0.00`, so all USD switch math and savings figures rely on reference list prices (`Ref USD`) rather than an invoice.
   - **Fix:** Set `actual_billed_multiplier: 1.0` and verify list rates against live provider invoices when moving off free tiers.

---

## 2. Routing & Context-Integrity Gaps

4. **Mid-session Gemini non-thinking → thinking step-up crashes with `HTTP 400` (`thought_signature` missing).**
   - **Evidence:** [`traces/sigma67__ytmusicapi-909_interface.jsonl`](traces/sigma67__ytmusicapi-909_interface.jsonl) (Turn 7), [`FAILURES.md`](FAILURES.md) Failure 1.
   - **Gap:** When `step_up_live_signal` upgraded `google/gemini-3.5-flash-lite` (`reasoning: false`) to `google/gemini-3.5-flash` (`reasoning: true`) on a transcript containing prior `flash-lite` tool calls, Google rejected the call with `HTTP 400: Function call is missing a thought_signature`.
   - **Fix:** Update `policyEngine.ts` to forbid uncompacted same-provider non-thinking → thinking Gemini upgrades (route step-ups cross-provider to `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, pass `thinkingLevel: "off"`, or trigger `session_compact` first).

5. **Level 2 `delegate_subtask` was not autonomously invoked during the 5 held-out `Best` runs.**
   - **Evidence:** [`runs/heldout/Best/*/receipt.json`](runs/heldout/Best/) (`subtaskCalls: 0` on all 5 tasks) vs. live smoke trace [`runs/smoke/subtask_and_classifier.jsonl`](runs/smoke/subtask_and_classifier.jsonl).
   - **Gap:** Although `delegate_subtask` is registered, unit-tested, and live-verified in `runs/smoke/subtask_and_classifier.jsonl` (both economy and `payments/` floor-enforced), none of the 5 held-out agents chose to invoke the tool before hitting HTTP 429/400.
   - **Fix:** Add explicit prompt-guideline examples for delegating read/search/test-drafting sub-tasks and validate on full-length unthrottled runs.

6. **Compaction cache reset and mid-session effort changes were not triggered live during held-out runs.**
   - **Evidence:** [`plugin/test/estimator.test.ts`](plugin/test/estimator.test.ts) (verified in unit tests), [`traces/`](traces/) (`compactions: 0` across all 5 held-out runs).
   - **Gap:** Because held-out sessions stopped at ≤ 18 turns under free-tier 429 caps, Pi never hit its context-window compaction threshold in a held-out run, and `effort_breaks_cache` was not exercised independently of model switches in live held-out traces.

7. **Blocked-switch `stayVsSwitch` and numeric `breakEvenTurns` upgrades landed after the 5 held-out `Best` traces were captured.**
   - **Evidence:** [`traces/`](traces/) (recorded at commit `1f7a852`) vs. fixes in [`plugin/src/estimator.ts`](plugin/src/estimator.ts) & [`plugin/src/policyEngine.ts`](plugin/src/policyEngine.ts) (locked by [`plugin/test/estimator.test.ts`](plugin/test/estimator.test.ts) & [`plugin/test/policyAndScenarios.test.ts`](plugin/test/policyAndScenarios.test.ts)).
   - **Gap:** In the 5 committed `traces/*.jsonl` files (specifically `stay_warm_continuation_no_failure` turns), `stayVsSwitch` had been recomputed against `currentModelKey` (`stayNextCallUsd == switchNextCallUsd`), and the explicit numeric `breakEvenTurns` field was added afterward. We intentionally did **not** re-run held-out `Best` after these post-audit code refinements to avoid tuning/re-running on `HELDOUT.md`.

12. **Filename drift between frozen Wednesday `PREDICTIONS.md` and final implemented paths.**
   - **Evidence:** [`PREDICTIONS.md`](PREDICTIONS.md) (frozen `2026-12-09`) vs. [`FAILURES.md`](FAILURES.md) Artifact-Path Reconciliation table.
   - **Gap:** `PREDICTIONS.md` (which must not be edited after Wednesday 20:00 UTC) referenced the planned filename `policy_loader.ts`; in the implemented repository, that fail-closed loader is [`plugin/src/config.ts`](plugin/src/config.ts) (`loadAndValidatePolicy`). All other referenced artifacts exist at [`policy/policy.yaml`](policy/policy.yaml), [`models/models.json`](models/models.json), [`prices/prices.yaml`](prices/prices.yaml), and [`interim/observations/live_run_2026-12-09.json`](interim/observations/live_run_2026-12-09.json).

---

## 3. Engine, Estimator & Policy Gaps

8. **Engine 2 (`HostedClassifierEngine`) was not run as a separate 5-task live Harbor held-out sweep.**
   - **Evidence:** [`plugin/src/engines/classifierEngine.ts`](plugin/src/engines/classifierEngine.ts), [`runs/smoke/subtask_and_classifier.jsonl`](runs/smoke/subtask_and_classifier.jsonl) (live 715 ms verification), [`plugin/test/replayAndIntegrity.test.ts`](plugin/test/replayAndIntegrity.test.ts) (offline replay over all 53 held-out decisions).
   - **Gap:** Held-out `Best` ran the `rules` engine; `classifier` was verified via unit tests, live smoke call, and offline replay only.

9. **Pre-call token counts use a ~4 chars/token heuristic instead of per-provider tokenizers.**
   - **Evidence:** `estimateTokensFromMessages()` in [`plugin/src/signals.ts`](plugin/src/signals.ts).
   - **Gap:** Introduces small pre-call cost estimate error (`$0.00025–$0.00032` mean abs error on stable runs; larger on failed/errored turns where provider billed `$0`).

10. **Google Gemini implicit caching is non-deterministic, not 100% warm below TTL.**
    - **Evidence:** [`runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl`](runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl) (Turns 1–4 and 6 reported `cacheRead: 0` on repeated 3k–17k prefixes while Turn 5 reported `cacheRead: 12,727`).
    - **Gap:** `CacheTracker.isWarm()` assumes binary warmth (`elapsed < ttl_min` and `prefix >= min_cache_tokens`) rather than discounting expected cache hits with a per-model empirical hit-rate moving average.

11. **Policy `target_p50_latency_ms` is an observability target, and 503 failover lacks automatic failback.**
    - **Evidence:** [`policy/policy.yaml`](policy/policy.yaml), [`runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl`](runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl).
    - **Gap:** `target_p50_latency_ms: 4000` is measured and reported in end-of-task receipts (`Best` held-out p50 = `708 ms`), not enforced as a live rerouting trigger. Additionally, after Turn 7's Gemini HTTP 503 failed over to `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (`$0.60/1M` ref), the session stayed on the pricier model for all 58 remaining turns because no automatic failback-when-cold rule exists yet.
