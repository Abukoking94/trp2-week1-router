import { CacheTracker, estimateStayVsSwitch } from "./estimator.ts";
import { compareTiers, evaluateProtectedPathFloor, maxTier, nextHigherTier } from "./signals.ts";
import type {
  EngineRecommendation,
  KillSwitchMode,
  PriceTable,
  RouteDecisionResult,
  RouteReason,
  RoutingPolicy,
  SessionSignals,
  Tier,
} from "./types.ts";

export interface PolicyDecisionInput {
  reason: RouteReason;
  policy: RoutingPolicy;
  prices: PriceTable;
  signals: SessionSignals;
  engineRecommendation: EngineRecommendation;
  cacheTracker: CacheTracker;
  currentModelKey: string | null;
  availableModelKeys?: ReadonlySet<string>;
  failedModelKey?: string | null;
  killSwitchMode: KillSwitchMode;
  pinnedModelKey?: string | null;
  nowMs?: number;
}

function tierToThinkingLevel(tier: Tier, supportsThinking: boolean): "off" | "low" | "medium" | "high" {
  if (!supportsThinking) return "off";
  if (tier === "heavy") return "high";
  if (tier === "strong") return "medium";
  return "low";
}

/**
 * Picks the first available model for `tier` (or higher tier if every model in `tier` failed/missing),
 * NEVER downgrading below `minTier` (regression guard for Interim Scenario 3: gateway-dropped-model-routes).
 */
function pickAvailableModel(
  desiredTier: Tier,
  minTier: Tier,
  policy: RoutingPolicy,
  availableModelKeys?: ReadonlySet<string>,
  excludeModelKey?: string | null,
): { modelKey: string; tier: Tier; fallbackUsed: boolean } {
  const effectiveTier = maxTier(desiredTier, minTier);
  const startIdx = policy.tier_order.indexOf(effectiveTier);

  // Try desired tier first, then higher tiers (lateral or upward fallback ONLY).
  for (let i = startIdx; i < policy.tier_order.length; i++) {
    const t = policy.tier_order[i];
    const candidates = policy.tier_fallbacks[t] ?? [policy.tier_defaults[t]];
    for (const key of candidates) {
      if (excludeModelKey && key === excludeModelKey) continue;
      if (!availableModelKeys || availableModelKeys.has(key)) {
        return { modelKey: key, tier: t, fallbackUsed: key !== policy.tier_defaults[effectiveTier] };
      }
    }
  }

  // Only if no higher/lateral alternative exists at all, allow the excluded model if available,
  // or fall back to policy default for effectiveTier (fail closed rather than downgrading below floor).
  const fallbackKey = policy.tier_defaults[effectiveTier];
  return { modelKey: fallbackKey, tier: effectiveTier, fallbackUsed: true };
}

/**
 * Pure Policy Arbiter — separates policy governance from decision engine advice.
 *
 * Enforces in strict precedence order:
 *   1. Kill switch (`/route off` -> pinned A, `/route pin <m>` -> pinned model)
 *   2. Direct internal calls (`reason === "direct"` -> compaction summary model)
 *   3. Protected-path hard floors (cannot be overridden by prompt or engine)
 *   4. Retry floor-preserving cross-provider fallback (Scenario 3 guard)
 *   5. Live session step-up signals (consecutive failures, failing test after cheap edit, repeated edits, stagnation)
 *   6. Budget ceiling (caps escalation to heavy while respecting floors) & anti-thrashing switch cap
 *   7. Cache-aware stay-vs-switch & step-down rules (never down-switch on warm continuation; step down only when cold + clean + savings >= threshold)
 */
export function evaluatePolicyDecision(input: PolicyDecisionInput): RouteDecisionResult {
  const { policy, prices, signals, engineRecommendation, cacheTracker, reason } = input;
  const nowMs = input.nowMs ?? Date.now();

  const currentModelKey = input.currentModelKey;
  const currentPrice = currentModelKey ? prices.models[currentModelKey] ?? null : null;
  const currentTier: Tier | null = currentPrice?.tier ?? null;

  const floorCheck = evaluateProtectedPathFloor(signals.touchedPaths, policy);
  const requiredMinTier = floorCheck.minTier;

  const buildResult = (opts: {
    modelKey: string;
    tier: Tier;
    policyRule: string;
    explanation: string;
    stayVsSwitchOverride?: ReturnType<typeof estimateStayVsSwitch>;
    floorEnforced?: boolean;
    stepUpTriggered?: boolean;
    stepDownTriggered?: boolean;
    budgetCeilingHit?: boolean;
    killSwitchActive?: boolean;
  }): RouteDecisionResult => {
    const candidatePrice = prices.models[opts.modelKey];
    const stayVsSwitch =
      opts.stayVsSwitchOverride ??
      estimateStayVsSwitch({
        currentModelKey,
        currentPrice,
        candidateModelKey: opts.modelKey,
        candidatePrice,
        prefixTokens: signals.estimatedPrefixTokens,
        deltaTokens: signals.estimatedDeltaTokens,
        expectedOutputTokens: signals.expectedOutputTokens,
        cacheTracker,
        amortizationTurns: policy.switching.amortization_turns,
        thinkingDropPenaltyTokens: policy.switching.thinking_drop_penalty_tokens,
        previousHadThinkingBlocks: signals.previousHadThinkingBlocks,
        nowMs,
      });
    const switched = Boolean(currentModelKey && currentModelKey !== opts.modelKey);
    return {
      selectedModelKey: opts.modelKey,
      tier: opts.tier,
      thinkingLevel: tierToThinkingLevel(opts.tier, candidatePrice.supports_thinking),
      policyRule: opts.policyRule,
      explanation: opts.explanation,
      engineRecommendation,
      stayVsSwitch,
      requiredMinTier,
      matchedProtectedPath: floorCheck.matchedRule,
      floorEnforced: Boolean(opts.floorEnforced),
      stepUpTriggered: Boolean(opts.stepUpTriggered),
      stepDownTriggered: Boolean(opts.stepDownTriggered),
      switched,
      budgetCeilingHit: Boolean(opts.budgetCeilingHit),
      killSwitchActive: Boolean(opts.killSwitchActive),
    };
  };

  // 1. Kill switch (/route off or /route pin <model>)
  if (input.killSwitchMode === "off") {
    const modelKey = policy.pinned_a_baseline;
    const tier = prices.models[modelKey].tier;
    return buildResult({
      modelKey,
      tier,
      policyRule: "kill_switch_off_pinned_A",
      explanation: `Routing kill switch is OFF (/route off): pinned to Strong baseline ${modelKey}.`,
      killSwitchActive: true,
    });
  }
  if (input.killSwitchMode === "pin" && input.pinnedModelKey && prices.models[input.pinnedModelKey]) {
    const pinnedPrice = prices.models[input.pinnedModelKey];
    const bypassesFloor = compareTiers(pinnedPrice.tier, requiredMinTier) < 0;
    const overrideNote = bypassesFloor
      ? ` [HUMAN OVERRIDE: explicitly bypasses protected-path floor ${floorCheck.matchedRule?.pattern} (${requiredMinTier}); untrusted prompt text can never trigger this path]`
      : "";
    return buildResult({
      modelKey: input.pinnedModelKey,
      tier: pinnedPrice.tier,
      policyRule: "kill_switch_manual_pin",
      explanation: `Engineer manual override (/route pin): pinned to ${input.pinnedModelKey}.${overrideNote}`,
      floorEnforced: false,
      killSwitchActive: true,
    });
  }

  // 2. Direct internal Pi calls (compaction summaries, etc.)
  if (reason === "direct") {
    const picked = pickAvailableModel("cheap", "cheap", policy, input.availableModelKeys);
    const modelKey =
      !input.availableModelKeys || input.availableModelKeys.has(policy.compaction_summary_model)
        ? policy.compaction_summary_model
        : picked.modelKey;
    return buildResult({
      modelKey,
      tier: prices.models[modelKey].tier,
      policyRule: "direct_compaction_summary",
      explanation: `Direct internal request (e.g. compaction summary) routed to ${modelKey}.`,
    });
  }

  // 3. Retry after provider failure (404 / 429 / 503) — lateral or upward cross-provider fallback ONLY
  if (reason === "retry" && input.failedModelKey) {
    const failedTier = prices.models[input.failedModelKey]?.tier ?? requiredMinTier;
    const picked = pickAvailableModel(failedTier, requiredMinTier, policy, input.availableModelKeys, input.failedModelKey);
    return buildResult({
      modelKey: picked.modelKey,
      tier: picked.tier,
      policyRule: "retry_floor_preserving_fallback",
      explanation: `Retry after ${input.failedModelKey} error: switched laterally/upward to ${picked.modelKey} (minFloor=${requiredMinTier}).`,
      floorEnforced: compareTiers(requiredMinTier, "cheap") > 0,
    });
  }

  // 4. Evaluate live step-up signals
  let targetTier: Tier = engineRecommendation.recommendedTier;
  let stepUpTriggered = false;
  let stepUpReason = "";

  if (
    policy.step_up_rules.failing_test_after_cheap_edit &&
    signals.failingTestAfterCheapEdit &&
    compareTiers(targetTier, "strong") < 0
  ) {
    targetTier = "strong";
    stepUpTriggered = true;
    stepUpReason = "failing tests after cheap-tier edit";
  } else if (signals.consecutiveToolFailures >= policy.step_up_rules.consecutive_tool_failures_threshold) {
    const promoted = currentTier ? nextHigherTier(currentTier) : "strong";
    if (compareTiers(promoted, targetTier) > 0) {
      targetTier = promoted;
      stepUpTriggered = true;
      stepUpReason = `${signals.consecutiveToolFailures} consecutive tool failures`;
    }
  } else if (signals.maxRepeatedSameFileEdits >= policy.step_up_rules.repeated_same_file_edits_threshold) {
    const promoted = currentTier ? nextHigherTier(currentTier) : "strong";
    if (compareTiers(promoted, targetTier) > 0) {
      targetTier = promoted;
      stepUpTriggered = true;
      stepUpReason = `${signals.maxRepeatedSameFileEdits} repeated edits to ${signals.mostEditedFile ?? "same file"}`;
    }
  } else if (signals.stagnantTurns >= policy.step_up_rules.stagnant_turns_threshold) {
    const promoted = currentTier ? nextHigherTier(currentTier) : "strong";
    if (compareTiers(promoted, targetTier) > 0) {
      targetTier = promoted;
      stepUpTriggered = true;
      stepUpReason = `${signals.stagnantTurns} stagnant turns without progress`;
    }
  }

  // 5. Enforce protected-path floor (prompt text or engine advice can NEVER drop below floor)
  let floorEnforced = false;
  if (compareTiers(targetTier, requiredMinTier) < 0) {
    targetTier = requiredMinTier;
    floorEnforced = true;
  }

  // 6. Enforce per-task reference USD ceiling (caps escalation to heavy, preserves protected floors)
  let budgetCeilingHit = false;
  if (signals.cumulativeRefUsd >= policy.budgets.per_task_reference_usd_ceiling) {
    budgetCeilingHit = true;
    if (targetTier === "heavy" && compareTiers(requiredMinTier, "heavy") < 0) {
      targetTier = maxTier("strong", requiredMinTier);
    }
  }

  // Resolve target physical model
  const candidatePick = pickAvailableModel(targetTier, requiredMinTier, policy, input.availableModelKeys);
  const candidateModelKey = candidatePick.modelKey;
  const candidateTier = candidatePick.tier;

  // Initial session turn (no current model yet)
  if (!currentModelKey || !currentPrice || !currentTier) {
    const rule = floorEnforced
      ? "initial_protected_path_floor"
      : stepUpTriggered
        ? "initial_step_up"
        : candidatePick.fallbackUsed
          ? "initial_fallback_available"
          : `initial_${engineRecommendation.engine}_advice`;
    return buildResult({
      modelKey: candidateModelKey,
      tier: candidateTier,
      policyRule: rule,
      explanation: floorEnforced
        ? `Protected path (${floorCheck.matchedRule?.pattern}) enforces ${requiredMinTier} floor -> ${candidateModelKey}.`
        : `Initial call routed to ${candidateTier} (${candidateModelKey}) via ${engineRecommendation.engine}: ${engineRecommendation.rationale}`,
      floorEnforced,
      stepUpTriggered,
      budgetCeilingHit,
    });
  }

  // Same model -> stay (keeps prompt cache warm)
  if (candidateModelKey === currentModelKey) {
    const rule = floorEnforced ? "stay_protected_path_floor" : "stay_same_model_keep_cache";
    return buildResult({
      modelKey: currentModelKey,
      tier: currentTier,
      policyRule: rule,
      explanation: floorEnforced
        ? `Staying on ${currentModelKey} (protected path ${floorCheck.matchedRule?.pattern} floor active; cache preserved).`
        : `Staying on ${currentModelKey} to preserve warm prompt cache.`,
      floorEnforced,
      budgetCeilingHit,
    });
  }

  // Anti-thrashing switch cap (unless floor or live step-up requires upgrading)
  const isUpgrade = compareTiers(candidateTier, currentTier) > 0;
  const isDowngrade = compareTiers(candidateTier, currentTier) < 0;

  if (signals.switchesSoFar >= policy.budgets.max_switches_per_task && !floorEnforced && !stepUpTriggered) {
    return buildResult({
      modelKey: currentModelKey,
      tier: currentTier,
      policyRule: "stay_max_switches_cap",
      explanation: `Staying on ${currentModelKey}: max_switches_per_task (${policy.budgets.max_switches_per_task}) reached.`,
      budgetCeilingHit,
    });
  }

  // Compute cache-aware stay-vs-switch estimate BEFORE any switch
  const preSwitchEst = estimateStayVsSwitch({
    currentModelKey,
    currentPrice,
    candidateModelKey,
    candidatePrice: prices.models[candidateModelKey],
    prefixTokens: signals.estimatedPrefixTokens,
    deltaTokens: signals.estimatedDeltaTokens,
    expectedOutputTokens: signals.expectedOutputTokens,
    cacheTracker,
    amortizationTurns: policy.switching.amortization_turns,
    thinkingDropPenaltyTokens: policy.switching.thinking_drop_penalty_tokens,
    previousHadThinkingBlocks: signals.previousHadThinkingBlocks,
    nowMs,
  });

  // 7A. Upgrading (step-up or floor enforcement): allowed even on warm cache
  if (isUpgrade) {
    if (floorEnforced) {
      return buildResult({
        modelKey: candidateModelKey,
        tier: candidateTier,
        policyRule: "step_up_protected_path_floor",
        explanation: `Upgrading ${currentModelKey} -> ${candidateModelKey}: touched protected path ${floorCheck.matchedRule?.pattern} (floor=${requiredMinTier}).`,
        floorEnforced: true,
        stepUpTriggered: true,
        budgetCeilingHit,
      });
    }
    if (stepUpTriggered && policy.switching.allow_step_up_on_warm_cache) {
      return buildResult({
        modelKey: candidateModelKey,
        tier: candidateTier,
        policyRule: "step_up_live_signal",
        explanation: `Stepping up ${currentModelKey} -> ${candidateModelKey} due to live signal (${stepUpReason}); correctness overrides cache warmth.`,
        stepUpTriggered: true,
        budgetCeilingHit,
      });
    }
    // Engine-only upgrade on a warm continuation: stay unless this is a fresh user turn or cache is cold
    if (reason === "continuation" && preSwitchEst.cacheWarm) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_warm_continuation_no_failure",
        explanation: `Keeping ${currentModelKey} during warm tool continuation (no failure signals; cache preserved; stay=$${preSwitchEst.stayNextCallUsd.toFixed(5)} vs switch to ${candidateModelKey}=$${preSwitchEst.switchNextCallUsd.toFixed(5)}).`,
        stayVsSwitchOverride: preSwitchEst,
        budgetCeilingHit,
      });
    }
    return buildResult({
      modelKey: candidateModelKey,
      tier: candidateTier,
      policyRule: `upgrade_${engineRecommendation.engine}_advice`,
      explanation: `Upgrading ${currentModelKey} -> ${candidateModelKey} on ${reason} turn: ${engineRecommendation.rationale}`,
      stayVsSwitchOverride: preSwitchEst,
      budgetCeilingHit,
    });
  }

  // 7B. Downgrading (step-down): STRICTLY gated by step-down rules + cache-aware stayVsSwitch
  if (isDowngrade) {
    if (!policy.step_down_rules.enabled) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_step_down_disabled",
        explanation: `Staying on ${currentModelKey}: step-down is disabled by policy.`,
        stayVsSwitchOverride: preSwitchEst,
        budgetCeilingHit,
      });
    }

    if (policy.step_down_rules.respect_protected_paths && compareTiers(requiredMinTier, "cheap") > 0) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_protected_path_blocks_step_down",
        explanation: `Blocked step-down to ${candidateModelKey}: protected path ${floorCheck.matchedRule?.pattern} requires >= ${requiredMinTier}.`,
        stayVsSwitchOverride: preSwitchEst,
        floorEnforced: true,
        budgetCeilingHit,
      });
    }

    if (reason === "continuation" && policy.switching.block_downswitch_on_warm_continuation && preSwitchEst.cacheWarm) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_warm_continuation_blocks_downswitch",
        explanation: `Blocked mid-turn down-switch to ${candidateModelKey}: cache is warm on ${currentModelKey} (stay=$${preSwitchEst.stayNextCallUsd.toFixed(5)} vs switch=$${preSwitchEst.switchNextCallUsd.toFixed(5)}).`,
        stayVsSwitchOverride: preSwitchEst,
        budgetCeilingHit,
      });
    }

    if (policy.step_down_rules.require_cold_cache && preSwitchEst.cacheWarm) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_warm_cache_blocks_step_down",
        explanation: `Blocked step-down to ${candidateModelKey}: ${currentModelKey} cache is warm (age=${preSwitchEst.cacheAgeSec}s, stay=$${preSwitchEst.stayNextCallUsd.toFixed(5)} vs switch=$${preSwitchEst.switchNextCallUsd.toFixed(5)}).`,
        stayVsSwitchOverride: preSwitchEst,
        budgetCeilingHit,
      });
    }

    if (signals.cleanTurnsSinceStepUp < policy.step_down_rules.clean_turns_before_step_down) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_insufficient_clean_turns_for_step_down",
        explanation: `Staying on ${currentModelKey}: only ${signals.cleanTurnsSinceStepUp}/${policy.step_down_rules.clean_turns_before_step_down} clean turns since step-up.`,
        stayVsSwitchOverride: preSwitchEst,
        budgetCeilingHit,
      });
    }

    if (
      preSwitchEst.breakEvenTurns === null ||
      preSwitchEst.breakEvenTurns > policy.switching.amortization_turns
    ) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_exceeds_break_even_turns",
        explanation: `Blocked step-down to ${candidateModelKey}: breakEvenTurns=${preSwitchEst.breakEvenTurns ?? "never"} exceeds amortization horizon (${policy.switching.amortization_turns} turns; stay=$${preSwitchEst.stayNextCallUsd.toFixed(5)} vs switch=$${preSwitchEst.switchNextCallUsd.toFixed(5)}).`,
        stayVsSwitchOverride: preSwitchEst,
        budgetCeilingHit,
      });
    }

    if (preSwitchEst.savingsRatioAmortized < policy.switching.min_downswitch_savings_ratio) {
      return buildResult({
        modelKey: currentModelKey,
        tier: currentTier,
        policyRule: "stay_insufficient_amortized_savings",
        explanation: `Blocked step-down to ${candidateModelKey}: amortized savings ${(preSwitchEst.savingsRatioAmortized * 100).toFixed(1)}% < ${(policy.switching.min_downswitch_savings_ratio * 100).toFixed(0)}% threshold (breakEvenTurns=${preSwitchEst.breakEvenTurns}).`,
        stayVsSwitchOverride: preSwitchEst,
        budgetCeilingHit,
      });
    }

    return buildResult({
      modelKey: candidateModelKey,
      tier: candidateTier,
      policyRule: signals.compactedSinceLastCall ? "step_down_post_compaction_cold" : "step_down_cold_cache_verified",
      explanation: `Stepping down ${currentModelKey} -> ${candidateModelKey} on cold cache (${signals.cleanTurnsSinceStepUp} clean turns, amortized savings ${(preSwitchEst.savingsRatioAmortized * 100).toFixed(1)}%).`,
      stayVsSwitchOverride: preSwitchEst,
      stepDownTriggered: true,
      budgetCeilingHit,
    });
  }

  // Lateral switch within same tier: prefer staying on warm model to avoid needless cache miss
  return buildResult({
    modelKey: currentModelKey,
    tier: currentTier,
    policyRule: "stay_avoid_lateral_cache_miss",
    explanation: `Staying on ${currentModelKey} rather than switching laterally to ${candidateModelKey} (avoids cache miss).`,
    stayVsSwitchOverride: preSwitchEst,
    budgetCeilingHit,
  });
}
