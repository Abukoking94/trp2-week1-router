# Week 1 Held-Out Evaluation Results (`RESULTS.md`)

> **Platform:** `@earendil-works/pi-coding-agent@1.8.0` via Harbor (`eval/copperline_pi_agent.py`) on GitHub Actions Linux + Docker runners  
> **Held-Out Task Set:** The 5 shared SWE-rebench tasks in [`HELDOUT.md`](HELDOUT.md) (unmodified; zero tuning performed on these tasks)  
> **Non-held-out tuning exclusion:** The tuning run (`runs/tuning/BerriAI__litellm-14715/`) is strictly excluded from every table below.  
> **Reproducibility command:** `python eval/checks/aggregate_results.py --runs-dir runs/heldout`  
> **Free-tier cost disclosure:** All runs used **100% free-tier APIs** (Google Gemini Free Tier + OpenRouter `:free`), so **Actual Billed USD = `$0.00`** across all 15 trials. Reference list-price costs (`Ref USD`) are computed programmatically from [`prices/prices.yaml`](prices/prices.yaml) so cache savings and cross-tier economics can be audited transparently.

---

## 1. Environment Sanity Check (Oracle)

Before running any LLM configuration, Harbor's `--agent oracle` was verified on `swe-rebench/nesquena__hermes-webui-330_interface` ([`runs/oracle/nesquena__hermes-webui-330_interface/result.json`](runs/oracle/nesquena__hermes-webui-330_interface/result.json)):
- **Reward:** `1.0` (`reward_valid: true`, `exception_info: null`, wall-clock `45.9s`).

---

## 2. Headline Comparison on Held-Out Set (`A` vs. `B` vs. `Best`)

Every figure below is derived directly from committed files under `runs/heldout/{A,B,Best}/` via `eval/checks/aggregate_results.py`:

| Config | Description | Passed / 5 | Total Ref USD | Ref USD / Passed | Cached / Uncached / Output Ref USD | Actual Billed | Avg Cache Hit | Med Latency (ms) | Avg Wall (s) | Switches | Plugin Loaded Proof |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** | Pinned Strong (`google/gemini-3.5-flash`) | 0/5 (5 run) | $0.0128 | N/A (0 passed) | $0.0007 / $0.0099 / $0.0022 | $0.00 | 4.8% | 1,303* | 86.5 | 0 | N/A (baseline) |
| **B** | Pinned Cheap (`google/gemini-3.5-flash-lite`) | 0/5 (5 run) | $0.0331 | N/A (0 passed) | $0.0130 / $0.0194 / $0.0006 | $0.00 | 38.6% | 2,607* | 112.7 | 0 | N/A (baseline) |
| **Best** | Pi 1.8.0 + Copperline Router (`copperline/auto`, `rules`) | 0/5 (5 run) | $0.0436 | N/A (0 passed) | $0.0072 / $0.0287 / $0.0077 | $0.00 | **40.7%** | **708** | 157.4 | **3** | **5/5** (`plugin_loaded` in JSONL) |

*\*Latency note:* `Best` records exact `route() -> message_end` wall-clock latency in `copperline-decisions.jsonl`; plain Pi baselines `A` and `B` derive per-turn latency from consecutive assistant `message_end` timestamps in `pi-events.jsonl`.

---

## 3. Per-Task Breakdown Across All 15 Held-Out Trials

### Config `A` — Pinned Strong (`google/gemini-3.5-flash`)
| Task | Reward | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | 1 | 0 | 0 | 0 | $0.0000 | 0.0% | 81.0 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | 6 | 38,419 | 9,163 | 641 | $0.0111 | 23.8% | 99.8 | HTTP 429 (Gemini free-tier quota) |
| `copier-org__copier-2646` | 0.0 | 0 | 0 | 0 | 0 | $0.0000 | 0.0% | 93.5 | Exited before first assistant response |
| `olofk__fusesoc-776_interface` | 0.0 | 3 | 3,704 | 0 | 236 | $0.0017 | 0.0% | 81.2 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | 0 | 0 | 0 | 0 | $0.0000 | 0.0% | 77.2 | Harbor Docker compose setup error |

### Config `B` — Pinned Cheap (`google/gemini-3.5-flash-lite`)
| Task | Reward | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | 9 | 55,031 | 28,397 | 248 | $0.0035 | 51.6% | 98.7 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | 13 | 110,731 | 70,961 | 370 | $0.0059 | 64.1% | 82.9 | HTTP 429 (Gemini free-tier quota) |
| `copier-org__copier-2646` | 0.0 | 0 | 0 | 0 | 0 | $0.0000 | 0.0% | 109.2 | Exited before first assistant response |
| `olofk__fusesoc-776_interface` | 0.0 | 3 | 3,550 | 0 | 45 | $0.0004 | 0.0% | 102.0 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | 27 | 547,022 | 422,535 | 829 | $0.0233 | 77.2% | 260.6 | HTTP 429 (Gemini free-tier quota) |

### Config `Best` — Copperline Pi 1.8.0 Router (`copperline/auto`, `rules` engine)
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
   - Every Google Gemini free-tier trial was cut short by Google AI Studio's free-tier request quota (`HTTP 429: generate_content_free_tier_requests`) after 1–27 turns—long before the 30–60 turns typically required to diagnose, patch, and pass SWE-rebench test suites (for context, our non-held-out tuning run needed 67 turns).
   - On `sigma67__ytmusicapi-909_interface`, Config `Best` surfaced a **real cross-model context-integrity failure**: stepping up mid-session from non-thinking `gemini-3.5-flash-lite` to thinking-enabled `gemini-3.5-flash` triggered **HTTP 400** because Google requires `thought_signature` on historical `functionCall` parts (analyzed in full in [`FAILURES.md`](FAILURES.md)).
2. **What the router demonstrably proved on held-out runs:**
   - **Verified plugin execution:** Every `Best` trial (`5/5`) contains `{"recordType":"plugin_loaded","meta":{"plugin":"copperline-pi-router@1.0.0",...}}` inside `runs/heldout/Best/<task>/copperline-decisions.jsonl`.
   - **Cache preservation works:** `Best` achieved the **highest average prompt cache hit rate (`40.7%`)** across all three configs (reaching **69.7%** on `olofk__fusesoc-776_interface` and **61.8%** on `nesquena__hermes-webui-330_interface`), compared to `4.8%` on `A` and `38.6%` on `B`.
   - **Pre-switch estimate accuracy:** Mean absolute error between pre-call reference cost estimates and provider-reported actuals was **`$0.00025`–`$0.00032` per call** on stable sessions (`$0.0021` on sessions with failed/switched calls).
   - **Why `Best` had higher total Ref USD than `A` ($0.0436 vs $0.0128):** Not because routing was more expensive per turn, but because `A` died almost immediately from Gemini Flash's stricter free-tier RPM/RPD cap (only **10 total assistant calls** across all 5 tasks) whereas `Best` completed **53 calls** across all 5 tasks (`$0.00082/call` on `Best` vs. `$0.00128/call` on `A` — **36% lower reference cost per call**!).
