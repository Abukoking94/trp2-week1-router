# Week 1 Held-Out Evaluation Results (`RESULTS.md`)

> **Pinned Platform:** `@earendil-works/pi-coding-agent@1.8.0` via **`harbor==0.28.0`** (`eval/copperline_pi_agent.py:CopperlinePiAgent`)  
> **Scope:** Reports **ONLY** the 5 shared SWE-rebench tasks listed unchanged in [`HELDOUT.md`](HELDOUT.md). Tuning and smoke runs are strictly excluded.  
> **Reproducibility command:** `python eval/checks/aggregate_results.py --runs-dir runs/heldout`  
> **Free-tier cost disclosure:** All 15 trials ran on 100% free-tier APIs (Google Gemini Free Tier + OpenRouter `:free`), so **Actual Billed USD = `$0.00`**. Reference list-price costs (`Ref USD`) are computed programmatically from [`prices/prices.yaml`](prices/prices.yaml) against provider-reported token counts in `runs/heldout/` and `traces/`.

---

## 1. Headline Comparison (`A`, `B`, and `Best` on All 5 Held-Out IDs)

| Config | Description | Passed / 5 | Total Ref USD | Ref USD / Passed | Cached / Uncached / Output Ref USD | Actual Billed | Avg Cache Hit | Med Latency (ms) | Avg Wall (s) | Switches | Plugin Loaded Proof |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** | Pinned Strong (`google/gemini-3.5-flash`) | 0/5 (5 run) | $0.0450 | N/A (0 passed) | $0.0032 / $0.0343 / $0.0075 | $0.00 | 11.0% | 2,452* | 116.9 | 0 | N/A (baseline) |
| **B** | Pinned Cheap (`google/gemini-3.5-flash-lite`) | 0/5 (5 run) | $0.0408 | N/A (0 passed) | $0.0159 / $0.0241 / $0.0008 | $0.00 | 52.9% | 956* | 112.4 | 0 | N/A (baseline) |
| **Best** | Pi 1.8.0 + Copperline Router (`copperline/auto`, `rules`) | 0/5 (5 run) | $0.0436 | N/A (0 passed) | $0.0072 / $0.0287 / $0.0077 | $0.00 | 40.7% | 708 | 157.4 | 3 | 5/5 (`plugin_loaded` in `runs/heldout/Best/`) |

*\*Latency note:* `Best` records exact `route() -> message_end` wall-clock latency in `traces/*.jsonl`; plain Pi baselines `A` and `B` derive per-turn latency from consecutive assistant `message_end` timestamps in `runs/heldout/{A,B}/*/pi-events.jsonl`.

---

## 2. Per-Task Breakdown Across All 5 Held-Out IDs (15/15 Verified Trial Files)

### Config `A` — Pinned Strong (`google/gemini-3.5-flash`, 31 total calls)
| Held-Out Task ID | Reward | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | 1 | 0 | 0 | 0 | $0.0000 | 0.0% | 81.0 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | 6 | 38,419 | 9,163 | 641 | $0.0111 | 23.8% | 99.8 | HTTP 429 (Gemini free-tier quota) |
| `copier-org__copier-2646` | 0.0 | 17 | 108,401 | 33,580 | 1,911 | $0.0297 | 31.0% | 239.9 | HTTP 429 (Gemini free-tier quota) |
| `olofk__fusesoc-776_interface` | 0.0 | 3 | 3,704 | 0 | 236 | $0.0017 | 0.0% | 81.2 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | 4 | 6,472 | 0 | 205 | $0.0025 | 0.0% | 82.8 | HTTP 429 (Gemini free-tier quota) |

### Config `B` — Pinned Cheap (`google/gemini-3.5-flash-lite`, 68 total calls)
| Held-Out Task ID | Reward | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | 9 | 55,031 | 28,397 | 248 | $0.0035 | 51.6% | 98.7 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | 13 | 110,731 | 70,961 | 370 | $0.0059 | 64.1% | 82.9 | HTTP 429 (Gemini free-tier quota) |
| `copier-org__copier-2646` | 0.0 | 16 | 161,919 | 115,596 | 428 | $0.0077 | 71.4% | 82.9 | HTTP 429 (Gemini free-tier quota) |
| `olofk__fusesoc-776_interface` | 0.0 | 3 | 3,550 | 0 | 45 | $0.0004 | 0.0% | 102.0 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | 27 | 547,022 | 422,535 | 829 | $0.0233 | 77.2% | 260.6 | HTTP 429 (Gemini free-tier quota) |

### Config `Best` — Copperline Pi 1.8.0 Router (`copperline/auto`, `rules` engine, 53 total calls)
| Held-Out Task ID | Reward | Plugin Loaded | Calls | Input Tokens | Cache Read | Output Tokens | Ref USD | Cache Hit | Switches | Mean \|Est Err\| USD | Wall (s) | Terminal Condition |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `nesquena__hermes-webui-330_interface` | 0.0 | Yes | 15 | 104,355 | 64,533 | 438 | $0.0058 | 61.8% | 0 | $0.000245 | 111.6 | HTTP 429 (Gemini free-tier quota) |
| `pyinfra-dev__pyinfra-1679_interface` | 0.0 | Yes | 9 | 55,251 | 11,300 | 2,894 | $0.0213 | 20.5% | 2 | $0.002148 | 90.4 | Step-up -> OpenRouter 429 -> Gemini 429 |
| `copier-org__copier-2646` | 0.0 | Yes | 3 | 3,644 | 0 | 44 | $0.0004 | 0.0% | 0 | $0.000322 | 116.6 | HTTP 429 (Gemini free-tier quota) |
| `olofk__fusesoc-776_interface` | 0.0 | Yes | 18 | 186,129 | 129,712 | 476 | $0.0091 | 69.7% | 0 | $0.000298 | 148.8 | HTTP 429 (Gemini free-tier quota) |
| `sigma67__ytmusicapi-909_interface` | 0.0 | Yes | 8 | 114,449 | 59,137 | 180 | $0.0071 | 51.7% | 1 | $0.002083 | 319.4 | HTTP 400 (`thought_signature` missing on `flash-lite -> flash`) |

---

## 3. Plain Comparison: Where `Best` Did Better and Where `Best` Did Worse Than `A`

### Where `Best` Did Better Than `A`
- **Reference cost per call:** `Best` averaged **`$0.00082/call`** (`$0.0436` over 53 calls) vs. `A`'s **`$0.00145/call`** (`$0.0450` over 31 calls) — **43.4% lower per-call reference cost**.
- **Prompt cache hit rate:** `Best` achieved **`40.7%`** average cache hit rate (peaking at `69.7%` on `olofk__fusesoc-776_interface` and `61.8%` on `nesquena__hermes-webui-330_interface`) vs. `A`'s **`11.0%`**, with **100.0% SHA-256 prefix-hash stability** once prefix ≥ 3,000 tokens (`plugin/test/replayAndIntegrity.test.ts`).
- **Median call latency:** `Best` achieved **`708 ms`** vs. `A`'s **`2,452 ms`**.

### Where `Best` Did Worse Than `A` (Plainly Disclosed)
- **Pass rate & cost per passed task:** `Best` scored **`0/5`** (tied with `A`'s `0/5` and `B`'s `0/5`), so `Best` did **not** prove pass-rate parity or cost-per-passed-task savings.
- **Mid-session switch crash (`sigma67__ytmusicapi-909_interface`):** `Best` introduced a failure mode that pinned `A` never experiences: stepping up mid-session from non-thinking `gemini-3.5-flash-lite` to thinking `gemini-3.5-flash` caused Google to return **HTTP 400** (`Function call is missing a thought_signature`), terminating the task on Turn 7 (`traces/sigma67__ytmusicapi-909_interface.jsonl`).
- **Average wall-clock time per task:** `Best` averaged **`157.4 s`** vs. `A`'s **`116.9 s`** (driven by longer active trajectories and `sigma67__ytmusicapi-909_interface` taking `319.4 s`).
- **Per-task spending on `pyinfra-dev__pyinfra-1679_interface`:** `Best` spent **`$0.0213`** ref USD vs. `A`'s **`$0.0111`** (nearly 2× higher on that task) because `Best` completed 9 calls including 2 switches and higher output tokens (`2,894` vs. `641`).
- **Early termination on `copier-org__copier-2646`:** `Best` reached only **3 calls** (`0.0%` cache hit) before hitting HTTP 429, whereas `A` reached **17 calls** (`31.0%` cache hit).

---

## 4. Pre-Call Estimate vs. Actual Calibration (`traces/*.jsonl`)

Every decision in [`traces/`](traces/) logs `estimatedNextCallRefUsd` prior to the call and `actualRefUsd` / `estimateErrorRefUsd` post-call:
- On stable warm runs (`nesquena__hermes-webui-330_interface`, `olofk__fusesoc-776_interface`), mean absolute error was **`$0.000245`–`$0.000298`/call**.
- On switched/errored runs (`pyinfra-dev__pyinfra-1679_interface`, `sigma67__ytmusicapi-909_interface`), mean absolute error rose to **`$0.002083`–`$0.002148`/call**, driven by failed HTTP 429/400 turns billing `$0` actual against non-zero pre-call estimates.

For full claims with confidence levels, known gaps, failure analysis (with Brier score `0.1467`), and the VP rollout recommendation, see [`CLAIMS.md`](CLAIMS.md), [`KNOWN_GAPS.md`](KNOWN_GAPS.md), [`FAILURES.md`](FAILURES.md), and [`MEMO.md`](MEMO.md).
