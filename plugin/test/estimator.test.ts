import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CacheTracker, computeActualCostUsd, estimateStayVsSwitch } from "../src/estimator.ts";
import type { ModelPrice } from "../src/types.ts";

const BRIEF_STRONG: ModelPrice = {
  key: "mock/strong",
  provider: "mock",
  id: "strong",
  tier: "strong",
  role: "strong",
  free_tier: false,
  actual_billed_multiplier: 1.0,
  context_window: 200_000,
  max_tokens: 16_384,
  input: 1.0,
  cache_read: 0.05, // 95% cache hit discount (brief example: 60k * 0.05 = 3,000 units)
  cache_write: 1.25,
  output: 4.0,
  cache_ttl_min: 5.0,
  min_cache_tokens: 1024,
  effort_breaks_cache: true,
  supports_thinking: true,
};

const BRIEF_CHEAP: ModelPrice = {
  key: "mock/cheap",
  provider: "mock",
  id: "cheap",
  tier: "cheap",
  role: "cheap",
  free_tier: false,
  actual_billed_multiplier: 1.0,
  context_window: 200_000,
  max_tokens: 16_384,
  input: 0.25, // 4x cheaper uncached input (brief example: 60k * 0.25 = 15,000 units)
  cache_read: 0.025,
  cache_write: 0.25,
  output: 1.0,
  cache_ttl_min: 5.0,
  min_cache_tokens: 1024,
  effort_breaks_cache: true,
  supports_thinking: false,
};

describe("Cache-aware pre-switch cost estimator (stayVsSwitch)", () => {
  it("reproduces the Week 1 Brief 60k-token warm cache paradox (stay=3,000 vs switch=15,000 units)", () => {
    const tracker = new CacheTracker();
    const t0 = 1_700_000_000_000;
    tracker.recordCall("mock/strong", 60_000, false, t0);

    const est = estimateStayVsSwitch({
      currentModelKey: "mock/strong",
      currentPrice: BRIEF_STRONG,
      candidateModelKey: "mock/cheap",
      candidatePrice: BRIEF_CHEAP,
      prefixTokens: 60_000,
      deltaTokens: 0,
      expectedOutputTokens: 0,
      cacheTracker: tracker,
      amortizationTurns: 1,
      thinkingDropPenaltyTokens: 0,
      previousHadThinkingBlocks: false,
      nowMs: t0 + 30_000, // 30s later -> warm (TTL=5m)
    });

    assert.equal(est.cacheWarm, true);
    // 60k / 1M * 0.05 = 0.0030 vs 60k / 1M * 0.25 = 0.0150 (exact 5x ratio!)
    assert.ok(Math.abs(est.stayNextCallUsd - 0.003) < 1e-9, `expected 0.003 got ${est.stayNextCallUsd}`);
    assert.ok(Math.abs(est.switchNextCallUsd - 0.015) < 1e-9, `expected 0.015 got ${est.switchNextCallUsd}`);
    assert.ok(Math.abs(est.switchNextCallUsd / est.stayNextCallUsd - 5.0) < 1e-9);
    // Explicit numeric break-even check:
    // upfront penalty = $0.015 - $0.003 = $0.012; warm turn savings = $0.003 - $0.0015 = $0.0015
    // breakEvenTurns = 1 + ceil(0.012 / 0.0015) = 9 turns!
    assert.ok(Math.abs(est.upfrontSwitchPenaltyUsd - 0.012) < 1e-9);
    assert.ok(Math.abs(est.perTurnWarmSavingsUsd - 0.0015) < 1e-9);
    assert.equal(est.breakEvenTurns, 9);
    assert.equal(est.recommendation, "stay");
  });

  it("resets all warm caches to cold after session_compact", () => {
    const tracker = new CacheTracker();
    const t0 = 1_700_000_000_000;
    tracker.recordCall("mock/strong", 60_000, false, t0);
    assert.equal(tracker.isWarm("mock/strong", 60_000, BRIEF_STRONG, t0 + 10_000).warm, true);

    tracker.markCompacted(t0 + 20_000);
    assert.equal(tracker.isWarm("mock/strong", 60_000, BRIEF_STRONG, t0 + 25_000).warm, false);

    // Once cold after compaction, switching to cheap breaks even immediately (breakEvenTurns === 1)!
    const est = estimateStayVsSwitch({
      currentModelKey: "mock/strong",
      currentPrice: BRIEF_STRONG,
      candidateModelKey: "mock/cheap",
      candidatePrice: BRIEF_CHEAP,
      prefixTokens: 20_000,
      deltaTokens: 500,
      expectedOutputTokens: 500,
      cacheTracker: tracker,
      amortizationTurns: 3,
      thinkingDropPenaltyTokens: 0,
      previousHadThinkingBlocks: false,
      nowMs: t0 + 25_000,
    });
    assert.equal(est.cacheWarm, false);
    assert.ok(est.switchNextCallUsd < est.stayNextCallUsd);
    assert.equal(est.breakEvenTurns, 1);
    assert.equal(est.recommendation, "switch");
  });

  it("treats idle > TTL as cold cache and includes thinking-drop penalty on cross-model switch", () => {
    const tracker = new CacheTracker();
    const t0 = 1_700_000_000_000;
    tracker.recordCall("mock/strong", 10_000, true, t0);

    // 6 minutes later (> 5 min TTL) -> cold
    const expired = tracker.isWarm("mock/strong", 10_000, BRIEF_STRONG, t0 + 6 * 60_000);
    assert.equal(expired.warm, false);

    const estWithThinking = estimateStayVsSwitch({
      currentModelKey: "mock/strong",
      currentPrice: BRIEF_STRONG,
      candidateModelKey: "mock/cheap",
      candidatePrice: BRIEF_CHEAP,
      prefixTokens: 10_000,
      deltaTokens: 500,
      expectedOutputTokens: 500,
      cacheTracker: tracker,
      amortizationTurns: 1,
      thinkingDropPenaltyTokens: 2000,
      previousHadThinkingBlocks: true,
      nowMs: t0 + 60_000,
    });
    assert.equal(estWithThinking.thinkingDropPenaltyTokens, 2000);
    // Penalty adds 2000 output tokens at cheap output price ($1.0/1M = $0.002)
    assert.ok(estWithThinking.switchNextCallUsd > 0.004);
  });

  it("tracks both reference list-price USD and $0.00 actual billed USD on free-tier models", () => {
    const freeModel: ModelPrice = { ...BRIEF_STRONG, free_tier: true, actual_billed_multiplier: 0.0 };
    const res = computeActualCostUsd(
      {
        providerFormat: "google_gemini",
        inputUncached: 10_000,
        cacheRead: 50_000,
        cacheWrite: 0,
        output: 1_000,
        reasoningTokens: 200,
        totalInput: 60_000,
        rawKeys: [],
      },
      freeModel,
    );
    assert.ok(res.referenceUsd > 0);
    assert.equal(res.actualBilledUsd, 0);
  });
});
