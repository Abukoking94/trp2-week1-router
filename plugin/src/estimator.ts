import type { ModelPrice, NormalizedUsage, StayVsSwitchEstimate } from "./types.ts";

export interface ModelCacheState {
  lastCallAtMs: number;
  cachedPrefixTokens: number;
  hadThinkingBlocks: boolean;
}

export class CacheTracker {
  private readonly perModel = new Map<string, ModelCacheState>();
  private lastCompactedAtMs = 0;

  /** Called on Pi's `session_compact` event: compaction rewrites prefix, resetting all warm caches. */
  markCompacted(nowMs = Date.now()): void {
    this.lastCompactedAtMs = nowMs;
    this.perModel.clear();
  }

  /** Record a completed LLM call for a physical model key. */
  recordCall(modelKey: string, prefixTokens: number, hadThinkingBlocks: boolean, nowMs = Date.now()): void {
    this.perModel.set(modelKey, {
      lastCallAtMs: nowMs,
      cachedPrefixTokens: Math.max(0, Math.round(prefixTokens)),
      hadThinkingBlocks,
    });
  }

  getState(modelKey: string): ModelCacheState | undefined {
    return this.perModel.get(modelKey);
  }

  getLastCompactedAtMs(): number {
    return this.lastCompactedAtMs;
  }

  /** Returns whether `modelKey` has a warm prefix cache right now. */
  isWarm(modelKey: string, prefixTokens: number, price: ModelPrice, nowMs = Date.now()): {
    warm: boolean;
    ageSec: number | null;
    sharedPrefixTokens: number;
  } {
    const state = this.perModel.get(modelKey);
    if (!state) return { warm: false, ageSec: null, sharedPrefixTokens: 0 };
    if (state.lastCallAtMs <= this.lastCompactedAtMs) {
      return { warm: false, ageSec: null, sharedPrefixTokens: 0 };
    }
    const ageMs = Math.max(0, nowMs - state.lastCallAtMs);
    const ageMin = ageMs / 60_000;
    const sharedPrefixTokens = Math.min(prefixTokens, state.cachedPrefixTokens);
    const warm = ageMin < price.cache_ttl_min && sharedPrefixTokens >= price.min_cache_tokens;
    return {
      warm,
      ageSec: Math.round(ageMs / 1000),
      sharedPrefixTokens: warm ? sharedPrefixTokens : 0,
    };
  }
}

export function tokensToUsd(tokens: number, ratePerMillion: number): number {
  return (Math.max(0, tokens) / 1_000_000) * ratePerMillion;
}

export interface StayVsSwitchInput {
  currentModelKey: string | null;
  currentPrice: ModelPrice | null;
  candidateModelKey: string;
  candidatePrice: ModelPrice;
  prefixTokens: number;
  deltaTokens: number;
  expectedOutputTokens: number;
  cacheTracker: CacheTracker;
  amortizationTurns: number;
  thinkingDropPenaltyTokens: number;
  previousHadThinkingBlocks: boolean;
  effortChanged?: boolean;
  nowMs?: number;
}

/**
 * Pre-switch cache-aware cost estimator.
 *
 * Implements the exact stay-vs-switch tradeoff from Week 1 Brief & Tutorial 1 Slide 10:
 * - Staying on a warm model pays `cache_read` on the shared cached prefix + full `input` on delta.
 * - Switching to a different model (or changing effort on a provider where effort invalidates prefix)
 *   loses the warm prefix cache and pays `cache_write` (or full `input`) on the ENTIRE prefix,
 *   plus a re-derivation penalty if the previous model's thinking blocks are dropped by Pi.
 */
export function estimateStayVsSwitch(input: StayVsSwitchInput): StayVsSwitchEstimate {
  const nowMs = input.nowMs ?? Date.now();
  const prefixTokens = Math.max(0, Math.round(input.prefixTokens));
  const deltaTokens = Math.max(0, Math.round(input.deltaTokens));
  const expectedOutputTokens = Math.max(0, Math.round(input.expectedOutputTokens));
  const amortizationTurns = Math.max(1, Math.round(input.amortizationTurns));

  // Initial call in a session: no current model to compare against.
  if (!input.currentModelKey || !input.currentPrice) {
    const initialCost =
      tokensToUsd(prefixTokens, input.candidatePrice.cache_write || input.candidatePrice.input) +
      tokensToUsd(deltaTokens, input.candidatePrice.input) +
      tokensToUsd(expectedOutputTokens, input.candidatePrice.output);
    return {
      currentModelKey: null,
      candidateModelKey: input.candidateModelKey,
      cacheWarm: false,
      cacheAgeSec: null,
      prefixTokens,
      deltaTokens,
      expectedOutputTokens,
      thinkingDropPenaltyTokens: 0,
      stayNextCallUsd: initialCost,
      switchNextCallUsd: initialCost,
      staySubsequentWarmTurnUsd: initialCost,
      switchSubsequentWarmTurnUsd: initialCost,
      upfrontSwitchPenaltyUsd: 0,
      perTurnWarmSavingsUsd: 0,
      breakEvenTurns: 1,
      stayAmortizedUsd: initialCost * amortizationTurns,
      switchAmortizedUsd: initialCost * amortizationTurns,
      amortizationTurns,
      savingsRatioAmortized: 0,
      recommendation: "initial",
    };
  }

  const sameModel = input.currentModelKey === input.candidateModelKey;
  const warmth = input.cacheTracker.isWarm(input.currentModelKey, prefixTokens, input.currentPrice, nowMs);
  const effortBrokeCache = Boolean(input.effortChanged && input.currentPrice.effort_breaks_cache);
  const effectiveWarm = warmth.warm && !effortBrokeCache;

  const uncachedPrefixOnStay = Math.max(0, prefixTokens - warmth.sharedPrefixTokens);
  const stayNextCallUsd = effectiveWarm
    ? tokensToUsd(warmth.sharedPrefixTokens, input.currentPrice.cache_read) +
      tokensToUsd(uncachedPrefixOnStay + deltaTokens, input.currentPrice.input) +
      tokensToUsd(expectedOutputTokens, input.currentPrice.output)
    : tokensToUsd(prefixTokens, input.currentPrice.cache_write || input.currentPrice.input) +
      tokensToUsd(deltaTokens, input.currentPrice.input) +
      tokensToUsd(expectedOutputTokens, input.currentPrice.output);

  if (sameModel && !effortBrokeCache) {
    const subsequentStayTurn =
      tokensToUsd(prefixTokens + deltaTokens, input.currentPrice.cache_read) +
      tokensToUsd(deltaTokens, input.currentPrice.input) +
      tokensToUsd(expectedOutputTokens, input.currentPrice.output);
    const total = stayNextCallUsd + Math.max(0, amortizationTurns - 1) * subsequentStayTurn;
    return {
      currentModelKey: input.currentModelKey,
      candidateModelKey: input.candidateModelKey,
      cacheWarm: effectiveWarm,
      cacheAgeSec: warmth.ageSec,
      prefixTokens,
      deltaTokens,
      expectedOutputTokens,
      thinkingDropPenaltyTokens: 0,
      stayNextCallUsd,
      switchNextCallUsd: stayNextCallUsd,
      staySubsequentWarmTurnUsd: subsequentStayTurn,
      switchSubsequentWarmTurnUsd: subsequentStayTurn,
      upfrontSwitchPenaltyUsd: 0,
      perTurnWarmSavingsUsd: 0,
      breakEvenTurns: null,
      stayAmortizedUsd: total,
      switchAmortizedUsd: total,
      amortizationTurns,
      savingsRatioAmortized: 0,
      recommendation: "stay",
    };
  }

  // Switching to candidate model (or breaking cache via effort change):
  // Entire prefix is cold on the candidate (unless candidate itself happens to be warm).
  const candWarmth = sameModel
    ? { warm: false, ageSec: null, sharedPrefixTokens: 0 }
    : input.cacheTracker.isWarm(input.candidateModelKey, prefixTokens, input.candidatePrice, nowMs);

  const thinkingPenalty =
    !sameModel && input.previousHadThinkingBlocks ? Math.max(0, input.thinkingDropPenaltyTokens) : 0;

  const switchFirstTurnUsd = candWarmth.warm
    ? tokensToUsd(candWarmth.sharedPrefixTokens, input.candidatePrice.cache_read) +
      tokensToUsd(Math.max(0, prefixTokens - candWarmth.sharedPrefixTokens) + deltaTokens, input.candidatePrice.input) +
      tokensToUsd(expectedOutputTokens + thinkingPenalty, input.candidatePrice.output)
    : tokensToUsd(prefixTokens, input.candidatePrice.cache_write || input.candidatePrice.input) +
      tokensToUsd(deltaTokens, input.candidatePrice.input) +
      tokensToUsd(expectedOutputTokens + thinkingPenalty, input.candidatePrice.output);

  // Subsequent warm turns on each model over the amortization horizon
  const staySubsequentTurnUsd =
    tokensToUsd(prefixTokens + deltaTokens, input.currentPrice.cache_read) +
    tokensToUsd(deltaTokens, input.currentPrice.input) +
    tokensToUsd(expectedOutputTokens, input.currentPrice.output);

  const switchSubsequentTurnUsd =
    tokensToUsd(prefixTokens + deltaTokens, input.candidatePrice.cache_read) +
    tokensToUsd(deltaTokens, input.candidatePrice.input) +
    tokensToUsd(expectedOutputTokens, input.candidatePrice.output);

  // Explicit numeric break-even rule:
  //   upfrontSwitchPenaltyUsd = switchNextCallUsd - stayNextCallUsd
  //   perTurnWarmSavingsUsd   = staySubsequentTurnUsd - switchSubsequentTurnUsd
  //   breakEvenTurns = 1 if upfrontSwitchPenaltyUsd <= 0 (e.g. cold cache),
  //                    1 + ceil(upfrontSwitchPenaltyUsd / perTurnWarmSavingsUsd) if perTurnWarmSavingsUsd > 0,
  //                    null otherwise (switch never breaks even).
  const upfrontSwitchPenaltyUsd = switchFirstTurnUsd - stayNextCallUsd;
  const perTurnWarmSavingsUsd = staySubsequentTurnUsd - switchSubsequentTurnUsd;
  const breakEvenTurns =
    upfrontSwitchPenaltyUsd <= 0
      ? 1
      : perTurnWarmSavingsUsd > 0
        ? 1 + Math.ceil(upfrontSwitchPenaltyUsd / perTurnWarmSavingsUsd)
        : null;

  const stayAmortizedUsd = stayNextCallUsd + Math.max(0, amortizationTurns - 1) * staySubsequentTurnUsd;
  const switchAmortizedUsd = switchFirstTurnUsd + Math.max(0, amortizationTurns - 1) * switchSubsequentTurnUsd;
  const savingsRatioAmortized = stayAmortizedUsd > 0 ? (stayAmortizedUsd - switchAmortizedUsd) / stayAmortizedUsd : 0;

  return {
    currentModelKey: input.currentModelKey,
    candidateModelKey: input.candidateModelKey,
    cacheWarm: effectiveWarm,
    cacheAgeSec: warmth.ageSec,
    prefixTokens,
    deltaTokens,
    expectedOutputTokens,
    thinkingDropPenaltyTokens: thinkingPenalty,
    stayNextCallUsd,
    switchNextCallUsd: switchFirstTurnUsd,
    staySubsequentWarmTurnUsd: staySubsequentTurnUsd,
    switchSubsequentWarmTurnUsd: switchSubsequentTurnUsd,
    upfrontSwitchPenaltyUsd,
    perTurnWarmSavingsUsd,
    breakEvenTurns,
    stayAmortizedUsd,
    switchAmortizedUsd,
    amortizationTurns,
    savingsRatioAmortized,
    recommendation:
      breakEvenTurns !== null && breakEvenTurns <= amortizationTurns && switchAmortizedUsd < stayAmortizedUsd
        ? "switch"
        : "stay",
  };
}

/** Computes exact reference USD and actual billed USD from normalized provider token counts. */
export function computeActualCostUsd(
  usage: NormalizedUsage,
  price: ModelPrice,
): { referenceUsd: number; actualBilledUsd: number } {
  const referenceUsd =
    tokensToUsd(usage.inputUncached, price.input) +
    tokensToUsd(usage.cacheRead, price.cache_read) +
    tokensToUsd(usage.cacheWrite, price.cache_write) +
    tokensToUsd(usage.output, price.output);

  return {
    referenceUsd,
    actualBilledUsd: referenceUsd * price.actual_billed_multiplier,
  };
}
