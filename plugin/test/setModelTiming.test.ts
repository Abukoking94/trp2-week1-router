/**
 * Requirement 9 Verification Test:
 * "Test whether pi.setModel() during an agent run takes effect at the next LLM call,
 *  and record what you find."
 *
 * Proves BOTH statically (pinned Pi 1.8.0 source) AND dynamically (executing a real 2-turn
 * `@earendil-works/pi-agent-core@1.8.0` Agent loop with a mocked streamFn):
 *   1. `AgentSession.setModel()` mutates `this.agent.state.model = model` and appends `model_change`.
 *   2. `AgentSession._installAgentNextTurnRefresh()` installs `prepareNextTurnWithContext`,
 *      which feeds `{ model: this.agent.state.model }` into the next turn of the agent loop.
 *   3. Runtime proof: calling `state.model = modelB` during Turn 1's `afterToolCall` DOES switch
 *      Turn 2's LLM request to `modelB` when `prepareNextTurnWithContext` is installed (Pi 1.8.0
 *      behavior), whereas without `prepareNextTurnWithContext` Turn 2 stays on `modelA`.
 *   4. Why Copperline uses `pi.registerVirtualModel()` instead: virtual routing runs in
 *      `prepareRequest` before EVERY single request (`user`, `continuation`, `retry`, `direct`)
 *      without mutating session selection or resetting thinking levels.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";

function makeMockModel(id: string): Model<any> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider: "mock",
    baseUrl: "http://localhost:0",
    reasoning: false,
    input: ["text"],
    cost: { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.1 },
    contextWindow: 128_000,
    maxTokens: 4096,
  };
}

function makeFakeStreamFn(observedModels: string[]) {
  let callNum = 0;
  return (model: Model<any>) => {
    observedModels.push(model.id);
    callNum += 1;
    const stream = createAssistantMessageEventStream();
    const isFirstCall = callNum === 1;
    const msg: AssistantMessage = {
      role: "assistant",
      content: isFirstCall
        ? [{ type: "toolCall", id: "tc-1", name: "noop_tool", arguments: {} }]
        : [{ type: "text", text: "done" }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 100,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 120,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: isFirstCall ? "toolUse" : "stop",
      timestamp: Date.now(),
    };
    queueMicrotask(() => {
      stream.push({ type: "start", partial: msg });
      stream.push({ type: "done", reason: isFirstCall ? "toolUse" : "stop", message: msg });
      stream.end();
    });
    return stream;
  };
}

describe("Pi 1.8.0 Platform Verification: pi.setModel() vs registerVirtualModel() timing", () => {
  it("confirms pinned @earendil-works/pi-coding-agent@1.8.0 source behavior for setModel() and virtual routing", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent");
    const pkgJsonPath = path.join(pkgDir, "package.json");
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as { version: string };
    assert.equal(pkgJson.version, "1.8.0", "Pi must be pinned to 1.8.0");

    const agentSessionPath = path.join(pkgDir, "dist", "core", "agent-session.js");
    const src = fs.readFileSync(agentSessionPath, "utf8");

    assert.match(src, /async setModel\(model, options = \{\}\)[\s\S]{0,600}this\.agent\.state\.model = model;/);
    assert.match(src, /this\.sessionManager\.appendModelChange\(model\.provider, model\.id\);/);
    assert.match(
      src,
      /_installAgentNextTurnRefresh\(\)\s*\{[\s\S]{0,1800}prepareNextTurnWithContext[\s\S]{0,1500}model: this\.agent\.state\.model/,
    );

    const virtualModelsPath = path.join(pkgDir, "dist", "core", "virtual-models.js");
    assert.equal(fs.existsSync(virtualModelsPath), true, "Pi 1.8.0 virtual-models module must exist");
  });

  it("proves at runtime in a 2-turn Pi Agent loop when mid-run model changes take effect", async () => {
    const modelA = makeMockModel("model-strong-A");
    const modelB = makeMockModel("model-cheap-B");
    const noopTool = {
      name: "noop_tool",
      label: "Noop",
      description: "Test tool",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
    };

    // Case 1: With Pi 1.8.0's prepareNextTurnWithContext hook (exact AgentSession behavior)
    const observedWithRefresh: string[] = [];
    const agentWithRefresh: Agent = new Agent({
      initialState: { model: modelA, systemPrompt: "test", tools: [noopTool] },
      streamFn: makeFakeStreamFn(observedWithRefresh),
      afterToolCall: async () => {
        // Simulates extension calling pi.setModel(modelB) inside tool_execution_end
        agentWithRefresh.state.model = modelB;
        return undefined;
      },
      prepareNextTurnWithContext: async () => ({
        model: agentWithRefresh.state.model,
        thinkingLevel: agentWithRefresh.state.thinkingLevel,
      }),
    });
    await agentWithRefresh.prompt("Trigger tool then answer");
    assert.deepEqual(
      observedWithRefresh,
      ["model-strong-A", "model-cheap-B"],
      "With Pi 1.8.0 prepareNextTurnWithContext, setModel() during Turn 1 takes effect on Turn 2",
    );

    // Case 2: Without prepareNextTurnWithContext (core Agent loop without AgentSession refresh)
    const observedWithoutRefresh: string[] = [];
    const agentWithoutRefresh: Agent = new Agent({
      initialState: { model: modelA, systemPrompt: "test", tools: [noopTool] },
      streamFn: makeFakeStreamFn(observedWithoutRefresh),
      afterToolCall: async () => {
        agentWithoutRefresh.state.model = modelB;
        return undefined;
      },
    });
    await agentWithoutRefresh.prompt("Trigger tool then answer");
    assert.deepEqual(
      observedWithoutRefresh,
      ["model-strong-A", "model-strong-A"],
      "Without prepareNextTurnWithContext, mutating state.model mid-run does NOT take effect until the next user prompt",
    );
  });

  it("verifies Copperline extension registers virtual model copperline/auto and never mutates before_provider_request", async () => {
    const { default: copperlineExtension } = await import("../src/index.ts");

    let registeredVirtual: { provider: string; id: string; route: Function } | null = null;
    const registeredCommands: string[] = [];
    const registeredTools: string[] = [];
    const handlers = new Map<string, Function>();

    const mockPi: Record<string, unknown> = {
      registerFlag: () => {},
      getFlag: () => "",
      on: (event: string, fn: Function) => {
        handlers.set(event, fn);
        return () => {};
      },
      registerVirtualModel: (def: { provider: string; id: string; route: Function }) => {
        registeredVirtual = def;
      },
      registerTool: (tool: { name: string }) => {
        registeredTools.push(tool.name);
      },
      registerCommand: (name: string) => {
        registeredCommands.push(name);
      },
      appendUsage: () => {},
    };

    copperlineExtension(mockPi as never);

    assert.ok(registeredVirtual, "Virtual model must be registered");
    assert.equal((registeredVirtual as { provider: string; id: string }).provider, "copperline");
    assert.equal((registeredVirtual as { provider: string; id: string }).id, "auto");
    assert.ok(registeredCommands.includes("route"), "/route command must be registered");
    assert.ok(registeredTools.includes("delegate_subtask"), "Level 2 delegate_subtask tool must be registered");

    const beforeReq = handlers.get("before_provider_request");
    assert.ok(beforeReq, "before_provider_request observer must be registered");
    const samplePayload = { messages: [{ role: "system", content: "immutable prefix" }] };
    const beforeCopy = JSON.stringify(samplePayload);
    const ret = beforeReq({ type: "before_provider_request", payload: samplePayload }, {});
    assert.equal(ret, undefined, "before_provider_request MUST return undefined (read-only)");
    assert.equal(JSON.stringify(samplePayload), beforeCopy, "payload MUST NOT be mutated in place");
  });
});
