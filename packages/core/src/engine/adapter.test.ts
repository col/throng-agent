import { describe, expect, it } from "vitest";
import type { EngineAdapter, ServerHandle } from "./adapter.js";
import type { AgentInput } from "../manifest/agent-block.js";

describe("EngineAdapter contract", () => {
  it("a minimal adapter satisfies the interface", async () => {
    const handle: ServerHandle = { shutdown: async () => {} };
    const adapter: EngineAdapter<{ model: string }, { port: number }> = {
      validateAgent: () => ({ ok: true, agent: { model: "x" } }),
      injectCredentials: () => {},
      buildAgentConfig: () => ({ port: 3030 }),
      createA2AServer: async () => handle,
    };
    const input: AgentInput = {
      platform: "test",
      auth: undefined,
      interactions: undefined,
      section: undefined,
      legacy: {},
    };
    const r = adapter.validateAgent(input, {});
    expect(r.ok).toBe(true);
    expect(await adapter.createA2AServer({ port: 3030 })).toBe(handle);
  });
});
