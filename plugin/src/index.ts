/**
 * Copperline Cache-Aware, Policy-Governed Model Routing Plugin for Pi 1.8.0
 *
 * Registers virtual model `copperline/auto` (Level 1 per-call routing) and tool
 * `delegate_subtask` (Level 2 isolated fresh-context sub-task routing).
 *
 * Usage:
 *   pi -e ./plugin/src/index.ts --model copperline/auto
 *
 * Environment variables:
 *   COPPERLINE_ENGINE=rules|classifier        (default: rules)
 *   COPPERLINE_POLICY_PATH=/path/policy.yaml  (default: <repo>/policy/policy.yaml)
 *   COPPERLINE_PRICES_PATH=/path/prices.yaml  (default: <repo>/prices/prices.yaml)
 *   COPPERLINE_DECISIONS_LOG=/path/decisions.jsonl
 *   COPPERLINE_PIN_MODEL=provider/model       (optional kill-switch pin at startup)
 */

import * as crypto from "node:crypto";
import * as path from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadAndValidatePolicy, loadPriceTable, resolveRepoPath } from "./config.ts";
import { HostedClassifierEngine } from "./engines/classifierEngine.ts";
import { RulesDecisionEngine } from "./engines/rulesEngine.ts";
import { CacheTracker, computeActualCostUsd } from "./estimator.ts";
import { DecisionLogger } from "./logger.ts";
import { evaluatePolicyDecision } from "./policyEngine.ts";
import { estimateTokensFromMessages, SignalTracker } from "./signals.ts";
import { buildSubtaskPlan, executeSubtaskIsolated } from "./subtask.ts";
import type { DecisionEngine, EngineName, KillSwitchMode, RouterState } from "./types.ts";
import { normalizeUsage } from "./usage.ts";

function extractLastUserText(messages: readonly Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") {
      if (typeof m.content === "string") return m.content;
      return m.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n");
    }
  }
  return "";
}

function hasThinkingBlocks(message: Message | undefined): boolean {
  if (!message || message.role !== "assistant" || !Array.isArray(message.content)) return false;
  return message.content.some((part) => part.type === "thinking");
}

function computePrefixHash(payload: unknown): string {
  try {
    const s = JSON.stringify(payload);
    // Hash first 4KB of serialized request to detect unexpected prefix drift without storing prompt text
    return crypto.createHash("sha256").update(s.slice(0, 4096)).digest("hex").slice(0, 12);
  } catch {
    return "unhashable";
  }
}

export default function copperlineRouterExtension(pi: ExtensionAPI): void {
  // CLI flags so engineers and Harbor runners can swap engines/policies without editing code
  pi.registerFlag("route-engine", {
    description: "Decision engine: rules | classifier",
    type: "string",
    default: process.env.COPPERLINE_ENGINE || "rules",
  });
  pi.registerFlag("route-policy", {
    description: "Path to policy.yaml",
    type: "string",
    default: process.env.COPPERLINE_POLICY_PATH || "",
  });
  pi.registerFlag("route-prices", {
    description: "Path to prices.yaml",
    type: "string",
    default: process.env.COPPERLINE_PRICES_PATH || "",
  });
  pi.registerFlag("route-log", {
    description: "Path to JSONL decision trace output",
    type: "string",
    default: process.env.COPPERLINE_DECISIONS_LOG || "",
  });
  pi.registerFlag("route-pin", {
    description: "Optional kill-switch model pin (provider/id)",
    type: "string",
    default: process.env.COPPERLINE_PIN_MODEL || "",
  });

  // Fail-closed startup loading of prices & policy (Interim Scenario 1 regression guard)
  const pricesPath = resolveRepoPath(
    (pi.getFlag("route-prices") as string) || process.env.COPPERLINE_PRICES_PATH || "prices/prices.yaml",
  );
  const policyPath = resolveRepoPath(
    (pi.getFlag("route-policy") as string) || process.env.COPPERLINE_POLICY_PATH || "policy/policy.yaml",
  );
  const prices = loadPriceTable(pricesPath);
  const policy = loadAndValidatePolicy(policyPath, prices);

  const engines: Record<EngineName, DecisionEngine> = {
    rules: new RulesDecisionEngine(),
    classifier: new HostedClassifierEngine(),
  };

  let activeEngineName: EngineName =
    ((pi.getFlag("route-engine") as string) || process.env.COPPERLINE_ENGINE) === "classifier"
      ? "classifier"
      : "rules";

  const initialPin = ((pi.getFlag("route-pin") as string) || process.env.COPPERLINE_PIN_MODEL || "").trim();
  let killSwitchMode: KillSwitchMode = initialPin ? "pin" : "auto";
  let pinnedModelKey: string | null = initialPin || null;

  const cacheTracker = new CacheTracker();
  const signalTracker = new SignalTracker();
  const sessionId = `pi-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

  let logger: DecisionLogger | null = null;
  let pendingDecision:
    | {
        decisionId: string;
        modelKey: string;
        estimatedRefUsd: number;
        expectedWarm: boolean;
        expectedPrefixTokens: number;
        startedAtMs: number;
        httpStatus?: number;
        prefixHash?: string;
      }
    | null = null;

  const ensureLogger = (cwd: string): DecisionLogger => {
    if (logger) return logger;
    const configured = ((pi.getFlag("route-log") as string) || process.env.COPPERLINE_DECISIONS_LOG || "").trim();
    const targetPath = configured
      ? path.resolve(configured)
      : path.join(cwd, ".pi", "copperline-decisions.jsonl");
    logger = new DecisionLogger(targetPath, sessionId);
    return logger;
  };

  // Explicit startup proof in Harbor traces & session logs
  pi.on("session_start", (event, ctx) => {
    const log = ensureLogger(ctx.cwd);
    if (event.reason === "new" || event.reason === "startup") {
      signalTracker.resetForNewSession();
    }
    log.append({
      recordType: "plugin_loaded",
      timestamp: new Date().toISOString(),
      sessionId,
      meta: {
        plugin: "copperline-pi-router@1.0.0",
        piTargetVersion: "1.8.0",
        policyId: policy.policy_id,
        policyPath,
        pricesPath,
        activeEngine: activeEngineName,
        killSwitchMode,
        pinnedModelKey,
        allowedModels: policy.allowed_models,
        reason: event.reason,
      },
    });
    if (ctx.hasUI) {
      ctx.ui.setStatus("copperline-route", `route:${activeEngineName} (${killSwitchMode})`);
    }
  });

  // READ-ONLY observation of outbound request payload (Requirement 5: NEVER mutate prefix bytes!)
  pi.on("before_provider_request", (event) => {
    if (pendingDecision) {
      pendingDecision.prefixHash = computePrefixHash(event.payload);
    }
    // Returning undefined guarantees Pi sends the original payload completely untouched.
    return undefined;
  });

  // Capture provider HTTP status for latency and retry diagnostics
  pi.on("after_provider_response", (event) => {
    if (pendingDecision) {
      pendingDecision.httpStatus = event.status;
    }
  });

  // Reconcile actual provider token usage against pre-switch estimate after every assistant response
  pi.on("message_end", (event, ctx) => {
    const msg = event.message as Message & { usage?: unknown; provider?: string; model?: string; stopReason?: string };
    if (msg.role !== "assistant" || !pendingDecision) return;

    const currentPending = pendingDecision;
    pendingDecision = null;
    const price = prices.models[currentPending.modelKey];
    if (!price) return;

    const usage = normalizeUsage(msg.usage, {
      expectedWarm: currentPending.expectedWarm,
      expectedPrefixTokens: currentPending.expectedPrefixTokens,
      minCacheTokens: price.min_cache_tokens,
    });
    const actualCost = computeActualCostUsd(usage, price);
    const estimateErrorRefUsd = Number((actualCost.referenceUsd - currentPending.estimatedRefUsd).toFixed(6));
    const latencyMs = Math.max(0, Date.now() - currentPending.startedAtMs);
    const ok = msg.stopReason !== "error" && msg.stopReason !== "aborted";

    if (ok) {
      const effectivePrefix = Math.max(usage.totalInput, currentPending.expectedPrefixTokens);
      cacheTracker.recordCall(currentPending.modelKey, effectivePrefix, hasThinkingBlocks(msg));
    }
    signalTracker.recordDecisionOutcome(price.tier, false, actualCost.referenceUsd);
    signalTracker.clearCompactionFlag();

    const log = ensureLogger(ctx.cwd);
    log.finalizeLatestDecision(currentPending.decisionId, {
      actualUsage: usage,
      actualRefUsd: Number(actualCost.referenceUsd.toFixed(6)),
      actualBilledUsd: Number(actualCost.actualBilledUsd.toFixed(6)),
      estimateErrorRefUsd,
      latencyMs,
      httpStatus: currentPending.httpStatus ?? (ok ? 200 : 500),
      prefixHash: currentPending.prefixHash,
      outcome: ok ? "ok" : "error",
    });

    if (usage.usageSchemaWarning && ctx.hasUI) {
      ctx.ui.notify(`[copperline-router] Usage telemetry notice: ${usage.usageSchemaWarning}`, "warning");
    }
  });

  // Capture live tool execution signals (failed bash/test runs, repeated edits, touched paths)
  const toolArgsByCallId = new Map<string, Record<string, unknown>>();
  pi.on("tool_execution_start", (event) => {
    if (event.args && typeof event.args === "object") {
      toolArgsByCallId.set(event.toolCallId, event.args as Record<string, unknown>);
    }
  });
  pi.on("tool_execution_end", (event) => {
    const args = toolArgsByCallId.get(event.toolCallId);
    toolArgsByCallId.delete(event.toolCallId);
    const text =
      typeof event.result === "string"
        ? event.result
        : JSON.stringify(event.result ?? "").slice(0, 6000);
    signalTracker.recordToolResult(event.toolName, args, text, event.isError);
  });

  pi.on("turn_end", (event) => {
    const msg = event.message as { stopReason?: string } | undefined;
    const hadError = msg?.stopReason === "error" || event.toolResults.some((t) => t.isError);
    signalTracker.onTurnEnd(hadError);
  });

  // Requirement 5: Compaction rewrites the prompt prefix -> reset all warm model caches to cold
  pi.on("session_compact", (event, ctx) => {
    cacheTracker.markCompacted();
    signalTracker.recordCompaction();
    const log = ensureLogger(ctx.cwd);
    log.append({
      recordType: "compaction",
      timestamp: new Date().toISOString(),
      sessionId,
      meta: {
        reason: event.reason,
        willRetry: event.willRetry,
        action: "cache_tracker_reset_to_cold",
      },
    });
  });

  // End-of-task receipt on agent settle & shutdown
  const emitReceipt = (ctx: ExtensionContext, trigger: string) => {
    const log = ensureLogger(ctx.cwd);
    const receipt = log.buildReceipt(policy, prices);
    if (receipt.totalCalls === 0 && receipt.subtaskCalls === 0) return;
    log.append({
      recordType: "receipt",
      timestamp: new Date().toISOString(),
      sessionId,
      receipt,
      meta: { trigger },
    });
    if (ctx.hasUI) {
      ctx.ui.notify(log.formatReceiptText(receipt), "info");
    }
  };
  pi.on("agent_settled", (_event, ctx) => emitReceipt(ctx, "agent_settled"));
  pi.on("session_shutdown", (_event, ctx) => emitReceipt(ctx, "session_shutdown"));

  // Level 1: Per-call virtual model `copperline/auto`
  pi.registerVirtualModel<RouterState>({
    provider: "copperline",
    id: "auto",
    name: "Copperline Auto Router (Cache-Aware)",
    thinkingLevels: ["off", "low", "medium", "high"],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    async route(request: ModelRouteRequest<RouterState>, ctx: ExtensionContext): Promise<ModelRoute<RouterState>> {
      const log = ensureLogger(ctx.cwd);
      const nowMs = Date.now();
      const userPromptText = extractLastUserText(request.messages);
      const { prefixTokens, deltaTokens } = estimateTokensFromMessages(request.messages);

      const prevMsg = [...request.messages].reverse().find((m) => m.role === "assistant");
      const signals = signalTracker.snapshot({
        userPromptText,
        estimatedPrefixTokens: prefixTokens,
        estimatedDeltaTokens: deltaTokens,
        expectedOutputTokens: 800,
        previousHadThinkingBlocks: hasThinkingBlocks(prevMsg),
      });

      // Discover which allowed models actually exist in Pi's runtime registry (Scenario 3 guard)
      const availableModelKeys = new Set<string>();
      for (const key of policy.allowed_models) {
        const p = prices.models[key];
        if (p && ctx.modelRegistry.find(p.provider, p.id)) {
          availableModelKeys.add(key);
        }
      }

      const currentModelKey =
        request.state?.currentModelKey ??
        (request.previous ? `${request.previous.model.provider}/${request.previous.model.id}` : null);
      const failedModelKey = request.failed
        ? `${request.failed.model.provider}/${request.failed.model.id}`
        : null;

      // Call the active swappable decision engine for ADVICE
      const engine = engines[activeEngineName];
      const advice = await engine.recommend(signals, request.signal);

      // Policy arbiter enforces floors, ceilings, step-up/down, and cache-aware stayVsSwitch
      const decision = evaluatePolicyDecision({
        reason: request.reason,
        policy,
        prices,
        signals,
        engineRecommendation: advice,
        cacheTracker,
        currentModelKey: currentModelKey && prices.models[currentModelKey] ? currentModelKey : null,
        availableModelKeys: availableModelKeys.size > 0 ? availableModelKeys : undefined,
        failedModelKey,
        killSwitchMode,
        pinnedModelKey,
        nowMs,
      });

      const selectedPrice = prices.models[decision.selectedModelKey];
      const physicalModel = ctx.modelRegistry.find(selectedPrice.provider, selectedPrice.id);
      if (!physicalModel) {
        throw new Error(
          `Copperline router selected '${decision.selectedModelKey}', which is not configured in Pi's modelRegistry. Ensure models/models.json and provider API keys are loaded.`,
        );
      }

      if (decision.stepUpTriggered) {
        signalTracker.recordStepUp();
      }
      if (decision.switched) {
        signalTracker.recordDecisionOutcome(decision.tier, true, 0);
      }

      const decisionId = `dec-${signals.turnIndex}-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
      const estimatedNextCallRefUsd = decision.switched
        ? decision.stayVsSwitch.switchNextCallUsd
        : decision.stayVsSwitch.stayNextCallUsd;

      pendingDecision = {
        decisionId,
        modelKey: decision.selectedModelKey,
        estimatedRefUsd: estimatedNextCallRefUsd,
        expectedWarm: !decision.switched && decision.stayVsSwitch.cacheWarm,
        expectedPrefixTokens: prefixTokens,
        startedAtMs: nowMs,
      };

      log.append({
        recordType: "decision",
        timestamp: new Date(nowMs).toISOString(),
        sessionId,
        decisionId,
        level: "call",
        turnIndex: signals.turnIndex,
        reason: request.reason,
        engine: engine.name,
        engineInputSummary: {
          ...advice.features,
          promptPreview: userPromptText.slice(0, 240),
        },
        engineOutput: {
          recommendedTier: advice.recommendedTier,
          recommendedModel: advice.recommendedModel,
          recommendedEffort: advice.recommendedEffort,
          confidence: advice.confidence,
          rationale: advice.rationale,
          classifierLatencyMs: advice.classifierLatencyMs,
          classifierFallback: advice.classifierFallback,
        },
        policyRule: decision.policyRule,
        requiredMinTier: decision.requiredMinTier,
        floorEnforced: decision.floorEnforced,
        selectedModel: decision.selectedModelKey,
        previousModel: currentModelKey,
        tier: decision.tier,
        thinkingLevel: decision.thinkingLevel,
        switched: decision.switched,
        stayVsSwitch: decision.stayVsSwitch,
        estimatedNextCallRefUsd: Number(estimatedNextCallRefUsd.toFixed(6)),
        outcome: "pending",
        explanation: decision.explanation,
        meta: {
          touchedPaths: signals.touchedPaths.slice(0, 20),
          failingTestAfterCheapEdit: signals.failingTestAfterCheapEdit,
          cleanTurnsSinceStepUp: signals.cleanTurnsSinceStepUp,
          previousHadThinkingBlocks: signals.previousHadThinkingBlocks,
          compactedSinceLastCall: signals.compactedSinceLastCall,
        },
      });

      if (ctx.hasUI) {
        ctx.ui.setStatus(
          "copperline-route",
          `route:${decision.tier}(${selectedPrice.id}) | ${decision.policyRule} | stay=$${decision.stayVsSwitch.stayNextCallUsd.toFixed(4)} vs sw=$${decision.stayVsSwitch.switchNextCallUsd.toFixed(4)}`,
        );
      }

      const nextState: RouterState = {
        phase: decision.stepUpTriggered ? "recovery" : signals.editedThisTurn ? "implementation" : "planning",
        currentModelKey: decision.selectedModelKey,
        currentTier: decision.tier,
        switchesCount: (request.state?.switchesCount ?? 0) + (decision.switched ? 1 : 0),
        steppedUpAtTurn: decision.stepUpTriggered ? signals.turnIndex : (request.state?.steppedUpAtTurn ?? null),
        cleanTurnsSinceStepUp: signals.cleanTurnsSinceStepUp,
        lastEngine: activeEngineName,
      };

      return {
        model: physicalModel,
        thinkingLevel: decision.thinkingLevel,
        state: nextState,
      };
    },
  });

  // Level 2: Isolated fresh-context sub-task delegation tool
  pi.registerTool({
    name: "delegate_subtask",
    label: "Delegate Sub-task (Level 2 Router)",
    description:
      "Delegate a bounded, self-contained coding sub-task (e.g., summarize a file, inspect a helper, draft test cases) to a fresh context window on an economy model without invalidating the main session's warm prompt cache. Protected paths automatically enforce strong tier.",
    promptSnippet:
      "Use `delegate_subtask` for bounded side questions or boilerplate generation so the main session keeps its warm prompt cache.",
    parameters: Type.Object({
      objective: Type.String({ description: "Clear 1-3 sentence objective for the sub-task." }),
      files: Type.Array(Type.String(), { description: "Relative file paths involved (checked against protected path floors)." }),
      constraints: Type.Optional(Type.String({ description: "Optional constraints or invariants." })),
      expected_output: Type.Optional(Type.String({ description: "Format of the expected answer." })),
      context_excerpt: Type.Optional(Type.String({ description: "Compact code snippet (kept under policy max_spec_tokens)." })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (!policy.subtask_routing.enabled) {
        return {
          content: [{ type: "text", text: "Level 2 sub-task routing is disabled by policy/policy.yaml." }],
          details: { disabled: true },
        };
      }

      const plan = buildSubtaskPlan(
        {
          objective: params.objective,
          files: params.files,
          constraints: params.constraints,
          expectedOutput: params.expected_output,
          contextExcerpt: params.context_excerpt,
        },
        policy,
        prices,
      );

      const res = await executeSubtaskIsolated(plan, prices, { signal });
      const log = ensureLogger(ctx.cwd);

      // Report usage into Pi's session accounting without polluting the main LLM prompt
      pi.appendUsage({
        kind: "subtask",
        provider: plan.provider,
        model: plan.modelId,
        note: `Level 2 subtask (${plan.specTokens} spec tokens)`,
        usage: {
          input: res.usage.inputUncached,
          output: res.usage.output,
          cacheRead: res.usage.cacheRead,
          cacheWrite: res.usage.cacheWrite,
          totalTokens: res.usage.totalInput + res.usage.output,
          cost: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            total: res.refUsd,
          },
        },
      });

      log.append({
        recordType: "subtask",
        timestamp: new Date().toISOString(),
        sessionId,
        level: "subtask",
        selectedModel: plan.modelKey,
        policyRule: plan.floorEnforced ? "subtask_protected_path_floor" : "subtask_economy_worker",
        floorEnforced: plan.floorEnforced,
        actualUsage: res.usage,
        actualRefUsd: Number(res.refUsd.toFixed(6)),
        actualBilledUsd: Number(res.billedUsd.toFixed(6)),
        latencyMs: res.latencyMs,
        outcome: "ok",
        subtask: {
          objective: params.objective.slice(0, 240),
          files: params.files,
          specTokens: plan.specTokens,
          model: plan.modelKey,
          floorEnforced: plan.floorEnforced,
          refUsd: Number(res.refUsd.toFixed(6)),
          billedUsd: Number(res.billedUsd.toFixed(6)),
        },
      });

      const header =
        `[subtask model=${plan.modelKey} | spec_tokens=${plan.specTokens}${plan.truncated ? " (truncated)" : ""} ` +
        `| floor_enforced=${plan.floorEnforced} | ref_cost=$${res.refUsd.toFixed(5)} | billed=$${res.billedUsd.toFixed(2)} | ${res.latencyMs}ms]\n\n`;

      return {
        content: [{ type: "text", text: `${header}${res.outputText}` }],
        details: {
          model: plan.modelKey,
          specTokens: plan.specTokens,
          floorEnforced: plan.floorEnforced,
          refUsd: res.refUsd,
          billedUsd: res.billedUsd,
          latencyMs: res.latencyMs,
        },
      };
    },
  });

  // Requirement 7: `/route` visibility command & one-command kill switch
  pi.registerCommand("route", {
    description:
      "Inspect routing decisions or control kill switch: /route [status|last N|receipt|off|auto|pin <provider/id>|engine <rules|classifier>]",
    async handler(args, ctx) {
      const log = ensureLogger(ctx.cwd);
      const parts = args.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || "status").toLowerCase();

      if (sub === "off") {
        killSwitchMode = "off";
        pinnedModelKey = null;
        if (ctx.hasUI) ctx.ui.setStatus("copperline-route", `route:OFF (pinned ${policy.pinned_a_baseline})`);
        ctx.ui.notify(
          `Kill switch activated (/route off): all subsequent calls pinned to Strong baseline ${policy.pinned_a_baseline}. Run '/route auto' to re-enable.`,
          "warning",
        );
        return;
      }

      if (sub === "auto" || sub === "on") {
        killSwitchMode = "auto";
        pinnedModelKey = null;
        if (ctx.hasUI) ctx.ui.setStatus("copperline-route", `route:${activeEngineName} (auto)`);
        ctx.ui.notify(`Dynamic policy-governed routing re-enabled (engine=${activeEngineName}).`, "info");
        return;
      }

      if (sub === "pin") {
        const target = parts[1];
        if (!target || !policy.allowed_models.includes(target)) {
          ctx.ui.notify(
            `Usage: /route pin <model>. Allowed models:\n- ${policy.allowed_models.join("\n- ")}`,
            "error",
          );
          return;
        }
        killSwitchMode = "pin";
        pinnedModelKey = target;
        if (ctx.hasUI) ctx.ui.setStatus("copperline-route", `route:PIN (${target})`);
        ctx.ui.notify(`Kill switch active: pinned all calls to ${target}. Run '/route auto' to restore routing.`, "warning");
        return;
      }

      if (sub === "engine") {
        const nextEngine = parts[1] as EngineName | undefined;
        if (nextEngine !== "rules" && nextEngine !== "classifier") {
          ctx.ui.notify(`Usage: /route engine <rules|classifier> (current: ${activeEngineName})`, "error");
          return;
        }
        activeEngineName = nextEngine;
        if (ctx.hasUI) ctx.ui.setStatus("copperline-route", `route:${activeEngineName} (${killSwitchMode})`);
        ctx.ui.notify(
          `Swapped decision engine to '${activeEngineName}' without modifying policy (${policy.policy_id}).`,
          "info",
        );
        return;
      }

      if (sub === "receipt") {
        const receipt = log.buildReceipt(policy, prices);
        ctx.ui.notify(log.formatReceiptText(receipt), "info");
        return;
      }

      const limit = sub === "last" && parts[1] ? Math.max(1, Number.parseInt(parts[1], 10) || 5) : 5;
      const header = [
        `Copperline Router Status: mode=${killSwitchMode}${pinnedModelKey ? ` (${pinnedModelKey})` : ""} | engine=${activeEngineName} | policy=${policy.policy_id}`,
        `Decision trace log: ${log.getLogPath()}`,
        "",
        log.formatPlainEnglishHistory(limit),
      ].join("\n");
      ctx.ui.notify(header, "info");
    },
  });
}
