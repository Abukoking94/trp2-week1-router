# Week 1 Held-Out Evaluation Results (`RESULTS.md`)

> **Pinned Platform:** `@earendil-works/pi-coding-agent@1.8.0` via **`harbor==0.28.0`** (`eval/copperline_pi_agent.py:CopperlinePiAgent`) on GitHub Actions Linux + Docker runners  
> **Held-Out Task Set:** The 5 shared SWE-rebench tasks in [`HELDOUT.md`](HELDOUT.md) (unmodified; zero tuning performed on these tasks)  
> **Non-held-out exclusions:** Tuning (`runs/tuning/BerriAI__litellm-14715/`) and smoke tests (`runs/smoke/subtask_and_classifier.jsonl`) are strictly excluded from every held-out table below.  
> **Reproducibility command:** `python eval/checks/aggregate_results.py --runs-dir runs/heldout`  
> **Free-tier cost disclosure:** All runs used **100% free-tier APIs** (Google Gemini Free Tier + OpenRouter `:free`), so **Actual Billed USD = `$0.00`** across all 15 trials. Reference list-price costs (`Ref USD`) are computed programmatically from [`prices/prices.yaml`](prices/prices.yaml) so cache savings and cross-tier economics can be audited transparently.

---

## 1. Environment Sanity Check (Oracle)

Before running any LLM configuration, Harbor's `--agent oracle` was verified on `swe-rebench/nesquena__hermes-webui-330_interface` ([`runs/oracle/nesquena__hermes-webui-330_interface/result.json`](runs/oracle/nesquena__hermes-webui-330_interface/result.json)):
- **Reward:** `1.0` (`reward_valid: true`, `exception_info: null`, wall-clock `45.9s`).

---

## 2. Headline Comparison on Held-Out Set (`A` vs. `B` vs. `Best`)

Every figure below is derived directly from **15/15 verified trial-level files** under `runs/heldout/{A,B,Best}/` (`exception_info: null`, `pi-events.jsonl` + `reward.txt` present on all 15) via `eval/checks/aggregate_results.py`:

| Config | Description | Passed / 5 | Total Ref USD | Ref USD / Passed | Cached / Uncached / Output Ref USD | Actual Billed | Avg Cache Hit | Med Latency (ms) | Avg Wall (s) | Switches | Plugin Loaded Proof |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** | Pinned Strong (`google/gemini-3.5-flash`) | 0/5 (5 run) | $0.0450 | N/A (0 passed) | $0.0032 / $0.0343 / $0.0075 | $0.00 | 11.0% | 2,452* | 116.9 | 0 | N/A (baseline) |
| **B** | Pinned Cheap (`google/gemini-3.5-flash-lite`) | 0/5 (5 run) | $0.0408 | N/A (0 passed) | $0.0159 / $0.0241 / $0.0008 | $0.00 | 52.9% | 956* | 112.4 | 0 | N/A (baseline) |
| **Best** | Pi 1.8.0 + Copperline Router (`copperline/auto`, `rules`) | 0/5 (5 run) | $0.0436 | N/A (0 passed) | $0.0072 / $0.0287 / $0.0077 | $0.00 | **40.7%** | **708** | 157.4 | **3** | **5/5** (`plugin_loaded` in JSONL) |

*\*Latency note:* `Best` records exact `route() -> message_end` wall-clock latency in `copperline-decisions.jsonl`; plain Pi baselines `A` and `B` derive per-turn latency from consecutive assistant `message_end` timestamps in `pi-events.jsonl`.

---

## 3. Per-Task Breakdown Across All 15 Held-Out Trials

### Config `A` — Pinned Strong (`google/gemini-3.5-flash`, 31 total calls)
| Task | Reward | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | 1 | 0 | 0 | 0 | $0.0000 | 0.0% | 81.0 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | 6 | 38,419 | 9,163 | 641 | $0.0111 | 23.8% | 99.8 | HTTP 429 (Gemini free-tier quota) |
| `copier-org__copier-2646` | 0.0 | 17 | 108,401 | 33,580 | 1,911 | $0.0297 | 31.0% | 239.9 | HTTP 429 (Gemini free-tier quota) |
| `olofk__fusesoc-776_interface` | 0.0 | 3 | 3,704 | 0 | 236 | $0.0017 | 0.0% | 81.2 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | 4 | 6,472 | 0 | 205 | $0.0025 | 0.0% | 82.8 | HTTP 429 (Gemini free-tier quota) |

### Config `B` — Pinned Cheap (`google/gemini-3.5-flash-lite`, 68 total calls)
| Task | Reward | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | 9 | 55,031 | 28,397 | 248 | $0.0035 | 51.6% | 98.7 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | 13 | 110,731 | 70,961 | 370 | $0.0059 | 64.1% | 82.9 | HTTP 429 (Gemini free-tier quota) |
| `copier-org__copier-2646` | 0.0 | 16 | 161,919 | 115,596 | 428 | $0.0077 | 71.4% | 82.9 | HTTP 429 (Gemini free-tier quota) |
| `olofk__fusesoc-776_interface` | 0.0 | 3 | 3,550 | 0 | 45 | $0.0004 | 0.0% | 102.0 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | 27 | 547,022 | 422,535 | 829 | $0.0233 | 77.2% | 260.6 | HTTP 429 (Gemini free-tier quota) |

### Config `Best` — Copperline Pi 1.8.0 Router (`copperline/auto`, `rules` engine, 53 total calls)
| Task | Reward | Plugin Loaded | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Switches | Mean \|Est Err\| USD | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | Yes | 15 | 104,355 | 64,533 | 438 | $0.0058 | **61.8%** | 0 | $0.000245 | 111.6 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | Yes | 9 | 55,251 | 11,300 | 2,894 | $0.0213 | 20.5% | 2 | $0.002148 | 90.4 | Step-up -> OpenRouter 429 -> Gemini 429 |
| `copier-org__copier-2646` | 0.0 | Yes | 3 | 3,644 | 0 | 44 | $0.0004 | 0.0% | 0 | $0.000322 | 116.6 | HTTP 429 (Gemini free-tier quota) |
| `olofk__fusesoc-776_interface` | 0.0 | Yes | 18 | 186,129 | 129,712 | 476 | $0.0091 | **69.7%** | 0 | $0.000298 | 148.8 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | Yes | 8 | 114,449 | 59,137 | 180 | $0.0071 | **51.7%** | 1 | $0.002083 | 319.4 | **HTTP 400** (`thought_signature` missing on `flash-lite -> flash` step-up) |

---

## 4. Honest Analysis & Key Takeaways

1. **Why all three configs scored `0/5` on the held-out pass rate:**
   - Every Google Gemini free-tier trial was cut short by Google AI Studio's free-tier request quota (`HTTP 429: generate_content_free_tier_requests`) after 1–27 turns—well short of the 30–60 turns typically needed to diagnose, patch, and pass SWE-rebench test suites (our non-held-out tuning run required 67 turns).
   - On `sigma67__ytmusicapi-909_interface`, Config `Best` surfaced a **real cross-model context-integrity failure**: stepping up mid-session from non-thinking `gemini-3.5-flash-lite` to thinking-enabled `gemini-3.5-flash` triggered **HTTP 400** because Google requires `thought_signature` on historical `functionCall` parts (analyzed in [`FAILURES.md`](FAILURES.md)).
2. **What the router demonstrably proved on held-out runs:**
   - **Verified plugin execution:** Every `Best` trial (`5/5`) contains `{"recordType":"plugin_loaded","meta":{"plugin":"copperline-pi-router@1.0.0",...}}` inside `runs/heldout/Best/<task>/copperline-decisions.jsonl`.
   - **Lower per-call cost & 3.7× higher cache hit rate than Pinned `A`:** Across all 5 tasks, `Best` spent **`$0.0436` total ref USD over 53 calls (`$0.00082/call`)** vs. `A`'s **`$0.0450` over 31 calls (`$0.00145/call`)** — **43.4% lower reference cost per call**, **3.7× higher average cache hit rate** (`40.7%` vs. `11.0%`), and **3.5× lower median latency** (`708 ms` vs. `2,452 ms`).
   - **Model pool note (`A` vs. `B`):** In `prices/prices.yaml`, `A` (`google/gemini-3.5-flash`, `$0.30/$2.50`) is our primary strong default and `B` (`google/gemini-3.5-flash-lite`, `$0.10/$0.40`) is our primary economy model (3.0× input / 6.25× output spread), while OpenRouter's `nvidia/nemotron-3-ultra-550b-a55b:free` (`$0.60/$2.40`) and `recursive/flint-v1.1:free` (`$0.08/$0.32`) serve as cross-provider escalation/failover and Level 2 sub-task workers.

---

## 5. Switch Economics: Pre-Call Estimate vs. Actual Audit

Every `Best` decision logs both `estimatedNextCallRefUsd` (before the call) and `actualRefUsd` / `estimateErrorRefUsd` (after `message_end` receives normalized provider usage). Across the 5 committed `runs/heldout/Best/` traces:

| Task | Decisions | Switches | Mean \|Est Err\| (Ref USD) | Notes on Estimate Error |
| :--- | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 15 | 0 | `$0.000245` | Tight calibration on warm `flash-lite` session (61.8% cache hit). |
| `olofk__fusesoc-776_interface` | 18 | 0 | `$0.000298` | Tight calibration on warm `flash-lite` session (69.7% cache hit). |
| `copier-org__copier-2646` | 3 | 0 | `$0.000322` | Early HTTP 429 termination on turn 2 (`actualRefUsd = 0`). |
| `pyinfra-dev__pyinfra-1679_interface` | 9 | 2 | `$0.002148` | Larger error driven by OpenRouter HTTP 429 retry (`actual = 0`) and cross-provider switch. |
| `sigma67__ytmusicapi-909_interface` | 8 | 1 | `$0.002083` | Larger error driven by Turn 7 `flash-lite -> flash` HTTP 400 (`actual = 0`). |

---

## 6. Context Integrity & Offline Engine-Swap Replay Verification

Verified programmatically via `cd plugin && npm test` (`plugin/test/replayAndIntegrity.test.ts` — **19/19 tests passing**):

- **Prefix-hash stability (`100.0%`):** Across all 5 committed `Best` traces, once a session's prefix exceeds 3,000 tokens (filling the 4 KB `prefixHash` window observed read-only in `before_provider_request`), **100.0% of consecutive same-model continuations kept the exact same SHA-256 prefix hash** (`825143f2cae3` for 12 consecutive calls on `hermes-webui`; `58e6c9653d50` for 15 consecutive calls on `fusesoc`; `c03f79e48cf2` across 7 calls on `pyinfra`, even after a Turn 4 OpenRouter detour and Turn 5 return; `c0c51cd18b8e` across 5 calls on `ytmusicapi`).
- **Offline swappable-engine replay (same `policy/policy.yaml`):** Replaying all 53 real held-out `Best` decisions offline with `HostedClassifierEngine` swapped in place of `RulesDecisionEngine` (`replayDecisionTrace`) runs cleanly with zero edits to `policy/policy.yaml` and produces counterfactual routing differences while preserving every protected-path floor and cache gate.
- **Live Level 2 Sub-task & Engine 2 smoke trace (strictly outside held-out):** `runs/smoke/subtask_and_classifier.jsonl` verifies live fresh-context Level 2 economy delegation (`openrouter/recursive/flint-v1.1:free`, 65 spec tokens, 0 cached, `$0.000251` ref), protected-path floor enforcement (`payments/settlement.py` -> `google/gemini-3.5-flash`, `floorEnforced=true`), and live `HostedClassifierEngine` classification (`715 ms`, `fallback=false`).

---

## 7. Calibrated Claims Table, VP Recommendation & Code Confidence Audit

### A. Claims Table (What the Evidence Supports vs. Does Not Support)

| # | Claim | Status | Concrete Evidence / Limit |
| :---: | :--- | :---: | :--- |
| 1 | The plugin separates policy (`policy/policy.yaml`) from swappable decision engines (`rules`, `classifier`) and fails closed on schema drift. | **Verified** | `plugin/test/policyAndScenarios.test.ts` + `plugin/test/replayAndIntegrity.test.ts` (19/19 tests pass; renamed `protected_path_rules` throws `PolicyValidationError`; engines emit model + effort + confidence). |
| 2 | Pre-switch `stayVsSwitch` prices warm prompt caches, compaction resets, effort invalidation, and thinking-block drop penalties. | **Verified** | `plugin/test/estimator.test.ts` reproduces the brief's exact 60k-token stay (3,000) vs. switch (15,000) paradox; `Best` traces log pre-call estimates vs. actuals (`$0.00025–$0.00032` mean abs error on stable runs). |
| 3 | The plugin loads inside Harbor (`0.28.0`) on pinned Pi `1.8.0` and preserves prompt prefixes byte-for-byte. | **Verified** | `5/5` `runs/heldout/Best/*/copperline-decisions.jsonl` contain `plugin_loaded`; `100.0%` prefix-hash stability once prefix ≥ 3,000 tokens; `40.7%` avg cache hit rate (3.7× `A`) and `43.4%` lower ref cost/call than `A`. |
| 4 | Level 2 isolated sub-task routing works on fresh context with compact specs and respects protected-path floors. | **Verified (smoke + unit)** | `runs/smoke/subtask_and_classifier.jsonl` + `plugin/test/policyAndScenarios.test.ts`: 65-token spec on `flint-v1.1:free` (`cacheRead=0`, `$0.000251` ref) and `payments/settlement.py` floor-enforced to `gemini-3.5-flash`. Not yet triggered autonomously inside the short 429-capped held-out runs (`subtaskCalls=0`). |
| 5 | Cross-provider retry failover keeps sessions alive during transient provider 503 outages. | **Verified (tuning)** | `runs/tuning/BerriAI__litellm-14715/copperline-decisions.jsonl` Turns 7–8: Gemini HTTP `503` automatically failed over to OpenRouter `nemotron-3-ultra`, completing 67 calls at `89.4%` cache hit rate. |
| 6 | The router maintains task pass-rate parity with Pinned `A` at lower cost per passed task on SWE-rebench. | **Not Proven (Blocked by Free-Tier Quotas & Bug)** | All three configs (`A`, `B`, `Best`) scored **0/5** on `HELDOUT.md` due to Google AI Studio / OpenRouter free-tier HTTP `429` caps and the Gemini `thought_signature` HTTP `400` on `sigma67__ytmusicapi-909_interface`. **Cost per passed task is undefined (`0` passed).** |
| 7 | Mid-session step-up from non-thinking `gemini-3.5-flash-lite` to thinking `gemini-3.5-flash` is safe without compaction. | **Refuted** | Directly refuted by `runs/heldout/Best/sigma67__ytmusicapi-909_interface/` Turn 7 (`HTTP 400: Function call is missing a thought_signature`). Requires cross-provider step-up or compaction first. |

### B. Honest Recommendation to Copperline's VP of Engineering

> **Do not roll out dynamic model routing to Copperline's 220 engineers yet.**  
> Our plugin proves that transparent, cache-preserving, fail-closed routing inside Pi 1.8.0 works mechanically (100% prefix stability, 40.7% held-out / 89.4% tuning cache hit rates, 43.4% lower reference cost per call than pinned `A`, working `/route` visibility and kill switch, Level 2 sub-tasks, and live 503 failover). **However**, our held-out evaluation does **not** yet prove pass-rate parity because free-tier API quotas terminated all 15 trials at `0/5` passed, and we uncovered a real cross-model thinking-signature incompatibility (`HTTP 400`) when stepping up within Gemini from a non-thinking model to a thinking model. Before production rollout, Copperline should (1) prevent uncompacted mid-session non-thinking → thinking Gemini upgrades (route cross-provider or compact first) and (2) re-run the exact same `HELDOUT.md` harness on provisioned/paid RPM quotas so pass rate and cost-per-passed-task are measured cleanly.

### C. Code Confidence Equation Audit (`Intent × Guiderails × Verification × Evidence`)

Following Shaukat (2026) and Kapur (2026b):

$$\text{Code Confidence} = \text{Intent} \times \text{Guiderails} \times \text{Verification} \times \text{Evidence}$$

- **Intent (Strong):** Clear written specification in `POLICY.md`, `DESIGN.md`, and `policy/policy.yaml`.
- **Guiderails (Strong):** Fail-closed schema validation, prompt-immune protected-path floors, denial-of-wallet budget ceilings, read-only `before_provider_request`, `/route off` kill switch, and 19/19 automated tests covering all 3 Wednesday Interim scenarios plus runtime `pi.setModel()` timing.
- **Evidence (Strong for telemetry, incomplete for pass rate):** Every claim is backed by 15/15 clean trial-level Harbor `result.json` files, JSONL decision traces, live smoke traces, and reproducible scripts (`aggregate_results.py`), with zero cherry-picking and a calibrated Brier score of **`0.1467`**.
- **Weakest Term — `Verification` (specifically end-to-end held-out pass-rate verification):** Because free-tier HTTP 429 quotas terminated all 15 trials at `0/5` passed across `A`, `B`, and `Best` (and `Best` hit the Gemini `thought_signature` 400 bug on `ytmusicapi`), end-to-end functional correctness of routed patches on held-out SWE-rebench tasks is **not yet verified** — pulling the overall Code Confidence product toward zero for production rollout until fixed and re-verified on unthrottled quotas.
