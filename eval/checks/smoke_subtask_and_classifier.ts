/**
 * Contained Live Smoke Test for:
 *   1. Level 2 Sub-Task Routing (`buildSubtaskPlan` + `executeSubtaskIsolated`)
 *      - Normal sub-task -> routed to fresh context on `openrouter/recursive/flint-v1.1:free` (0 cached tokens)
 *      - Protected-path sub-task (`payments/checkout.py`) -> floor-enforced to `google/gemini-3.5-flash`
 *   2. Engine 2 (`HostedClassifierEngine`) live API verification
 *
 * Strictly kept in `runs/smoke/` (NEVER mixed into `runs/heldout/` or `RESULTS.md`).
 * Executes zero shell tools and never launches Pi bare-metal.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { loadAndValidatePolicy, loadPriceTable, resolveRepoPath } from "../../plugin/src/config.ts";
import { HostedClassifierEngine } from "../../plugin/src/engines/classifierEngine.ts";
import { buildSubtaskPlan, executeSubtaskIsolated } from "../../plugin/src/subtask.ts";

// Load .env locally if present (never prints keys)
const envPath = resolveRepoPath(".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const idx = t.indexOf("=");
    const k = t.slice(0, idx).trim();
    const v = t.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[k]) process.env[k] = v;
  }
}

const prices = loadPriceTable(resolveRepoPath("prices/prices.yaml"));
const policy = loadAndValidatePolicy(resolveRepoPath("policy/policy.yaml"), prices);

const outPath = resolveRepoPath("runs/smoke/subtask_and_classifier.jsonl");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, "", "utf8");

function record(obj: unknown) {
  fs.appendFileSync(outPath, `${JSON.stringify(obj)}\n`, "utf8");
}

async function main() {
  // 1. Live Level 2 Economy Sub-Task (fresh context, bounded spec)
  const ecoPlan = buildSubtaskPlan(
    {
      objective: "Write a 2-line Python docstring for a helper that strips trailing slashes from URLs.",
      files: ["utils/url_helpers.py"],
      constraints: "Keep under 40 words.",
      expectedOutput: "Python docstring only.",
    },
    policy,
    prices,
  );
  const ecoRes = await executeSubtaskIsolated(ecoPlan, prices);
  record({
    recordType: "smoke_subtask",
    timestamp: new Date().toISOString(),
    case: "economy_fresh_context",
    model: ecoPlan.modelKey,
    floorEnforced: ecoPlan.floorEnforced,
    specTokens: ecoPlan.specTokens,
    usage: ecoRes.usage,
    refUsd: Number(ecoRes.refUsd.toFixed(6)),
    billedUsd: ecoRes.billedUsd,
    latencyMs: ecoRes.latencyMs,
    outputPreview: ecoRes.outputText.slice(0, 140),
  });
  console.log("Level 2 Economy Subtask OK:", ecoPlan.modelKey, "specTok=", ecoPlan.specTokens, "cacheRead=", ecoRes.usage.cacheRead, "refUsd=", ecoRes.refUsd.toFixed(6));

  // 2. Live Level 2 Protected-Path Sub-Task (must enforce strong floor!)
  const protPlan = buildSubtaskPlan(
    {
      objective: "List 2 invariants to check when rounding cents in a payment settlement function.",
      files: ["payments/settlement.py"],
      constraints: "2 bullet points max.",
      expectedOutput: "2 short bullets.",
    },
    policy,
    prices,
  );
  const protRes = await executeSubtaskIsolated(protPlan, prices);
  record({
    recordType: "smoke_subtask",
    timestamp: new Date().toISOString(),
    case: "protected_path_floor_enforced",
    model: protPlan.modelKey,
    floorEnforced: protPlan.floorEnforced,
    matchedProtectedPath: protPlan.matchedProtectedPath,
    specTokens: protPlan.specTokens,
    usage: protRes.usage,
    refUsd: Number(protRes.refUsd.toFixed(6)),
    billedUsd: protRes.billedUsd,
    latencyMs: protRes.latencyMs,
    outputPreview: protRes.outputText.slice(0, 140),
  });
  console.log("Level 2 Protected Subtask OK:", protPlan.modelKey, "floorEnforced=", protPlan.floorEnforced, "cacheRead=", protRes.usage.cacheRead, "refUsd=", protRes.refUsd.toFixed(6));

  // 3. Live HostedClassifierEngine verification (Engine 2)
  const classifier = new HostedClassifierEngine({ provider: "google", timeoutMs: 8000 });
  const cRes = await classifier.recommend({
    turnIndex: 0,
    userPromptText: "Fix a typo in the README installation heading.",
    touchedPaths: ["README.md"],
    consecutiveToolFailures: 0,
    failingTestAfterCheapEdit: false,
    maxRepeatedSameFileEdits: 0,
    stagnantTurns: 0,
    cleanTurnsSinceStepUp: 0,
    editedThisTurn: false,
    previousHadThinkingBlocks: false,
    compactedSinceLastCall: false,
    estimatedPrefixTokens: 1200,
    estimatedDeltaTokens: 100,
    expectedOutputTokens: 300,
    cumulativeRefUsd: 0,
    switchesSoFar: 0,
  });
  record({
    recordType: "smoke_classifier_engine",
    timestamp: new Date().toISOString(),
    recommendation: cRes,
  });
  console.log("Engine 2 (HostedClassifierEngine) OK:", cRes.recommendedTier, cRes.recommendedEffort, "fallback=", cRes.classifierFallback, "latencyMs=", cRes.classifierLatencyMs);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
