import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { loadAndValidatePolicy, loadPriceTable, resolveRepoPath } from "../src/config.ts";
import { HostedClassifierEngine } from "../src/engines/classifierEngine.ts";
import { RulesDecisionEngine } from "../src/engines/rulesEngine.ts";
import { replayDecisionTrace } from "../src/logger.ts";
import type { DecisionRecord } from "../src/types.ts";

const prices = loadPriceTable(resolveRepoPath("prices/prices.yaml"));
const policy = loadAndValidatePolicy(resolveRepoPath("policy/policy.yaml"), prices);
const heldoutBestDir = resolveRepoPath("runs/heldout/Best");

describe("Real Committed Harbor Trace Audit: Prefix Integrity & Offline Engine-Swap Replay", () => {
  it("verifies plugin_loaded proof and prefix-hash stability on consecutive warm continuations across all 5 held-out Best traces", () => {
    const tasks = fs
      .readdirSync(heldoutBestDir)
      .filter((name) => fs.existsSync(path.join(heldoutBestDir, name, "copperline-decisions.jsonl")));

    assert.equal(tasks.length, 5, "All 5 held-out Best tasks must have copperline-decisions.jsonl");

    let totalDecisions = 0;
    let consecutiveSameModelPairs = 0;
    let stablePrefixPairs = 0;

    for (const task of tasks) {
      const file = path.join(heldoutBestDir, task, "copperline-decisions.jsonl");
      const rows = fs
        .readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => JSON.parse(l) as DecisionRecord);

      assert.ok(
        rows.some((r) => r.recordType === "plugin_loaded"),
        `${task}: missing plugin_loaded proof record`,
      );

      // Deduplicate finalized decisions in chronological order
      const byId = new Map<string, DecisionRecord>();
      for (const r of rows) {
        if (r.recordType === "decision" && r.decisionId) {
          byId.set(r.decisionId, r);
        }
      }
      const finalized = Array.from(byId.values()).filter((d) => d.prefixHash);
      totalDecisions += finalized.length;

      for (let i = 1; i < finalized.length; i++) {
        const prev = finalized[i - 1];
        const curr = finalized[i];
        // Once prefix exceeds 3,000 tokens (filling the 4KB `contents` prefix-hash window on Gemini
        // payloads), appending new turns must NEVER alter the first 4KB of the serialized request.
        if (
          prev.selectedModel === curr.selectedModel &&
          curr.reason === "continuation" &&
          (prev.stayVsSwitch?.prefixTokens ?? 0) >= 3000
        ) {
          consecutiveSameModelPairs += 1;
          if (prev.prefixHash === curr.prefixHash) {
            stablePrefixPairs += 1;
          }
        }
      }
    }

    assert.ok(totalDecisions >= 40, `Expected >= 40 real decisions, found ${totalDecisions}`);
    assert.ok(consecutiveSameModelPairs >= 20, "Expected consecutive same-model continuations");
    const stabilityRate = stablePrefixPairs / consecutiveSameModelPairs;
    assert.equal(
      stabilityRate,
      1.0,
      `Expected 100% prefix-hash stability once prefix > 4KB window, got ${(stabilityRate * 100).toFixed(1)}% (${stablePrefixPairs}/${consecutiveSameModelPairs})`,
    );
  });

  it("replays all 5 real held-out Best traces offline with swapped engines (rules vs classifier) without editing policy.yaml", async () => {
    const rulesEngine = new RulesDecisionEngine();
    // Deterministic offline hosted-classifier mock (simulating a conservative classifier recommending strong)
    const classifierEngine = new HostedClassifierEngine({
      provider: "google",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"tier":"strong","confidence":0.85,"reason":"Multi-file repo issue"}' }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
    });

    const origKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "replay-offline-test-key";
    try {
      const tasks = fs
        .readdirSync(heldoutBestDir)
        .filter((name) => fs.existsSync(path.join(heldoutBestDir, name, "copperline-decisions.jsonl")));

      let totalRulesReplayed = 0;
      let totalClassifierChanged = 0;

      for (const task of tasks) {
        const file = path.join(heldoutBestDir, task, "copperline-decisions.jsonl");
        const rRules = await replayDecisionTrace(file, policy, prices, rulesEngine);
        const rClassifier = await replayDecisionTrace(file, policy, prices, classifierEngine);
        totalRulesReplayed += rRules.totalReplayed;
        totalClassifierChanged += rClassifier.changedDecisions;
      }

      assert.ok(totalRulesReplayed >= 40, `Expected >=40 replayed decisions, got ${totalRulesReplayed}`);
      assert.ok(
        totalClassifierChanged > 0,
        "Swapping to a more conservative classifier engine should change at least some routed decisions while obeying the same policy.yaml",
      );
    } finally {
      if (origKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = origKey;
    }
  });
});
