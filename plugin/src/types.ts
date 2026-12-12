export type Tier = "cheap" | "strong" | "heavy";

export type EngineName = "rules" | "classifier";

export type RouteReason = "user" | "continuation" | "retry" | "direct";

export type KillSwitchMode = "auto" | "off" | "pin";

export interface ModelPrice {
  key: string; // e.g. "google/gemini-3.5-flash"
  provider: string;
  id: string;
  tier: Tier;
  role: string;
  free_tier: boolean;
  actual_billed_multiplier: number;
  context_window: number;
  max_tokens: number;
  input: number; // USD per 1M tokens
  cache_read: number; // USD per 1M tokens
  cache_write: number; // USD per 1M tokens
  output: number; // USD per 1M tokens
  cache_ttl_min: number;
  min_cache_tokens: number;
  effort_breaks_cache: boolean;
  supports_thinking: boolean;
  notes?: string;
}

export interface PriceTable {
  schema_version: number;
  currency: string;
  unit: string;
  free_tier_mode: boolean;
  models: Record<string, ModelPrice>;
}

export interface ProtectedPathRule {
  pattern: string;
  min_tier: Tier;
  reason: string;
}

export interface RoutingPolicy {
  schema_version: number;
  policy_id: string;
  owner: string;
  fail_closed: boolean;
  tier_order: Tier[];
  allowed_models: string[];
  tier_defaults: Record<Tier, string>;
  tier_fallbacks: Record<Tier, string[]>;
  pinned_a_baseline: string;
  subtask_default_model: string;
  compaction_summary_model: string;
  budgets: {
    per_task_reference_usd_ceiling: number;
    target_p50_latency_ms: number;
    max_switches_per_task: number;
  };
  protected_paths: ProtectedPathRule[];
  switching: {
    min_downswitch_savings_ratio: number;
    amortization_turns: number;
    block_downswitch_on_warm_continuation: boolean;
    thinking_drop_penalty_tokens: number;
    allow_step_up_on_warm_cache: boolean;
  };
  step_up_rules: {
    consecutive_tool_failures_threshold: number;
    repeated_same_file_edits_threshold: number;
    stagnant_turns_threshold: number;
    failing_test_after_cheap_edit: boolean;
  };
  step_down_rules: {
    enabled: boolean;
    require_cold_cache: boolean;
    clean_turns_before_step_down: number;
    respect_protected_paths: boolean;
  };
  subtask_routing: {
    enabled: boolean;
    max_spec_tokens: number;
    enforce_path_floors: boolean;
    max_subtask_turns: number;
  };
}

export interface SessionSignals {
  turnIndex: number;
  userPromptText: string;
  touchedPaths: string[];
  consecutiveToolFailures: number;
  failingTestAfterCheapEdit: boolean;
  maxRepeatedSameFileEdits: number;
  mostEditedFile?: string;
  stagnantTurns: number;
  cleanTurnsSinceStepUp: number;
  editedThisTurn: boolean;
  previousHadThinkingBlocks: boolean;
  compactedSinceLastCall: boolean;
  estimatedPrefixTokens: number;
  estimatedDeltaTokens: number;
  expectedOutputTokens: number;
  cumulativeRefUsd: number;
  switchesSoFar: number;
  lastModelTier?: Tier;
}

export type ThinkingEffort = "off" | "low" | "medium" | "high";

export interface EngineRecommendation {
  engine: EngineName;
  recommendedTier: Tier;
  recommendedModel?: string;
  recommendedEffort: ThinkingEffort;
  confidence: number; // 0..1
  rationale: string;
  features: Record<string, number | string | boolean>;
  classifierLatencyMs?: number;
  classifierFallback?: boolean;
}

export interface DecisionEngine {
  readonly name: EngineName;
  recommend(signals: SessionSignals, signal?: AbortSignal): Promise<EngineRecommendation>;
}

export interface StayVsSwitchEstimate {
  currentModelKey: string | null;
  candidateModelKey: string;
  cacheWarm: boolean;
  cacheAgeSec: number | null;
  prefixTokens: number;
  deltaTokens: number;
  expectedOutputTokens: number;
  thinkingDropPenaltyTokens: number;
  stayNextCallUsd: number;
  switchNextCallUsd: number;
  staySubsequentWarmTurnUsd: number;
  switchSubsequentWarmTurnUsd: number;
  upfrontSwitchPenaltyUsd: number;
  perTurnWarmSavingsUsd: number;
  /** Exact total turns (including the switch turn) required for switching to break even; null if never cheaper per warm turn. */
  breakEvenTurns: number | null;
  stayAmortizedUsd: number;
  switchAmortizedUsd: number;
  amortizationTurns: number;
  savingsRatioAmortized: number;
  recommendation: "stay" | "switch" | "initial";
}

export interface NormalizedUsage {
  providerFormat: "pi" | "openai_openrouter" | "anthropic" | "google_gemini" | "unknown";
  inputUncached: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoningTokens: number;
  totalInput: number;
  usageSchemaWarning?: string;
  rawKeys: string[];
}

export interface RouteDecisionResult {
  selectedModelKey: string;
  tier: Tier;
  thinkingLevel: "off" | "low" | "medium" | "high";
  policyRule: string;
  explanation: string;
  engineRecommendation: EngineRecommendation;
  stayVsSwitch: StayVsSwitchEstimate;
  requiredMinTier: Tier;
  matchedProtectedPath?: ProtectedPathRule;
  floorEnforced: boolean;
  stepUpTriggered: boolean;
  stepDownTriggered: boolean;
  switched: boolean;
  budgetCeilingHit: boolean;
  killSwitchActive: boolean;
}

export interface RouterState {
  phase: "planning" | "implementation" | "recovery";
  currentModelKey: string;
  currentTier: Tier;
  switchesCount: number;
  steppedUpAtTurn: number | null;
  cleanTurnsSinceStepUp: number;
  lastEngine: EngineName;
}

export interface DecisionRecord {
  recordType: "decision" | "subtask" | "compaction" | "plugin_loaded" | "receipt";
  timestamp: string;
  sessionId: string;
  decisionId?: string;
  level?: "call" | "subtask";
  turnIndex?: number;
  reason?: RouteReason;
  engine?: EngineName;
  engineInputSummary?: Record<string, number | string | boolean>;
  engineOutput?: {
    recommendedTier: Tier;
    recommendedModel?: string;
    recommendedEffort?: ThinkingEffort;
    confidence: number;
    rationale: string;
    classifierLatencyMs?: number;
    classifierFallback?: boolean;
  };
  policyRule?: string;
  requiredMinTier?: Tier;
  floorEnforced?: boolean;
  selectedModel?: string;
  previousModel?: string | null;
  tier?: Tier;
  thinkingLevel?: string;
  switched?: boolean;
  stayVsSwitch?: StayVsSwitchEstimate;
  estimatedNextCallRefUsd?: number;
  actualUsage?: NormalizedUsage;
  actualRefUsd?: number;
  actualBilledUsd?: number;
  estimateErrorRefUsd?: number;
  latencyMs?: number;
  httpStatus?: number;
  prefixHash?: string;
  outcome?: "ok" | "error" | "retried" | "pending";
  explanation?: string;
  subtask?: {
    objective: string;
    files: string[];
    specTokens: number;
    model: string;
    floorEnforced: boolean;
    refUsd: number;
    billedUsd: number;
  };
  receipt?: TaskReceipt;
  meta?: Record<string, unknown>;
}

export interface TaskReceipt {
  sessionId: string;
  generatedAt: string;
  totalCalls: number;
  subtaskCalls: number;
  switches: number;
  compactions: number;
  modelCallCounts: Record<string, number>;
  tokens: {
    inputUncached: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    reasoning: number;
  };
  cacheHitRate: number;
  medianLatencyMs: number;
  totalReferenceUsd: number;
  totalActualBilledUsd: number;
  pinnedABaselineModel: string;
  estimatedPinnedAReferenceUsd: number;
  estimatedSavingsRefUsd: number;
  estimatedSavingsPct: number;
  estimateDisclaimer: string;
}
