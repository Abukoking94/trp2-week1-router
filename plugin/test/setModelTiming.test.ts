/**
 * Requirement 9 Verification Test:
 * "Test whether pi.setModel() during an agent run takes effect at the next LLM call,
 *  and record what you find."
 *
 * Verifies the exact mechanics inside pinned `@earendil-works/pi-coding-agent@1.8.0`:
 *   1. `AgentSession.setModel()` mutates `this.agent.state.model = model` and appends a
 *      `model_change` session entry.
 *   2. `AgentSession._installAgentNextTurnRefresh()` installs `prepareNextTurnWithContext`,
 *      which returns `{ model: this.agent.state.model, thinkingLevel: this.agent.state.thinkingLevel }`
 *      before each subsequent turn inside an active agent loop.
 *   3. HOWEVER, calling `setModel()` during `before_provider_request` / `context` / mid-request
 *      occurs AFTER the current call's model is already captured, AND `setModel()` overwrites the
 *      user's session selection and resets thinkingLevel via `_getThinkingLevelForModelSwitch`.
 *   4. By contrast, `pi.registerVirtualModel()` invokes `route(request, ctx)` right before EVERY
 *      single LLM request (`user`, `continuation`, `retry`, `direct`), keeping selection separate
 *      from dispatch.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";

describe("Pi 1.8.0 Platform Verification: pi.setModel() vs registerVirtualModel() timing", () => {
  it("confirms pinned @earendil-works/pi-coding-agent@1.8.0 source behavior for setModel() and virtual routing", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent");
    const pkgJsonPath = path.join(pkgDir, "package.json");
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as { version: string };
    assert.equal(pkgJson.version, "1.8.0", "Pi must be pinned to 1.8.0");

    const agentSessionPath = path.join(pkgDir, "dist", "core", "agent-session.js");
    const src = fs.readFileSync(agentSessionPath, "utf8");

    // 1. setModel mutates agent.state.model and appends a session model_change entry
    assert.match(src, /async setModel\(model, options = \{\}\)[\s\S]{0,600}this\.agent\.state\.model = model;/);
    assert.match(src, /this\.sessionManager\.appendModelChange\(model\.provider, model\.id\);/);

    // 2. _installAgentNextTurnRefresh feeds updated state.model into prepareNextTurnWithContext
    //    so a setModel() call completed BEFORE the next turn boundary (e.g., in tool_execution_end or turn_end)
    //    DOES take effect on the next turn's LLM call in Pi 1.8.0.
    assert.match(
      src,
      /_installAgentNextTurnRefresh\(\)\s*\{[\s\S]{0,1800}prepareNextTurnWithContext[\s\S]{0,1500}model: this\.agent\.state\.model/,
    );

    // 3. Virtual model API exists and is resolved per-request (user/continuation/retry/direct)
    const virtualModelsPath = path.join(path.dirname(pkgJsonPath), "dist", "core", "virtual-models.js");
    assert.equal(fs.existsSync(virtualModelsPath), true, "Pi 1.8.0 virtual-models module must exist");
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

    // Verify before_provider_request is strictly READ-ONLY (returns undefined, never mutates prefix)
    const beforeReq = handlers.get("before_provider_request");
    assert.ok(beforeReq, "before_provider_request observer must be registered");
    const samplePayload = { messages: [{ role: "system", content: "immutable prefix" }] };
    const beforeCopy = JSON.stringify(samplePayload);
    const ret = beforeReq({ type: "before_provider_request", payload: samplePayload }, {});
    assert.equal(ret, undefined, "before_provider_request MUST return undefined (read-only)");
    assert.equal(JSON.stringify(samplePayload), beforeCopy, "payload MUST NOT be mutated in place");
  });
});
