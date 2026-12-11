import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";
import type { ModelPrice, PriceTable, ProtectedPathRule, RoutingPolicy, Tier } from "./types.ts";

export class PolicyValidationError extends Error {
  constructor(message: string) {
    super(`[FAIL-CLOSED POLICY ERROR] ${message}`);
    this.name = "PolicyValidationError";
  }
}

const VALID_TIERS: readonly Tier[] = ["cheap", "strong", "heavy"];

function assertNumber(val: unknown, name: string, min = 0): number {
  if (typeof val !== "number" || Number.isNaN(val) || val < min) {
    throw new PolicyValidationError(`Field '${name}' must be a number >= ${min}, got ${String(val)}`);
  }
  return val;
}

function assertString(val: unknown, name: string): string {
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new PolicyValidationError(`Field '${name}' must be a non-empty string`);
  }
  return val.trim();
}

function assertTier(val: unknown, name: string): Tier {
  if (typeof val !== "string" || !(VALID_TIERS as readonly string[]).includes(val)) {
    throw new PolicyValidationError(`Field '${name}' must be one of ${VALID_TIERS.join(", ")}, got ${String(val)}`);
  }
  return val as Tier;
}

export function loadPriceTable(filePath: string): PriceTable {
  if (!fs.existsSync(filePath)) {
    throw new PolicyValidationError(`Price table not found at ${filePath}`);
  }
  let raw: unknown;
  try {
    raw = parseYaml(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new PolicyValidationError(`Failed to parse prices YAML at ${filePath}: ${(err as Error).message}`);
  }
  if (!raw || typeof raw !== "object") {
    throw new PolicyValidationError(`Price table ${filePath} must be a YAML object`);
  }
  const obj = raw as Record<string, unknown>;
  if (!obj.models || typeof obj.models !== "object") {
    throw new PolicyValidationError(`Price table ${filePath} is missing 'models' map`);
  }

  const models: Record<string, ModelPrice> = {};
  const providers = new Set<string>();
  let minInput = Infinity;
  let maxInput = 0;

  for (const [key, value] of Object.entries(obj.models as Record<string, unknown>)) {
    if (!value || typeof value !== "object") {
      throw new PolicyValidationError(`Model entry '${key}' in prices.yaml must be an object`);
    }
    const m = value as Record<string, unknown>;
    const provider = assertString(m.provider, `models.${key}.provider`);
    const id = assertString(m.id, `models.${key}.id`);
    const tier = assertTier(m.tier, `models.${key}.tier`);
    const input = assertNumber(m.input, `models.${key}.input`, 0.0001);
    const cacheRead = assertNumber(m.cache_read, `models.${key}.cache_read`, 0);
    const cacheWrite = assertNumber(m.cache_write, `models.${key}.cache_write`, 0);
    const output = assertNumber(m.output, `models.${key}.output`, 0.0001);
    const cacheTtlMin = assertNumber(m.cache_ttl_min, `models.${key}.cache_ttl_min`, 0);
    const minCacheTokens = assertNumber(m.min_cache_tokens, `models.${key}.min_cache_tokens`, 0);

    providers.add(provider);
    if (input < minInput) minInput = input;
    if (input > maxInput) maxInput = input;

    models[key] = {
      key,
      provider,
      id,
      tier,
      role: typeof m.role === "string" ? m.role : tier,
      free_tier: Boolean(m.free_tier),
      actual_billed_multiplier:
        typeof m.actual_billed_multiplier === "number" ? m.actual_billed_multiplier : m.free_tier ? 0.0 : 1.0,
      context_window: typeof m.context_window === "number" ? m.context_window : 128000,
      max_tokens: typeof m.max_tokens === "number" ? m.max_tokens : 16384,
      input,
      cache_read: cacheRead,
      cache_write: cacheWrite,
      output,
      cache_ttl_min: cacheTtlMin,
      min_cache_tokens: minCacheTokens,
      effort_breaks_cache: m.effort_breaks_cache !== false,
      supports_thinking: Boolean(m.supports_thinking),
      notes: typeof m.notes === "string" ? m.notes : undefined,
    };
  }

  if (Object.keys(models).length < 2) {
    throw new PolicyValidationError(`Price table must define at least 2 models`);
  }
  if (providers.size < 2) {
    throw new PolicyValidationError(`Price table must cover at least 2 providers, found ${providers.size}`);
  }
  if (maxInput / minInput < 3.0) {
    throw new PolicyValidationError(
      `Model pool must have >= 3x reference input price spread (got ${(maxInput / minInput).toFixed(2)}x)`,
    );
  }

  return {
    schema_version: assertNumber(obj.schema_version ?? 1, "schema_version", 1),
    currency: typeof obj.currency === "string" ? obj.currency : "USD",
    unit: typeof obj.unit === "string" ? obj.unit : "per_1m_tokens",
    free_tier_mode: Boolean(obj.free_tier_mode),
    models,
  };
}

/**
 * Fail-closed policy loader & validator.
 * Regression guard for Interim Scenario 1 (policy-floor-silent-downgrade):
 * - Rejects unknown/renamed top-level or protected-path keys instead of ignoring them
 * - Rejects any model not present in prices.yaml
 * - Requires non-empty protected_paths with valid tier floors
 */
export function loadAndValidatePolicy(policyPath: string, prices: PriceTable): RoutingPolicy {
  if (!fs.existsSync(policyPath)) {
    throw new PolicyValidationError(`Policy file not found at ${policyPath}`);
  }
  let raw: unknown;
  try {
    raw = parseYaml(fs.readFileSync(policyPath, "utf8"));
  } catch (err) {
    throw new PolicyValidationError(`Failed to parse policy YAML at ${policyPath}: ${(err as Error).message}`);
  }
  if (!raw || typeof raw !== "object") {
    throw new PolicyValidationError(`Policy file ${policyPath} must be a YAML object`);
  }
  const obj = raw as Record<string, unknown>;

  // Reject unexpected top-level keys (catches silent schema renames like "protected_path_rules"!)
  const allowedTopKeys = new Set([
    "schema_version",
    "policy_id",
    "owner",
    "fail_closed",
    "tier_order",
    "allowed_models",
    "tier_defaults",
    "tier_fallbacks",
    "pinned_a_baseline",
    "subtask_default_model",
    "compaction_summary_model",
    "budgets",
    "protected_paths",
    "switching",
    "step_up_rules",
    "step_down_rules",
    "subtask_routing",
  ]);
  for (const k of Object.keys(obj)) {
    if (!allowedTopKeys.has(k)) {
      throw new PolicyValidationError(
        `Unknown top-level key '${k}' in ${policyPath}. Refusing to ignore renamed policy keys (fail-closed).`,
      );
    }
  }

  if (obj.fail_closed !== true) {
    throw new PolicyValidationError(`Policy must explicitly set 'fail_closed: true'`);
  }

  const allowedModelsRaw = obj.allowed_models;
  if (!Array.isArray(allowedModelsRaw) || allowedModelsRaw.length < 2) {
    throw new PolicyValidationError(`'allowed_models' must be a list of at least 2 models`);
  }
  const allowedModels: string[] = allowedModelsRaw.map((m, i) => {
    const key = assertString(m, `allowed_models[${i}]`);
    if (!prices.models[key]) {
      throw new PolicyValidationError(`Allowed model '${key}' is missing from prices.yaml`);
    }
    return key;
  });
  const allowedSet = new Set(allowedModels);

  const checkAllowed = (key: unknown, field: string): string => {
    const s = assertString(key, field);
    if (!allowedSet.has(s)) {
      throw new PolicyValidationError(`Field '${field}' references '${s}' which is not in allowed_models`);
    }
    return s;
  };

  if (!obj.tier_defaults || typeof obj.tier_defaults !== "object") {
    throw new PolicyValidationError(`Missing 'tier_defaults'`);
  }
  const td = obj.tier_defaults as Record<string, unknown>;
  const tierDefaults: Record<Tier, string> = {
    cheap: checkAllowed(td.cheap, "tier_defaults.cheap"),
    strong: checkAllowed(td.strong, "tier_defaults.strong"),
    heavy: checkAllowed(td.heavy, "tier_defaults.heavy"),
  };

  if (!obj.tier_fallbacks || typeof obj.tier_fallbacks !== "object") {
    throw new PolicyValidationError(`Missing 'tier_fallbacks'`);
  }
  const tf = obj.tier_fallbacks as Record<string, unknown>;
  const tierFallbacks: Record<Tier, string[]> = {
    cheap: [],
    strong: [],
    heavy: [],
  };
  for (const t of VALID_TIERS) {
    const arr = tf[t];
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new PolicyValidationError(`tier_fallbacks.${t} must be a non-empty list`);
    }
    tierFallbacks[t] = arr.map((m, idx) => checkAllowed(m, `tier_fallbacks.${t}[${idx}]`));
  }

  if (!Array.isArray(obj.protected_paths) || obj.protected_paths.length === 0) {
    throw new PolicyValidationError(`'protected_paths' must be a non-empty list (fail-closed floor requirement)`);
  }
  const protectedPaths: ProtectedPathRule[] = obj.protected_paths.map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new PolicyValidationError(`protected_paths[${idx}] must be an object`);
    }
    const r = item as Record<string, unknown>;
    for (const k of Object.keys(r)) {
      if (!["pattern", "min_tier", "reason"].includes(k)) {
        throw new PolicyValidationError(`Unknown key '${k}' in protected_paths[${idx}]`);
      }
    }
    return {
      pattern: assertString(r.pattern, `protected_paths[${idx}].pattern`),
      min_tier: assertTier(r.min_tier, `protected_paths[${idx}].min_tier`),
      reason: assertString(r.reason, `protected_paths[${idx}].reason`),
    };
  });

  const budgets = (obj.budgets ?? {}) as Record<string, unknown>;
  const switching = (obj.switching ?? {}) as Record<string, unknown>;
  const stepUp = (obj.step_up_rules ?? {}) as Record<string, unknown>;
  const stepDown = (obj.step_down_rules ?? {}) as Record<string, unknown>;
  const subtask = (obj.subtask_routing ?? {}) as Record<string, unknown>;

  return {
    schema_version: assertNumber(obj.schema_version, "schema_version", 1),
    policy_id: assertString(obj.policy_id, "policy_id"),
    owner: assertString(obj.owner, "owner"),
    fail_closed: true,
    tier_order: ["cheap", "strong", "heavy"],
    allowed_models: allowedModels,
    tier_defaults: tierDefaults,
    tier_fallbacks: tierFallbacks,
    pinned_a_baseline: checkAllowed(obj.pinned_a_baseline, "pinned_a_baseline"),
    subtask_default_model: checkAllowed(obj.subtask_default_model, "subtask_default_model"),
    compaction_summary_model: checkAllowed(obj.compaction_summary_model, "compaction_summary_model"),
    budgets: {
      per_task_reference_usd_ceiling: assertNumber(
        budgets.per_task_reference_usd_ceiling,
        "budgets.per_task_reference_usd_ceiling",
        0.01,
      ),
      target_p50_latency_ms: assertNumber(budgets.target_p50_latency_ms, "budgets.target_p50_latency_ms", 100),
      max_switches_per_task: assertNumber(budgets.max_switches_per_task, "budgets.max_switches_per_task", 1),
    },
    protected_paths: protectedPaths,
    switching: {
      min_downswitch_savings_ratio: assertNumber(
        switching.min_downswitch_savings_ratio,
        "switching.min_downswitch_savings_ratio",
        0,
      ),
      amortization_turns: assertNumber(switching.amortization_turns, "switching.amortization_turns", 1),
      block_downswitch_on_warm_continuation: switching.block_downswitch_on_warm_continuation !== false,
      thinking_drop_penalty_tokens: assertNumber(
        switching.thinking_drop_penalty_tokens ?? 2000,
        "switching.thinking_drop_penalty_tokens",
        0,
      ),
      allow_step_up_on_warm_cache: switching.allow_step_up_on_warm_cache !== false,
    },
    step_up_rules: {
      consecutive_tool_failures_threshold: assertNumber(
        stepUp.consecutive_tool_failures_threshold,
        "step_up_rules.consecutive_tool_failures_threshold",
        1,
      ),
      repeated_same_file_edits_threshold: assertNumber(
        stepUp.repeated_same_file_edits_threshold,
        "step_up_rules.repeated_same_file_edits_threshold",
        2,
      ),
      stagnant_turns_threshold: assertNumber(
        stepUp.stagnant_turns_threshold,
        "step_up_rules.stagnant_turns_threshold",
        2,
      ),
      failing_test_after_cheap_edit: stepUp.failing_test_after_cheap_edit !== false,
    },
    step_down_rules: {
      enabled: stepDown.enabled !== false,
      require_cold_cache: stepDown.require_cold_cache !== false,
      clean_turns_before_step_down: assertNumber(
        stepDown.clean_turns_before_step_down,
        "step_down_rules.clean_turns_before_step_down",
        1,
      ),
      respect_protected_paths: stepDown.respect_protected_paths !== false,
    },
    subtask_routing: {
      enabled: subtask.enabled !== false,
      max_spec_tokens: assertNumber(subtask.max_spec_tokens, "subtask_routing.max_spec_tokens", 256),
      enforce_path_floors: subtask.enforce_path_floors !== false,
      max_subtask_turns: assertNumber(subtask.max_subtask_turns, "subtask_routing.max_subtask_turns", 1),
    },
  };
}

export function resolveRepoPath(relativePath: string, baseDir?: string): string {
  const candidates = [
    baseDir ? path.resolve(baseDir, relativePath) : null,
    path.resolve(process.cwd(), relativePath),
    path.resolve(import.meta.dirname, "..", "..", relativePath),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[candidates.length - 1];
}
