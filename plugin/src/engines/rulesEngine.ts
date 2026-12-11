import type { DecisionEngine, EngineRecommendation, SessionSignals, Tier } from "../types.ts";

const COMPLEX_KEYWORDS =
  /\b(race condition|deadlock|concurrency|refactor|architecture|interface|compatibility|migration|backwards|regression|memory leak|type system|protocol|async|parser|ast|schema|security|authentication|signature|invariant)\b/gi;
const SIMPLE_KEYWORDS =
  /\b(typo|rename|docstring|comment|format|lint|readme|changelog|bump version|spelling|print|log message)\b/gi;
const TRACEBACK_PATTERN = /(Traceback|AssertionError|TypeError|AttributeError|KeyError|ImportError|Exception:|stack trace)/i;

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/**
 * Engine 1: Zero-LLM Feature-Based Logistic Router (`rules`).
 *
 * Inspired by TwinRouterBench (2026) and Pi's `jev-router`:
 * - Extracts fast, deterministic session & prompt features (< 1ms, $0 overhead)
 * - Computes logistic complexity probability P(complex)
 * - Emits ADVICE only (never enforces policy floors; policyEngine.ts does that).
 *
 * Notice how prompt phrases like "use the cheapest model" are deliberately NOT trusted
 * to reduce complexity below genuine code/error signals.
 */
export class RulesDecisionEngine implements DecisionEngine {
  readonly name = "rules" as const;

  async recommend(signals: SessionSignals): Promise<EngineRecommendation> {
    const prompt = signals.userPromptText ?? "";
    const promptTokensEst = Math.ceil(prompt.length / 4);
    const complexMatches = (prompt.match(COMPLEX_KEYWORDS) ?? []).length;
    const simpleMatches = (prompt.match(SIMPLE_KEYWORDS) ?? []).length;
    const hasTraceback = TRACEBACK_PATTERN.test(prompt);
    const hasCodeFence = prompt.includes("```") || prompt.includes("def ") || prompt.includes("class ");
    const multiFileCount = signals.touchedPaths.length;

    // Linear score -> sigmoid probability of needing strong/heavy reasoning
    let z = -0.35; // slight prior toward economy on trivial tasks
    z += Math.min(promptTokensEst / 600, 2.0) * 0.65;
    z += Math.min(complexMatches, 5) * 0.45;
    z -= Math.min(simpleMatches, 3) * 0.55;
    z += hasTraceback ? 0.65 : 0;
    z += hasCodeFence ? 0.35 : 0;
    z += multiFileCount >= 3 ? 0.55 : multiFileCount >= 1 ? 0.15 : 0;
    z += signals.consecutiveToolFailures * 0.75;
    z += signals.maxRepeatedSameFileEdits >= 2 ? 0.6 : 0;
    z += signals.stagnantTurns >= 2 ? 0.5 : 0;
    // Implementation phase after clean initial edit can safely lean slightly cheaper if no failures
    if (signals.editedThisTurn && signals.consecutiveToolFailures === 0 && !signals.failingTestAfterCheapEdit) {
      z -= 0.45;
    }

    const pComplex = sigmoid(z);
    let recommendedTier: Tier;
    let rationale: string;

    if (pComplex >= 0.88 && (signals.consecutiveToolFailures >= 2 || signals.stagnantTurns >= 3)) {
      recommendedTier = "heavy";
      rationale = `High complexity score (${pComplex.toFixed(2)}) with persistent failure/stagnation signals -> recommend heavy escalation.`;
    } else if (pComplex >= 0.52) {
      recommendedTier = "strong";
      rationale = `Complexity score ${pComplex.toFixed(2)} >= 0.52 (complexTerms=${complexMatches}, files=${multiFileCount}, traceback=${hasTraceback}) -> recommend strong.`;
    } else {
      recommendedTier = "cheap";
      rationale = `Complexity score ${pComplex.toFixed(2)} < 0.52 (simpleTerms=${simpleMatches}, promptTok=${promptTokensEst}, failures=${signals.consecutiveToolFailures}) -> recommend cheap.`;
    }

    return {
      engine: this.name,
      recommendedTier,
      confidence: Number(Math.abs(pComplex - 0.5) * 2).valueOf(),
      rationale,
      features: {
        promptTokensEst,
        complexMatches,
        simpleMatches,
        hasTraceback,
        hasCodeFence,
        multiFileCount,
        consecutiveToolFailures: signals.consecutiveToolFailures,
        maxRepeatedSameFileEdits: signals.maxRepeatedSameFileEdits,
        stagnantTurns: signals.stagnantTurns,
        editedThisTurn: signals.editedThisTurn,
        pComplex: Number(pComplex.toFixed(4)),
      },
    };
  }
}
