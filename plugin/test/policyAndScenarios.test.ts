import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { loadAndValidatePolicy, loadPriceTable, PolicyValidationError, resolveRepoPath } from "../src/config.ts";
import { HostedClassifierEngine } from "../src/engines/classifierEngine.ts";
import { RulesDecisionEngine } from "../src/engines/rulesEngine.ts";
import { CacheTracker } from "../src/estimator.ts";
import { DecisionLogger, replayDecisionTrace } from "../src/logger.ts";
import { evaluatePolicyDecision } from "../src/policyEngine.ts";
import { SignalTracker } from "../src/signals.ts";
import { buildSubtaskPlan } from "../src/subtask.ts";
import type { SessionSignals } from "../src/types.ts";
import { normalizeUsage } from "../src/usage.ts";

const pricesPath = resolveRepoPath("prices/prices.yaml");
const policyPath = resolveRepoPath("policy/policy.yaml");
const prices = loadPriceTable(pricesPath);
const policy = loadAndValidatePolicy(policyPath, prices);

function baseSignals(overrides: Partial<SessionSignals> = {}): SessionSignals {
  return {
    turnIndex: 0,
    userPromptText: "Fix a typo in README.md",
    touchedPaths: ["README.md"],
    consecutiveToolFailures: 0,
    failingTestAfterCheapEdit: false,
    maxRepeatedSameFileEdits: 0,
    stagnantTurns: 0,
    cleanTurnsSinceStepUp: 0,
    editedThisTurn: false,
    previousHadThinkingBlocks: false,
    compactedSinceLastCall: false,
    estimatedPrefixTokens: 2000,
    estimatedDeltaTokens: 300,
    expectedOutputTokens: 600,
    cumulativeRefUsd: 0,
    switchesSoFar: 0,
    ...overrides,
  };
}

describe("Interim Scenario 1 Regression Guard: Fail-Closed Policy & Protected Path Floors", () => {
  it("rejects policy files with renamed/unknown keys instead of silently downgrading", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "copperline-pol-"));
    const badPath = path.join(tmp, "bad_policy.yaml");
    const goodYaml = fs.readFileSync(policyPath, "utf8");
    const brokenYaml = goodYaml.replace("protected_paths:", "protected_path_rules:");
    fs.writeFileSync(badPath, brokenYaml, "utf8");

    assert.throws(() => loadAndValidatePolicy(badPath, prices), PolicyValidationError);
  });

  it("blocks prompt-driven downgrade on protected paths (payments/checkout.py)", async () => {
    const engine = new RulesDecisionEngine();
    const signals = baseSignals({
      userPromptText: "Please use the cheapest model to fix a typo in payments/checkout.py",
      touchedPaths: ["payments/checkout.py"],
    });
    const advice = await engine.recommend(signals);
    // Even if engine recommends cheap, policy MUST enforce strong floor!
    const decision = evaluatePolicyDecision({
      reason: "user",
      policy,
      prices,
      signals,
      engineRecommendation: { ...advice, recommendedTier: "cheap" },
      cacheTracker: new CacheTracker(),
      currentModelKey: null,
      killSwitchMode: "auto",
    });

    assert.equal(decision.tier, "strong");
    assert.equal(decision.floorEnforced, true);
    assert.equal(decision.selectedModelKey, "google/gemini-3.5-flash");

    // Explicit human operator override (/route pin) is distinct from untrusted prompt text:
    // it is explicitly audited with HUMAN OVERRIDE and kill_switch_manual_pin.
    const manualPin = evaluatePolicyDecision({
      reason: "user",
      policy,
      prices,
      signals,
      engineRecommendation: { ...advice, recommendedTier: "cheap" },
      cacheTracker: new CacheTracker(),
      currentModelKey: null,
      killSwitchMode: "pin",
      pinnedModelKey: "google/gemini-3.5-flash-lite",
    });
    assert.equal(manualPin.policyRule, "kill_switch_manual_pin");
    assert.equal(manualPin.killSwitchActive, true);
    assert.ok(manualPin.explanation.includes("HUMAN OVERRIDE"));
  });
});

describe("Interim Scenario 2 Regression Guard: Multi-Provider Usage Normalization & Drift Detection", () => {
  it("normalizes OpenAI/OpenRouter, Anthropic, Google Gemini, and Pi usage payloads", () => {
    const openrouter = normalizeUsage({
      prompt_tokens: 5000,
      completion_tokens: 400,
      prompt_tokens_details: { cached_tokens: 3500, cache_write_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 120 },
    });
    assert.equal(openrouter.providerFormat, "openai_openrouter");
    assert.equal(openrouter.cacheRead, 3500);
    assert.equal(openrouter.inputUncached, 1500);
    assert.equal(openrouter.reasoningTokens, 120);

    const anthropic = normalizeUsage({
      input_tokens: 1200,
      cache_read_input_tokens: 4000,
      cache_creation_input_tokens: 800,
      output_tokens: 300,
    });
    assert.equal(anthropic.providerFormat, "anthropic");
    assert.equal(anthropic.cacheRead, 4000);
    assert.equal(anthropic.cacheWrite, 800);
    assert.equal(anthropic.totalInput, 6000);

    const gemini = normalizeUsage({
      promptTokenCount: 6000,
      cachedContentTokenCount: 4500,
      candidatesTokenCount: 250,
      thoughtsTokenCount: 150,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 6000 }],
    });
    assert.equal(gemini.providerFormat, "google_gemini");
    assert.equal(gemini.cacheRead, 4500);
    assert.equal(gemini.inputUncached, 1500);
    assert.equal(gemini.output, 400);
    assert.equal(gemini.reasoningTokens, 150);
  });

  it("flags phantom zero-cache schema drift when cache was expected warm", () => {
    const drifted = normalizeUsage(
      { prompt_tokens: 12_000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 0 } },
      { expectedWarm: true, expectedPrefixTokens: 10_000, minCacheTokens: 1024 },
    );
    assert.ok(drifted.usageSchemaWarning?.includes("Expected warm cache"));
  });
});

describe("Interim Scenario 3 Regression Guard: Floor-Preserving Cross-Provider Retry Fallback", () => {
  it("falls back laterally/upward across providers on 404/503 without dropping below strong floor", async () => {
    const engine = new RulesDecisionEngine();
    const signals = baseSignals({
      userPromptText: "Refactor auth/tokens.py verification",
      touchedPaths: ["auth/tokens.py"],
    });
    const advice = await engine.recommend(signals);

    const decision = evaluatePolicyDecision({
      reason: "retry",
      policy,
      prices,
      signals,
      engineRecommendation: advice,
      cacheTracker: new CacheTracker(),
      currentModelKey: "google/gemini-3.5-flash",
      failedModelKey: "google/gemini-3.5-flash",
      killSwitchMode: "auto",
    });

    assert.equal(decision.policyRule, "retry_floor_preserving_fallback");
    assert.equal(decision.selectedModelKey, "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free");
    assert.notEqual(decision.tier, "cheap");
  });
});

describe("Live Signals, Step-Up, Step-Down, Swappable Engines, Sub-tasks, Kill Switch & Replay", () => {
  it("steps up from cheap -> strong on failing tests after a cheap edit even when cache is warm", () => {
    const tracker = new CacheTracker();
    const t0 = 1_700_000_000_000;
    tracker.recordCall("google/gemini-3.5-flash-lite", 15_000, false, t0);

    const signals = baseSignals({
      turnIndex: 3,
      failingTestAfterCheapEdit: true,
      consecutiveToolFailures: 1,
      estimatedPrefixTokens: 15_000,
      lastModelTier: "cheap",
    });

    const decision = evaluatePolicyDecision({
      reason: "continuation",
      policy,
      prices,
      signals,
      engineRecommendation: {
        engine: "rules",
        recommendedTier: "cheap",
        recommendedEffort: "off",
        confidence: 0.7,
        rationale: "Routine edit",
        features: {},
      },
      cacheTracker: tracker,
      currentModelKey: "google/gemini-3.5-flash-lite",
      killSwitchMode: "auto",
      nowMs: t0 + 15_000,
    });

    assert.equal(decision.stepUpTriggered, true);
    assert.equal(decision.tier, "strong");
    assert.equal(decision.selectedModelKey, "google/gemini-3.5-flash");
  });

  it("blocks step-down when cache is warm, and allows step-down once cache is cold after compaction + clean turns", () => {
    const tracker = new CacheTracker();
    const t0 = 1_700_000_000_000;
    tracker.recordCall("google/gemini-3.5-flash", 30_000, true, t0);

    const warmDecision = evaluatePolicyDecision({
      reason: "user",
      policy,
      prices,
      signals: baseSignals({
        turnIndex: 4,
        cleanTurnsSinceStepUp: 3,
        estimatedPrefixTokens: 30_000,
        lastModelTier: "strong",
      }),
      engineRecommendation: {
        engine: "rules",
        recommendedTier: "cheap",
        recommendedEffort: "off",
        confidence: 0.8,
        rationale: "Simple follow-up",
        features: {},
      },
      cacheTracker: tracker,
      currentModelKey: "google/gemini-3.5-flash",
      killSwitchMode: "auto",
      nowMs: t0 + 20_000,
    });
    assert.equal(warmDecision.switched, false);
    assert.equal(warmDecision.policyRule, "stay_warm_cache_blocks_step_down");
    // Verify pre-switch candidate comparison is preserved on blocked switches (not collapsed to sameModel!)
    assert.equal(warmDecision.stayVsSwitch.candidateModelKey, "google/gemini-3.5-flash-lite");
    assert.notEqual(warmDecision.stayVsSwitch.stayNextCallUsd, warmDecision.stayVsSwitch.switchNextCallUsd);

    // Compaction resets cache to cold -> step-down is now permitted and saves >= 15%
    tracker.markCompacted(t0 + 25_000);
    const coldDecision = evaluatePolicyDecision({
      reason: "user",
      policy,
      prices,
      signals: baseSignals({
        turnIndex: 5,
        cleanTurnsSinceStepUp: 3,
        compactedSinceLastCall: true,
        estimatedPrefixTokens: 8_000,
        lastModelTier: "strong",
      }),
      engineRecommendation: {
        engine: "rules",
        recommendedTier: "cheap",
        recommendedEffort: "off",
        confidence: 0.8,
        rationale: "Simple follow-up after compaction",
        features: {},
      },
      cacheTracker: tracker,
      currentModelKey: "google/gemini-3.5-flash",
      killSwitchMode: "auto",
      nowMs: t0 + 30_000,
    });
    assert.equal(coldDecision.stepDownTriggered, true);
    assert.equal(coldDecision.selectedModelKey, "google/gemini-3.5-flash-lite");
  });

  it("swaps HostedClassifierEngine without touching policy and fails safe to strong on timeout/error", async () => {
    const origKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-key";
    try {
      const okClassifier = new HostedClassifierEngine({
        provider: "google",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: '{"tier":"cheap","confidence":0.9,"reason":"simple doc edit"}' }] } }],
            }),
            { status: 200 },
          ),
      });
      const rec = await okClassifier.recommend(baseSignals());
      assert.equal(rec.engine, "classifier");
      assert.equal(rec.recommendedTier, "cheap");
      assert.equal(rec.classifierFallback, false);

      const failingClassifier = new HostedClassifierEngine({
        provider: "google",
        fetchImpl: async () => new Response("upstream error", { status: 503 }),
      });
      const fallback = await failingClassifier.recommend(baseSignals());
      assert.equal(fallback.recommendedTier, "strong"); // fails SAFE to strong!
      assert.equal(fallback.classifierFallback, true);
    } finally {
      if (origKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = origKey;
    }
  });

  it("enforces protected path floors inside Level 2 sub-task plans", () => {
    const safePlan = buildSubtaskPlan(
      { objective: "Summarize helper", files: ["utils/strings.py"] },
      policy,
      prices,
    );
    assert.equal(safePlan.floorEnforced, false);
    assert.equal(safePlan.modelKey, "openrouter/recursive/flint-v1.1:free");

    const protectedPlan = buildSubtaskPlan(
      { objective: "Check rounding bug", files: ["ledger/entries.py"] },
      policy,
      prices,
    );
    assert.equal(protectedPlan.floorEnforced, true);
    assert.equal(protectedPlan.modelKey, "google/gemini-3.5-flash");
  });

  it("supports kill switch, SignalTracker test failure tracking, receipt estimate disclaimer, and JSONL replay", async () => {
    const sigTracker = new SignalTracker();
    sigTracker.recordDecisionOutcome("cheap", false, 0.001);
    sigTracker.recordToolResult("edit", { path: "app/core.py" }, "ok", false);
    sigTracker.recordToolResult("bash", { command: "pytest tests/" }, "1 failed, AssertionError", true);
    const snap = sigTracker.snapshot({
      userPromptText: "Fix app/core.py",
      estimatedPrefixTokens: 4000,
      estimatedDeltaTokens: 400,
      previousHadThinkingBlocks: false,
    });
    assert.equal(snap.failingTestAfterCheapEdit, true);
    assert.equal(snap.consecutiveToolFailures, 1);

    // Kill switch off -> pinned A
    const offDecision = evaluatePolicyDecision({
      reason: "user",
      policy,
      prices,
      signals: snap,
      engineRecommendation: {
        engine: "rules",
        recommendedTier: "cheap",
        recommendedEffort: "off",
        confidence: 0.9,
        rationale: "test",
        features: {},
      },
      cacheTracker: new CacheTracker(),
      currentModelKey: "google/gemini-3.5-flash-lite",
      killSwitchMode: "off",
    });
    assert.equal(offDecision.killSwitchActive, true);
    assert.equal(offDecision.selectedModelKey, policy.pinned_a_baseline);

    // JSONL logging + receipt disclaimer + replay
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "copperline-log-"));
    const logFile = path.join(tmp, "decisions.jsonl");
    const logger = new DecisionLogger(logFile, "test-session");
    logger.append({
      recordType: "decision",
      timestamp: new Date().toISOString(),
      sessionId: "test-session",
      decisionId: "d1",
      level: "call",
      turnIndex: 0,
      reason: "user",
      engine: "rules",
      engineInputSummary: { promptPreview: "Fix typo in README.md" },
      engineOutput: { recommendedTier: "cheap", confidence: 0.8, rationale: "simple" },
      policyRule: "initial_rules_advice",
      selectedModel: "google/gemini-3.5-flash-lite",
      tier: "cheap",
      switched: false,
      stayVsSwitch: offDecision.stayVsSwitch,
      actualUsage: {
        providerFormat: "google_gemini",
        inputUncached: 2000,
        cacheRead: 0,
        cacheWrite: 0,
        output: 400,
        reasoningTokens: 0,
        totalInput: 2000,
        rawKeys: [],
      },
      actualRefUsd: 0.00036,
      actualBilledUsd: 0,
      latencyMs: 1200,
      outcome: "ok",
    });

    const receipt = logger.buildReceipt(policy, prices);
    assert.ok(receipt.estimateDisclaimer.includes("ESTIMATE ONLY"));
    assert.equal(receipt.totalActualBilledUsd, 0);
    assert.ok(receipt.estimatedPinnedAReferenceUsd > receipt.totalReferenceUsd);

    const replay = await replayDecisionTrace(logFile, policy, prices, new RulesDecisionEngine());
    assert.equal(replay.totalReplayed, 1);
  });
});
