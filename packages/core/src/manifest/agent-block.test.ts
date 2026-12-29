import { describe, expect, it } from "vitest";
import { INTERACTION_MODES, splitAgentBlock } from "./agent-block.js";

const platforms = ["claude", "codex"];

describe("splitAgentBlock", () => {
  it("splits shared keys, the section and legacy keys", () => {
    const r = splitAgentBlock(
      {
        platform: "codex",
        auth: { type: "api_key", token: "t" },
        interactions: { mode: "allow-all" },
        codex: { model: "m" },
        stray: 1,
      },
      "codex",
      platforms,
    );
    expect(r).toEqual({
      ok: true,
      input: {
        platform: "codex",
        auth: { type: "api_key", token: "t" },
        interactions: { mode: "allow-all" },
        section: { model: "m" },
        legacy: { stray: 1 },
      },
    });
  });

  it("leaves interactions, section and auth undefined and legacy empty when absent", () => {
    const r = splitAgentBlock({ platform: "codex" }, "codex", platforms);
    expect(r).toEqual({
      ok: true,
      input: {
        platform: "codex",
        auth: undefined,
        interactions: undefined,
        section: undefined,
        legacy: {},
      },
    });
  });

  it("accepts every documented interactions mode", () => {
    for (const mode of INTERACTION_MODES) {
      const r = splitAgentBlock({ platform: "codex", interactions: { mode } }, "codex", platforms);
      expect(r).toEqual({ ok: true, input: expect.objectContaining({ interactions: { mode } }) });
    }
  });

  it("treats a key set to undefined as present and wrong type, not absent", () => {
    const r = splitAgentBlock({ platform: "codex", codex: undefined }, "codex", platforms);
    // `in` says the key exists; undefined is not a plain object, so it is a wrong type.
    expect(r).toEqual({ ok: false, errors: [{ field: "agent.codex", reason: "must be an object" }] });
  });

  it.each([null, 5, "allow-all", []])("rejects interactions %j as agent.interactions must be an object", (bad) => {
    const r = splitAgentBlock({ platform: "codex", interactions: bad }, "codex", platforms);
    expect(r).toEqual({
      ok: false,
      errors: [{ field: "agent.interactions", reason: "must be an object" }],
    });
  });

  it("rejects an unknown interactions mode on agent.interactions.mode", () => {
    const r = splitAgentBlock({ platform: "codex", interactions: { mode: "yolo" } }, "codex", platforms);
    expect(r).toEqual({
      ok: false,
      errors: [{ field: "agent.interactions.mode", reason: "must be one of auto/ask/allow-all" }],
    });
  });

  it("passes timeoutMs, authTimeoutMs, onTimeout and autoAnswer through verbatim", () => {
    const interactions = {
      mode: "ask",
      timeoutMs: 30000,
      authTimeoutMs: 60000,
      onTimeout: "deny",
      autoAnswer: [{ match: "x", answer: "y" }, "z"],
    };
    const r = splitAgentBlock({ platform: "codex", interactions }, "codex", platforms);
    expect(r).toEqual({ ok: true, input: expect.objectContaining({ interactions }) });
    if (r.ok) expect(r.input.interactions).toBe(interactions);
  });

  it.each([
    ["timeoutMs", 0, "must be a positive integer"],
    ["timeoutMs", 1.5, "must be a positive integer"],
    ["authTimeoutMs", -1, "must be a positive integer"],
    ["onTimeout", "retry", "must be one of fail/deny"],
    ["autoAnswer", {}, "must be a list"],
  ])("rejects a malformed %s (%j)", (key, value, reason) => {
    const r = splitAgentBlock({ platform: "codex", interactions: { [key]: value } }, "codex", platforms);
    expect(r).toEqual({ ok: false, errors: [{ field: `agent.interactions.${key}`, reason }] });
  });

  it("rejects an unknown interactions key on agent.interactions.<key>", () => {
    const r = splitAgentBlock({ platform: "codex", interactions: { bogus: true } }, "codex", platforms);
    expect(r).toEqual({
      ok: false,
      errors: [{ field: "agent.interactions.bogus", reason: "is not an interactions setting" }],
    });
  });

  it.each([null, "x", []])("rejects a non-object section %j as agent.codex must be an object", (bad) => {
    const r = splitAgentBlock({ platform: "codex", codex: bad }, "codex", platforms);
    expect(r).toEqual({ ok: false, errors: [{ field: "agent.codex", reason: "must be an object" }] });
  });

  it("rejects another platform's section: agent.claude does not belong to platform codex", () => {
    const r = splitAgentBlock({ platform: "codex", claude: { model: "m" } }, "codex", platforms);
    expect(r).toEqual({
      ok: false,
      errors: [{ field: "agent.claude", reason: "does not belong to platform codex" }],
    });
  });

  it("treats a foreign section set to null as present", () => {
    const r = splitAgentBlock({ platform: "codex", claude: null }, "codex", platforms);
    expect(r).toEqual({
      ok: false,
      errors: [{ field: "agent.claude", reason: "does not belong to platform codex" }],
    });
  });

  it("puts the engine section in section, not legacy, and keeps other agent-level keys in legacy", () => {
    const r = splitAgentBlock(
      { platform: "claude", claude: { model: "m" }, permission_mode: "plan", model: "opus" },
      "claude",
      platforms,
    );
    expect(r).toEqual({
      ok: true,
      input: {
        platform: "claude",
        auth: undefined,
        interactions: undefined,
        section: { model: "m" },
        legacy: { permission_mode: "plan", model: "opus" },
      },
    });
  });

  it("reports several errors at once (bad mode + foreign section + bad section type)", () => {
    const r = splitAgentBlock(
      { platform: "codex", interactions: { mode: "nope" }, claude: {}, codex: null },
      "codex",
      platforms,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toHaveLength(3);
      expect(r.errors).toEqual(
        expect.arrayContaining([
          { field: "agent.interactions.mode", reason: "must be one of auto/ask/allow-all" },
          { field: "agent.codex", reason: "must be an object" },
          { field: "agent.claude", reason: "does not belong to platform codex" },
        ]),
      );
    }
  });
});
