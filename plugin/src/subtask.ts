import { computeActualCostUsd } from "./estimator.ts";
import { compareTiers, evaluateProtectedPathFloor } from "./signals.ts";
import { normalizeUsage } from "./usage.ts";
import type { NormalizedUsage, PriceTable, RoutingPolicy } from "./types.ts";

export interface SubtaskRequest {
  objective: string;
  files: string[];
  constraints?: string;
  expectedOutput?: string;
  contextExcerpt?: string;
}

export interface SubtaskPlan {
  modelKey: string;
  provider: string;
  modelId: string;
  floorEnforced: boolean;
  matchedProtectedPath?: string;
  specText: string;
  specTokens: number;
  truncated: boolean;
}

export interface SubtaskExecutionResult {
  plan: SubtaskPlan;
  outputText: string;
  usage: NormalizedUsage;
  refUsd: number;
  billedUsd: number;
  latencyMs: number;
}

/**
 * Level 2 Sub-task Planner:
 * Constructs a compact written specification (capped at `policy.subtask_routing.max_spec_tokens`)
 * and enforces protected-path floors so even isolated sub-tasks never leak protected paths onto economy tier.
 */
export function buildSubtaskPlan(
  req: SubtaskRequest,
  policy: RoutingPolicy,
  prices: PriceTable,
): SubtaskPlan {
  const pathsToCheck = [...req.files];
  const floorCheck = policy.subtask_routing.enforce_path_floors
    ? evaluateProtectedPathFloor(pathsToCheck, policy)
    : { minTier: "cheap" as const, matchedRule: undefined };

  const defaultModelKey = policy.subtask_default_model;
  const defaultTier = prices.models[defaultModelKey].tier;
  const floorEnforced = compareTiers(defaultTier, floorCheck.minTier) < 0;
  const modelKey = floorEnforced ? policy.tier_defaults[floorCheck.minTier] : defaultModelKey;
  const price = prices.models[modelKey];

  const rawSpec = [
    "### Sub-Task Specification (Isolated Fresh Context)",
    `Objective: ${req.objective}`,
    `Target files: ${req.files.length ? req.files.join(", ") : "(none)"}`,
    req.constraints ? `Constraints: ${req.constraints}` : "",
    req.expectedOutput ? `Expected output: ${req.expectedOutput}` : "",
    req.contextExcerpt ? `Relevant excerpt:\n${req.contextExcerpt}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const maxChars = policy.subtask_routing.max_spec_tokens * 4;
  const truncated = rawSpec.length > maxChars;
  const specText = truncated ? `${rawSpec.slice(0, maxChars)}\n\n[Truncated to policy max_spec_tokens]` : rawSpec;
  const specTokens = Math.ceil(specText.length / 4);

  return {
    modelKey,
    provider: price.provider,
    modelId: price.id,
    floorEnforced,
    matchedProtectedPath: floorCheck.matchedRule?.pattern,
    specText,
    specTokens,
    truncated,
  };
}

/**
 * Executes a Level 2 isolated sub-task directly against the selected provider endpoint
 * without sending the main conversation's warm prefix (fresh context, bounded spec).
 */
export async function executeSubtaskIsolated(
  plan: SubtaskPlan,
  prices: PriceTable,
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<SubtaskExecutionResult> {
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch;
  const price = prices.models[plan.modelKey];
  const t0 = Date.now();

  const systemMsg =
    "You are an isolated sub-task worker for Copperline Engineering. Solve ONLY the written specification concisely and accurately.";

  let outputText = "";
  let rawUsage: unknown = {};

  if (plan.provider === "google") {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error("GEMINI_API_KEY not set for Google sub-task execution");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(plan.modelId)}:generateContent?key=${encodeURIComponent(key)}`;
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: opts?.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemMsg }] },
        contents: [{ role: "user", parts: [{ text: plan.specText }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 2048 },
      }),
    });
    if (!resp.ok) throw new Error(`Google sub-task HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: unknown;
    };
    outputText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    rawUsage = data.usageMetadata ?? {};
  } else {
    const key = process.env.OPENROUTER_API_KEY;
    if (!key) throw new Error("OPENROUTER_API_KEY not set for OpenRouter sub-task execution");
    const resp = await fetchImpl("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      signal: opts?.signal,
      body: JSON.stringify({
        model: plan.modelId,
        messages: [
          { role: "system", content: systemMsg },
          { role: "user", content: plan.specText },
        ],
        temperature: 0.2,
        max_tokens: 2048,
      }),
    });
    if (!resp.ok) throw new Error(`OpenRouter sub-task HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: unknown;
    };
    outputText = data.choices?.[0]?.message?.content ?? "";
    rawUsage = data.usage ?? {};
  }

  const latencyMs = Date.now() - t0;
  const usage = normalizeUsage(rawUsage);
  const cost = computeActualCostUsd(usage, price);

  return {
    plan,
    outputText,
    usage,
    refUsd: cost.referenceUsd,
    billedUsd: cost.actualBilledUsd,
    latencyMs,
  };
}
