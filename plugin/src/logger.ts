import * as fs from "node:fs";
import * as path from "node:path";
import { CacheTracker, tokensToUsd } from "./estimator.ts";
import { evaluatePolicyDecision } from "./policyEngine.ts";
import type {
  DecisionEngine,
  DecisionRecord,
  PriceTable,
  RoutingPolicy,
  SessionSignals,
  TaskReceipt,
} from "./types.ts";

export class DecisionLogger {
  private readonly records: DecisionRecord[] = [];
  private readonly logPath: string;
  readonly sessionId: string;

  constructor(logPath: string, sessionId: string) {
    this.logPath = logPath;
    this.sessionId = sessionId;
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
  }

  getLogPath(): string {
    return this.logPath;
  }

  getRecords(): readonly DecisionRecord[] {
    return this.records;
  }

  append(record: DecisionRecord): void {
    this.records.push(record);
    fs.appendFileSync(this.logPath, `${JSON.stringify(record)}\n`, "utf8");
  }

  /** Updates the latest pending decision record in memory and writes an enriched completion record to JSONL. */
  finalizeLatestDecision(
    decisionId: string,
    patch: Partial<
      Pick<
        DecisionRecord,
        "actualUsage" | "actualRefUsd" | "actualBilledUsd" | "estimateErrorRefUsd" | "latencyMs" | "httpStatus" | "outcome" | "prefixHash"
      >
    >,
  ): void {
    for (let i = this.records.length - 1; i >= 0; i--) {
      if (this.records[i].decisionId === decisionId) {
        Object.assign(this.records[i], patch);
        fs.appendFileSync(
          this.logPath,
          `${JSON.stringify({ ...this.records[i], recordType: "decision", meta: { ...(this.records[i].meta ?? {}), finalized: true } })}\n`,
          "utf8",
        );
        return;
      }
    }
  }

  /** Builds the end-of-task receipt with an EXPLICITLY LABELED estimate of Pinned-A baseline cost. */
  buildReceipt(policy: RoutingPolicy, prices: PriceTable): TaskReceipt {
    const decisionMap = new Map<string, DecisionRecord>();
    let subtaskCalls = 0;
    let compactions = 0;
    const latencies: number[] = [];

    const modelCallCounts: Record<string, number> = {};
    let inputUncached = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let output = 0;
    let reasoning = 0;
    let totalRefUsd = 0;
    let totalBilledUsd = 0;
    let switches = 0;

    for (const r of this.records) {
      if (r.recordType === "compaction") compactions += 1;
      if (r.recordType === "subtask" && r.subtask) {
        subtaskCalls += 1;
        modelCallCounts[r.subtask.model] = (modelCallCounts[r.subtask.model] ?? 0) + 1;
        totalRefUsd += r.subtask.refUsd;
        totalBilledUsd += r.subtask.billedUsd;
        if (r.actualUsage) {
          inputUncached += r.actualUsage.inputUncached;
          cacheRead += r.actualUsage.cacheRead;
          cacheWrite += r.actualUsage.cacheWrite;
          output += r.actualUsage.output;
          reasoning += r.actualUsage.reasoningTokens;
        }
      }
      if (r.recordType === "decision" && r.decisionId) {
        decisionMap.set(r.decisionId, r);
      }
    }

    for (const d of decisionMap.values()) {
      if (d.selectedModel) {
        modelCallCounts[d.selectedModel] = (modelCallCounts[d.selectedModel] ?? 0) + 1;
      }
      if (d.switched) switches += 1;
      if (typeof d.latencyMs === "number" && d.latencyMs > 0) latencies.push(d.latencyMs);
      if (d.actualUsage) {
        inputUncached += d.actualUsage.inputUncached;
        cacheRead += d.actualUsage.cacheRead;
        cacheWrite += d.actualUsage.cacheWrite;
        output += d.actualUsage.output;
        reasoning += d.actualUsage.reasoningTokens;
      }
      if (typeof d.actualRefUsd === "number") totalRefUsd += d.actualRefUsd;
      if (typeof d.actualBilledUsd === "number") totalBilledUsd += d.actualBilledUsd;
    }

    const totalInput = inputUncached + cacheRead + cacheWrite;
    const cacheHitRate = totalInput > 0 ? cacheRead / totalInput : 0;

    latencies.sort((a, b) => a - b);
    const medianLatencyMs =
      latencies.length === 0
        ? 0
        : latencies.length % 2 === 1
          ? latencies[(latencies.length - 1) / 2]
          : (latencies[latencies.length / 2 - 1] + latencies[latencies.length / 2]) / 2;

    // Counterfactual Pinned-A ESTIMATE: prices the observed tokens at pinned_a_baseline rates.
    const pinnedA = prices.models[policy.pinned_a_baseline];
    const estimatedPinnedAReferenceUsd =
      tokensToUsd(inputUncached, pinnedA.input) +
      tokensToUsd(cacheRead, pinnedA.cache_read) +
      tokensToUsd(cacheWrite, pinnedA.cache_write) +
      tokensToUsd(output, pinnedA.output);

    const estimatedSavingsRefUsd = estimatedPinnedAReferenceUsd - totalRefUsd;
    const estimatedSavingsPct =
      estimatedPinnedAReferenceUsd > 0 ? (estimatedSavingsRefUsd / estimatedPinnedAReferenceUsd) * 100 : 0;

    return {
      sessionId: this.sessionId,
      generatedAt: new Date().toISOString(),
      totalCalls: decisionMap.size,
      subtaskCalls,
      switches,
      compactions,
      modelCallCounts,
      tokens: { inputUncached, cacheRead, cacheWrite, output, reasoning },
      cacheHitRate: Number(cacheHitRate.toFixed(4)),
      medianLatencyMs: Math.round(medianLatencyMs),
      totalReferenceUsd: Number(totalRefUsd.toFixed(6)),
      totalActualBilledUsd: Number(totalBilledUsd.toFixed(6)),
      pinnedABaselineModel: policy.pinned_a_baseline,
      estimatedPinnedAReferenceUsd: Number(estimatedPinnedAReferenceUsd.toFixed(6)),
      estimatedSavingsRefUsd: Number(estimatedSavingsRefUsd.toFixed(6)),
      estimatedSavingsPct: Number(estimatedSavingsPct.toFixed(2)),
      estimateDisclaimer:
        "ESTIMATE ONLY: Pinned-A cost is a counterfactual estimate pricing this session's observed token mix at pinned-A rates (a real pinned-A run may take different turns and cache hits). Free-tier actual billed cash is $0.00.",
    };
  }

  formatPlainEnglishHistory(limit = 5): string {
    const decisions = this.records.filter((r) => r.recordType === "decision");
    // Deduplicate by decisionId keeping latest finalized version
    const dedup = new Map<string, DecisionRecord>();
    for (const d of decisions) {
      if (d.decisionId) dedup.set(d.decisionId, d);
    }
    const recent = Array.from(dedup.values()).slice(-limit);
    if (recent.length === 0) return "No routing decisions recorded in this session yet.";

    const lines = [`Latest ${recent.length} routing decision(s):`];
    for (const d of recent) {
      const est = d.stayVsSwitch;
      const cacheStr = est?.cacheWarm ? `warm (${est.cacheAgeSec ?? 0}s)` : "cold";
      const actualStr =
        typeof d.actualRefUsd === "number"
          ? `actual_ref=$${d.actualRefUsd.toFixed(5)} (err=${((d.estimateErrorRefUsd ?? 0) >= 0 ? "+" : "")}$${(d.estimateErrorRefUsd ?? 0).toFixed(5)})`
          : "pending";
      lines.push(
        `• Turn ${d.turnIndex ?? "?"} [${d.reason ?? "?"}] -> ${d.selectedModel} (${d.tier}, rule=${d.policyRule})` +
          `\n  Engine (${d.engine}): recommended ${d.engineOutput?.recommendedTier} — ${d.engineOutput?.rationale}` +
          `\n  Cache: ${cacheStr} | stay=$${(est?.stayNextCallUsd ?? 0).toFixed(5)} vs switch=$${(est?.switchNextCallUsd ?? 0).toFixed(5)} | ${actualStr}` +
          `\n  Why: ${d.explanation}`,
      );
    }
    return lines.join("\n");
  }

  formatReceiptText(receipt: TaskReceipt): string {
    const mix = Object.entries(receipt.modelCallCounts)
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");
    return [
      "=== Copperline Router End-of-Task Receipt ===",
      `Session: ${receipt.sessionId}`,
      `Calls: ${receipt.totalCalls} main + ${receipt.subtaskCalls} subtask | Switches: ${receipt.switches} | Compactions: ${receipt.compactions}`,
      `Model mix: ${mix || "none"}`,
      `Tokens: in_uncached=${receipt.tokens.inputUncached}, cache_read=${receipt.tokens.cacheRead}, cache_write=${receipt.tokens.cacheWrite}, out=${receipt.tokens.output}`,
      `Cache hit rate: ${(receipt.cacheHitRate * 100).toFixed(1)}% | Median latency: ${receipt.medianLatencyMs} ms`,
      `Reference list-price cost: $${receipt.totalReferenceUsd.toFixed(5)} | Actual billed (free tier): $${receipt.totalActualBilledUsd.toFixed(2)}`,
      `Estimated Pinned-A (${receipt.pinnedABaselineModel}) reference cost [ESTIMATE]: $${receipt.estimatedPinnedAReferenceUsd.toFixed(5)} (est. delta: ${receipt.estimatedSavingsPct >= 0 ? "-" : "+"}${Math.abs(receipt.estimatedSavingsPct).toFixed(1)}%)`,
      `Note: ${receipt.estimateDisclaimer}`,
    ].join("\n");
  }
}

export interface ReplaySummary {
  totalReplayed: number;
  changedDecisions: number;
  replayedDecisions: Array<{
    decisionId: string;
    originalModel: string;
    replayedModel: string;
    originalRule: string;
    replayedRule: string;
  }>;
}

/**
 * Replays a recorded JSONL decision trace against a (potentially swapped) engine or modified policy
 * so engineers can audit counterfactual policy/engine changes offline.
 */
export async function replayDecisionTrace(
  jsonlPath: string,
  policy: RoutingPolicy,
  prices: PriceTable,
  engine: DecisionEngine,
): Promise<ReplaySummary> {
  const lines = fs
    .readFileSync(jsonlPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Deduplicate decision records by decisionId
  const seen = new Map<string, DecisionRecord>();
  for (const line of lines) {
    const parsed = JSON.parse(line) as DecisionRecord;
    if (parsed.recordType === "decision" && parsed.decisionId) {
      seen.set(parsed.decisionId, parsed);
    }
  }

  const cacheTracker = new CacheTracker();
  let currentModelKey: string | null = null;
  let switchesSoFar = 0;
  let cumulativeRefUsd = 0;
  const replayedDecisions: ReplaySummary["replayedDecisions"] = [];
  let changedDecisions = 0;

  for (const rec of seen.values()) {
    const f = rec.engineInputSummary ?? {};
    const signals: SessionSignals = {
      turnIndex: rec.turnIndex ?? 0,
      userPromptText: String(f.promptPreview ?? ""),
      touchedPaths: Array.isArray(rec.meta?.touchedPaths) ? (rec.meta?.touchedPaths as string[]) : [],
      consecutiveToolFailures: Number(f.consecutiveToolFailures ?? 0),
      failingTestAfterCheapEdit: Boolean(rec.meta?.failingTestAfterCheapEdit ?? false),
      maxRepeatedSameFileEdits: Number(f.maxRepeatedSameFileEdits ?? 0),
      stagnantTurns: Number(f.stagnantTurns ?? 0),
      cleanTurnsSinceStepUp: Number(rec.meta?.cleanTurnsSinceStepUp ?? 0),
      editedThisTurn: Boolean(f.editedThisTurn ?? false),
      previousHadThinkingBlocks: Boolean(rec.meta?.previousHadThinkingBlocks ?? false),
      compactedSinceLastCall: Boolean(rec.meta?.compactedSinceLastCall ?? false),
      estimatedPrefixTokens: rec.stayVsSwitch?.prefixTokens ?? 1500,
      estimatedDeltaTokens: rec.stayVsSwitch?.deltaTokens ?? 300,
      expectedOutputTokens: rec.stayVsSwitch?.expectedOutputTokens ?? 800,
      cumulativeRefUsd,
      switchesSoFar,
      lastModelTier: currentModelKey ? prices.models[currentModelKey]?.tier : undefined,
    };

    const advice = await engine.recommend(signals);
    const decision = evaluatePolicyDecision({
      reason: rec.reason ?? "user",
      policy,
      prices,
      signals,
      engineRecommendation: advice,
      cacheTracker,
      currentModelKey,
      killSwitchMode: "auto",
      nowMs: Date.parse(rec.timestamp) || Date.now(),
    });

    if (decision.switched) switchesSoFar += 1;
    cumulativeRefUsd += decision.stayVsSwitch.switchNextCallUsd;
    currentModelKey = decision.selectedModelKey;
    cacheTracker.recordCall(
      decision.selectedModelKey,
      signals.estimatedPrefixTokens + signals.estimatedDeltaTokens,
      prices.models[decision.selectedModelKey].supports_thinking,
      Date.parse(rec.timestamp) || Date.now(),
    );

    const changed = decision.selectedModelKey !== rec.selectedModel;
    if (changed) changedDecisions += 1;
    replayedDecisions.push({
      decisionId: rec.decisionId ?? "unknown",
      originalModel: rec.selectedModel ?? "unknown",
      replayedModel: decision.selectedModelKey,
      originalRule: rec.policyRule ?? "unknown",
      replayedRule: decision.policyRule,
    });
  }

  return {
    totalReplayed: replayedDecisions.length,
    changedDecisions,
    replayedDecisions,
  };
}
