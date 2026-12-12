# Memo: Copperline Pi Model-Routing Plugin — Evaluation & Rollout Decision (`MEMO.md`)

**To:** VP of Engineering, Copperline  
**From:** Internal Tooling Engineering  
**Date:** 12 December 2026  
**Subject:** Recommendation on Deploying Dynamic Model Routing Inside Pi (`v1.0.0`)

---

## Recommendation

**Do not roll out dynamic model routing to Copperline's 220 engineers yet.**  
Our open, auditable Pi `1.8.0` routing plugin proves that cache-aware, policy-governed routing works cleanly inside Pi—cutting per-call reference cost by **43.4%**, raising average prompt-cache hit rate **3.7×**, and surviving transient provider outages via cross-provider failover. **However, we have not yet proven task pass-rate parity:** free-tier API quotas cut all 15 held-out SWE-rebench runs short at **0/5 passed** (`A`, `B`, and `Best`), and our held-out test exposed a real Gemini **HTTP 400** crash (`thought_signature` missing) when stepping up mid-session from a non-thinking model to a thinking model. Before deploying to production, we need two concrete steps: (1) block uncompacted mid-session non-thinking → thinking Gemini upgrades (route cross-provider or compact first), and (2) re-run the exact same 5-task `HELDOUT.md` harness on provisioned/paid quotas to measure true pass rate and cost per passed task.

---

## What Routing Saved and Cost on the 5 Held-Out Tasks

Evaluated in clean Docker containers via `harbor==0.28.0` on the 5 shared SWE-rebench tasks ([`HELDOUT.md`](HELDOUT.md); full table in [`RESULTS.md`](RESULTS.md)). All runs used free-tier APIs (**\$0.00 actual billed**); dollar figures below use published reference list prices ([`prices/prices.yaml`](prices/prices.yaml)):

| Config | Passed / 5 | Calls | Total Ref USD | Ref USD / Call | Avg Cache Hit | Med Latency | Switches |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** — Pinned Strong (`gemini-3.5-flash`) | 0/5 | 31 | \$0.0450 | \$0.00145 | 11.0% | 2,452 ms | 0 |
| **B** — Pinned Cheap (`gemini-3.5-flash-lite`) | 0/5 | 68 | \$0.0408 | \$0.00060 | 52.9% | 956 ms | 0 |
| **Best** — Pi 1.8.0 + Copperline Router (`rules`) | 0/5 | 53 | **\$0.0436** | **\$0.00082** (-43.4% vs A) | **40.7%** (3.7× A) | **708 ms** | 3 |

- **What worked:** `100.0%` byte-for-byte prompt-prefix stability across warm continuations (zero plugin-induced cache misses), `5/5` verified plugin loads in Harbor traces, tight pre-call cost estimates (`$0.00025–$0.00032` mean abs error on stable runs), fail-closed protection on `payments/`, `auth/`, `ledger/`, `crypto/`, and `migrations/`, and live cross-provider 503 failover (verified during non-held-out tuning).
- **What it cost / broke:** Undefined cost per passed task (`0/5` passed under free-tier HTTP 429 limits) plus 1 mid-session Gemini `thought_signature` HTTP 400 failure on `sigma67__ytmusicapi-909_interface`.

---

## What an Engineer Will See (Zero Black-Box Switching)

1. **Live status line on every call:** `route:<tier>(<model>) | <policyRule> | stay=$... vs sw=$...` — engineers always see which model ran and why.
2. **Plain-English inspection (`/route`):** Typing `/route` (or `/route last 5`) prints the latest decisions in plain words: engine advice, policy rule fired, cache warmth, stay vs. switch estimate, and post-call actual vs. estimated cost.
3. **End-of-task receipt (`/route receipt` & automatic on settle):** Summarizes model mix, cached/uncached/output tokens, cache hit rate, median latency, reference & actual billed cost, and **Estimated Pinned-A Cost (explicitly labeled `ESTIMATE ONLY`)**.
4. **Auditable policy & traces:** Non-engineers can read every rule in one file ([`POLICY.md`](POLICY.md)), and every call is logged as one JSONL record under [`traces/`](traces/) for offline policy replay.

---

## How an Engineer Turns It Off (One-Command Kill Switch)

- **`/route off`** — Immediately disables dynamic routing for the session and pins all subsequent calls to our strong baseline (`google/gemini-3.5-flash`).
- **`/route pin <provider/model>`** — Pins all subsequent calls to any specific allowed model.
- **`/route auto`** — Re-enables policy-governed routing when ready.
- **No-plugin fallback:** Launching `pi --model google/gemini-3.5-flash` without `-e ./plugin/src/index.ts` bypasses the plugin completely.
