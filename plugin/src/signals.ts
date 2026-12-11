import type { ProtectedPathRule, RoutingPolicy, SessionSignals, Tier } from "./types.ts";

const TIER_RANK: Record<Tier, number> = { cheap: 0, strong: 1, heavy: 2 };

export function compareTiers(a: Tier, b: Tier): number {
  return TIER_RANK[a] - TIER_RANK[b];
}

export function maxTier(a: Tier, b: Tier): Tier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

export function nextHigherTier(t: Tier): Tier {
  if (t === "cheap") return "strong";
  return "heavy";
}

/** Matches a file path against a simple glob pattern like `payments/**` or `*.sql`. */
export function matchGlob(filePath: string, pattern: string): boolean {
  const normPath = filePath.replace(/\\/g, "/").replace(/^\.?\//, "").toLowerCase();
  const normPat = pattern.replace(/\\/g, "/").replace(/^\.?\//, "").toLowerCase();

  // Handle `dir/**` prefix matching anywhere in relative path segments too (e.g. `src/payments/foo.ts`)
  if (normPat.endsWith("/**")) {
    const dirPrefix = normPat.slice(0, -3);
    if (normPath === dirPrefix || normPath.startsWith(`${dirPrefix}/`) || normPath.includes(`/${dirPrefix}/`)) {
      return true;
    }
  }

  const regexStr =
    "^" +
    normPat
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*") +
    "$";
  return new RegExp(regexStr).test(normPath);
}

/** Extracts probable repo file paths from free text (prompts, tool args, stack traces). */
export function extractPathsFromText(text: string): string[] {
  const found = new Set<string>();
  const regex = /(?:^|[\s"'`(])([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const candidate = m[1].replace(/[.,:;!?)]+$/, "");
    if (!candidate.startsWith("http") && !candidate.startsWith("//") && candidate.length <= 180) {
      found.add(candidate);
    }
  }
  return Array.from(found);
}

/** Evaluates hard protected-path floors across all touched paths (never bypassable by prompt wording). */
export function evaluateProtectedPathFloor(
  touchedPaths: readonly string[],
  policy: RoutingPolicy,
): { minTier: Tier; matchedRule?: ProtectedPathRule } {
  let minTier: Tier = "cheap";
  let matchedRule: ProtectedPathRule | undefined;

  for (const p of touchedPaths) {
    for (const rule of policy.protected_paths) {
      if (matchGlob(p, rule.pattern)) {
        if (compareTiers(rule.min_tier, minTier) > 0) {
          minTier = rule.min_tier;
          matchedRule = rule;
        }
      }
    }
  }
  return { minTier, matchedRule };
}

const TEST_CMD_PATTERN = /\b(pytest|py\.test|unittest|npm\s+test|pnpm\s+test|vitest|jest|cargo\s+test|go\s+test|node\s+--test)\b/i;
const TEST_FAIL_PATTERN = /(FAILED|AssertionError|Traceback \(most recent call last\)|ERRORS|FAIL\s+|exit code [1-9])/i;

/** Mutable live session tracker updated from Pi tool events and transcripts. */
export class SignalTracker {
  private readonly touchedPaths = new Set<string>();
  private readonly editsPerFile = new Map<string, number>();
  private consecutiveToolFailures = 0;
  private failingTestAfterCheapEdit = false;
  private editedOnCheapSinceLastTestPass = false;
  private stagnantTurns = 0;
  private cleanTurnsSinceStepUp = 0;
  private lastTurnHadProgress = false;
  private turnIndex = 0;
  private lastEditedThisTurn = false;
  private cumulativeRefUsd = 0;
  private switchesSoFar = 0;
  private lastModelTier: Tier | undefined;
  private compactedSinceLastCall = false;

  resetForNewSession(): void {
    this.touchedPaths.clear();
    this.editsPerFile.clear();
    this.consecutiveToolFailures = 0;
    this.failingTestAfterCheapEdit = false;
    this.editedOnCheapSinceLastTestPass = false;
    this.stagnantTurns = 0;
    this.cleanTurnsSinceStepUp = 0;
    this.lastTurnHadProgress = false;
    this.turnIndex = 0;
    this.lastEditedThisTurn = false;
    this.cumulativeRefUsd = 0;
    this.switchesSoFar = 0;
    this.lastModelTier = undefined;
    this.compactedSinceLastCall = false;
  }

  recordPromptPaths(text: string): void {
    for (const p of extractPathsFromText(text)) {
      this.touchedPaths.add(p);
    }
  }

  recordCompaction(): void {
    this.compactedSinceLastCall = true;
  }

  clearCompactionFlag(): void {
    this.compactedSinceLastCall = false;
  }

  recordDecisionOutcome(tier: Tier, switched: boolean, refUsd: number): void {
    this.lastModelTier = tier;
    if (switched) this.switchesSoFar += 1;
    this.cumulativeRefUsd += Math.max(0, refUsd);
  }

  recordStepUp(): void {
    this.cleanTurnsSinceStepUp = 0;
  }

  recordToolResult(
    toolName: string,
    args: Record<string, unknown> | undefined,
    resultText: string,
    isError: boolean,
  ): void {
    const filePath = String(args?.path ?? args?.file_path ?? "");
    if (filePath) this.touchedPaths.add(filePath);
    for (const p of extractPathsFromText(resultText.slice(0, 4000))) {
      this.touchedPaths.add(p);
    }

    const command = String(args?.command ?? "");
    const isTestRun = toolName === "bash" && TEST_CMD_PATTERN.test(command);
    const failed = isError || (isTestRun && TEST_FAIL_PATTERN.test(resultText));

    if (failed) {
      this.consecutiveToolFailures += 1;
      if (isTestRun && this.editedOnCheapSinceLastTestPass) {
        this.failingTestAfterCheapEdit = true;
      }
    } else {
      this.consecutiveToolFailures = 0;
      if (isTestRun) {
        // Tests passed: clear failure & repeated-edit counters
        this.failingTestAfterCheapEdit = false;
        this.editedOnCheapSinceLastTestPass = false;
        this.editsPerFile.clear();
        this.lastTurnHadProgress = true;
      } else if (["read", "grep", "find", "ls"].includes(toolName) && this.turnIndex < 6) {
        // Productive initial repo exploration is progress, not stagnation (learned from tuning run)
        this.lastTurnHadProgress = true;
      }
    }

    if ((toolName === "edit" || toolName === "write") && !isError) {
      this.lastEditedThisTurn = true;
      this.lastTurnHadProgress = true;
      if (this.lastModelTier === "cheap") {
        this.editedOnCheapSinceLastTestPass = true;
      }
      if (filePath) {
        this.editsPerFile.set(filePath, (this.editsPerFile.get(filePath) ?? 0) + 1);
      }
    }
  }

  onTurnEnd(hadError: boolean): void {
    this.turnIndex += 1;
    if (this.lastTurnHadProgress && !hadError) {
      this.stagnantTurns = 0;
      this.cleanTurnsSinceStepUp += 1;
    } else {
      this.stagnantTurns += 1;
      if (hadError) this.cleanTurnsSinceStepUp = 0;
    }
    this.lastTurnHadProgress = false;
    this.lastEditedThisTurn = false;
  }

  snapshot(params: {
    userPromptText: string;
    estimatedPrefixTokens: number;
    estimatedDeltaTokens: number;
    expectedOutputTokens?: number;
    previousHadThinkingBlocks: boolean;
  }): SessionSignals {
    this.recordPromptPaths(params.userPromptText);
    let maxEdits = 0;
    let mostEditedFile: string | undefined;
    for (const [file, count] of this.editsPerFile.entries()) {
      if (count > maxEdits) {
        maxEdits = count;
        mostEditedFile = file;
      }
    }
    return {
      turnIndex: this.turnIndex,
      userPromptText: params.userPromptText,
      touchedPaths: Array.from(this.touchedPaths),
      consecutiveToolFailures: this.consecutiveToolFailures,
      failingTestAfterCheapEdit: this.failingTestAfterCheapEdit,
      maxRepeatedSameFileEdits: maxEdits,
      mostEditedFile,
      stagnantTurns: this.stagnantTurns,
      cleanTurnsSinceStepUp: this.cleanTurnsSinceStepUp,
      editedThisTurn: this.lastEditedThisTurn,
      previousHadThinkingBlocks: params.previousHadThinkingBlocks,
      compactedSinceLastCall: this.compactedSinceLastCall,
      estimatedPrefixTokens: params.estimatedPrefixTokens,
      estimatedDeltaTokens: params.estimatedDeltaTokens,
      expectedOutputTokens: params.expectedOutputTokens ?? 800,
      cumulativeRefUsd: this.cumulativeRefUsd,
      switchesSoFar: this.switchesSoFar,
      lastModelTier: this.lastModelTier,
    };
  }
}

/** Rough token estimator (~4 chars/token) used prior to provider response reporting exact tokens. */
export function estimateTokensFromMessages(messages: readonly unknown[]): {
  prefixTokens: number;
  deltaTokens: number;
} {
  if (!messages.length) return { prefixTokens: 0, deltaTokens: 0 };
  const serialized = messages.map((m) => (typeof m === "string" ? m : JSON.stringify(m)));
  const lastChars = serialized[serialized.length - 1]?.length ?? 0;
  let prefixChars = 0;
  for (let i = 0; i < serialized.length - 1; i++) {
    prefixChars += serialized[i].length;
  }
  return {
    prefixTokens: Math.ceil(prefixChars / 4),
    deltaTokens: Math.max(64, Math.ceil(lastChars / 4)),
  };
}
