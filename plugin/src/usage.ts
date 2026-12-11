import type { NormalizedUsage } from "./types.ts";

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

/**
 * Multi-provider usage normalizer.
 *
 * Regression guard for Interim Scenario 2 (provider-usage-schema-drift):
 * Supports:
 *   1. Pi normalized Usage: { input, output, cacheRead, cacheWrite, totalTokens }
 *   2. OpenAI / OpenRouter raw usage: { prompt_tokens, completion_tokens,
 *        prompt_tokens_details: { cached_tokens, cache_write_tokens },
 *        completion_tokens_details: { reasoning_tokens } }
 *   3. Anthropic raw usage: { input_tokens, output_tokens,
 *        cache_read_input_tokens, cache_creation_input_tokens }
 *   4. Google Gemini raw usageMetadata: { promptTokenCount, cachedContentTokenCount,
 *        candidatesTokenCount, thoughtsTokenCount, promptTokensDetails: [...] }
 *
 * Emits an explicit `usageSchemaWarning` when the cache was expected warm above
 * `minCacheTokens` yet the provider payload omitted or zeroed cache-read fields.
 */
export function normalizeUsage(
  raw: unknown,
  opts?: { expectedWarm?: boolean; expectedPrefixTokens?: number; minCacheTokens?: number },
): NormalizedUsage {
  if (!raw || typeof raw !== "object") {
    return {
      providerFormat: "unknown",
      inputUncached: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      reasoningTokens: 0,
      totalInput: 0,
      usageSchemaWarning: "Missing or non-object usage payload",
      rawKeys: [],
    };
  }

  const u = raw as Record<string, unknown>;
  const rawKeys = Object.keys(u);

  let result: NormalizedUsage;

  // 1. Pi native normalized Usage object
  if ("input" in u || "cacheRead" in u || "cacheWrite" in u) {
    const inputUncached = num(u.input);
    const cacheRead = num(u.cacheRead);
    const cacheWrite = num(u.cacheWrite);
    const output = num(u.output);
    const reasoningTokens = num(u.reasoning ?? u.thoughts);
    result = {
      providerFormat: "pi",
      inputUncached,
      cacheRead,
      cacheWrite,
      output,
      reasoningTokens,
      totalInput: inputUncached + cacheRead + cacheWrite,
      rawKeys,
    };
  }
  // 2. OpenAI / OpenRouter chat completions usage
  else if ("prompt_tokens" in u || "completion_tokens" in u) {
    const promptTokens = num(u.prompt_tokens);
    const completionTokens = num(u.completion_tokens);
    const pDetails =
      u.prompt_tokens_details && typeof u.prompt_tokens_details === "object"
        ? (u.prompt_tokens_details as Record<string, unknown>)
        : {};
    const cDetails =
      u.completion_tokens_details && typeof u.completion_tokens_details === "object"
        ? (u.completion_tokens_details as Record<string, unknown>)
        : {};

    // Support both standard `cached_tokens` and drifted alias `cache_read_tokens`
    const cacheRead = num(pDetails.cached_tokens ?? pDetails.cache_read_tokens ?? u.cached_tokens);
    const cacheWrite = num(pDetails.cache_write_tokens ?? u.cache_write_tokens);
    const reasoningTokens = num(cDetails.reasoning_tokens);
    const inputUncached = Math.max(0, promptTokens - cacheRead - cacheWrite);

    result = {
      providerFormat: "openai_openrouter",
      inputUncached,
      cacheRead,
      cacheWrite,
      output: completionTokens,
      reasoningTokens,
      totalInput: promptTokens,
      rawKeys,
    };
  }
  // 3. Anthropic messages usage
  else if ("input_tokens" in u || "cache_read_input_tokens" in u || "cache_creation_input_tokens" in u) {
    const inputUncached = num(u.input_tokens);
    const cacheRead = num(u.cache_read_input_tokens);
    const cacheWrite = num(u.cache_creation_input_tokens);
    const output = num(u.output_tokens);
    result = {
      providerFormat: "anthropic",
      inputUncached,
      cacheRead,
      cacheWrite,
      output,
      reasoningTokens: 0,
      totalInput: inputUncached + cacheRead + cacheWrite,
      rawKeys,
    };
  }
  // 4. Google Gemini usageMetadata
  else if ("promptTokenCount" in u || "candidatesTokenCount" in u || "cachedContentTokenCount" in u) {
    const promptTotal = num(u.promptTokenCount);
    const cacheRead = num(u.cachedContentTokenCount);
    const candidates = num(u.candidatesTokenCount);
    const thoughts = num(u.thoughtsTokenCount);
    const inputUncached = Math.max(0, promptTotal - cacheRead);
    result = {
      providerFormat: "google_gemini",
      inputUncached,
      cacheRead,
      cacheWrite: 0,
      output: candidates + thoughts,
      reasoningTokens: thoughts,
      totalInput: promptTotal,
      rawKeys,
    };
  } else {
    result = {
      providerFormat: "unknown",
      inputUncached: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      reasoningTokens: 0,
      totalInput: 0,
      usageSchemaWarning: `Unrecognized usage schema keys: [${rawKeys.join(", ")}]`,
      rawKeys,
    };
  }

  // Detect phantom zero-cache / telemetry drift when cache was expected warm
  if (
    !result.usageSchemaWarning &&
    opts?.expectedWarm &&
    (opts.expectedPrefixTokens ?? 0) >= (opts.minCacheTokens ?? 1024) &&
    result.cacheRead === 0 &&
    result.totalInput >= (opts.minCacheTokens ?? 1024)
  ) {
    result.usageSchemaWarning =
      `Expected warm cache (>=${opts.minCacheTokens ?? 1024} tokens) but provider reported cacheRead=0 ` +
      `(format=${result.providerFormat}); verify cache retention or provider usage-field drift.`;
  }

  return result;
}
