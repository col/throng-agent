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
      autoAnswer: [{ match: { tool: "Bash" }, answer: { kind: "allow_once" } }],
    };
    const r = splitAgentBlock({ platform: "codex", interactions }, "codex", platforms);
    expect(r).toEqual({ ok: true, input: expect.objectContaining({ interactions }) });
    if (r.ok) expect(r.input.interactions).toBe(interactions);
  });

  // The inside of `match` is the wrapper's vocabulary, not Throng's, so only
  // the rule's own shape is checked: anything the wrapper's
  // resolveInteractionPolicy would throw a TypeError over at boot.
  it.each([
    ["z", 0],
    [null, 0],
    [[], 0],
    [{ answer: { kind: "allow_once" } }, 0],
    [{ match: { tool: "Bash" } }, 0],
    [{ match: "x", answer: { kind: "allow_once" } }, 0],
    [{ match: { tool: "Bash" }, answer: "y" }, 0],
    [{ match: [], answer: { kind: "allow_once" } }, 0],
  ])("rejects a malformed autoAnswer rule %j", (rule) => {
    const r = splitAgentBlock(
      { platform: "codex", interactions: { autoAnswer: [rule] } },
      "codex",
      platforms,
    );
    expect(r).toEqual({
      ok: false,
      errors: [
        { field: "agent.interactions.autoAnswer[0]", reason: "must be an object with match and answer" },
      ],
    });
  });

  it("names the offending index when a later rule is malformed", () => {
    const r = splitAgentBlock(
      {
        platform: "codex",
        interactions: { autoAnswer: [{ match: {}, answer: { kind: "allow_once" } }, "z"] },
      },
      "codex",
      platforms,
    );
    expect(r).toEqual({
      ok: false,
      errors: [
        { field: "agent.interactions.autoAnswer[1]", reason: "must be an object with match and answer" },
      ],
    });
  });

  // resolveInteractionPolicy counts the three answer keys and throws unless
  // exactly one is set, whatever the mode — a structural rule, not a judgement
  // about what the answer means, so core mirrors it.
  it.each([
    [{}],
    [{ nonsense: 1 }],
    [{ kind: "allow_once", optionId: "x" }],
    [{ kind: "allow_once", decline: true }],
    [{ optionId: "x", decline: false }],
    [{ kind: "allow_once", optionId: "x", decline: true }],
  ])("rejects an answer that does not set exactly one of kind/optionId/decline: %j", (answer) => {
    const r = splitAgentBlock(
      { platform: "codex", interactions: { autoAnswer: [{ match: {}, answer }] } },
      "codex",
      platforms,
    );
    expect(r).toEqual({
      ok: false,
      errors: [
        {
          field: "agent.interactions.autoAnswer[0].answer",
          reason: "must set exactly one of kind, optionId, decline",
        },
      ],
    });
  });

  it.each([
    [{ kind: "allow_once" }],
    [{ optionId: "allow" }],
    [{ decline: true }],
    // The wrapper counts keys whose value is not undefined, so an explicit
    // undefined is the same as an absent key. Mirrored, so core never refuses
    // a rule the wrapper would have run.
    [{ kind: "allow_once", optionId: undefined }],
  ])("accepts an answer that sets exactly one of them: %j", (answer) => {
    const interactions = { autoAnswer: [{ match: {}, answer }] };
    const r = splitAgentBlock({ platform: "codex", interactions }, "codex", platforms);
    expect(r).toEqual({ ok: true, input: expect.objectContaining({ interactions }) });
  });

  it("accepts an empty match object, which matches everything", () => {
    const interactions = { autoAnswer: [{ match: {}, answer: { optionId: "allow" } }] };
    const r = splitAgentBlock({ platform: "codex", interactions }, "codex", platforms);
    expect(r).toEqual({ ok: true, input: expect.objectContaining({ interactions }) });
  });

  // Both wrappers call nonApprovingRuleConflicts under allow-all and refuse a
  // declining rule at start-up — after /api/initialise has answered 202.
  it("rejects a declining autoAnswer rule under allow-all, naming the index", () => {
    const r = splitAgentBlock(
      {
        platform: "codex",
        interactions: {
          mode: "allow-all",
          autoAnswer: [
            { match: { tool: "Read" }, answer: { kind: "allow_once" } },
            { match: { tool: "Bash" }, answer: { decline: true } },
          ],
        },
      },
      "codex",
      platforms,
    );
    expect(r).toEqual({
      ok: false,
      errors: [
        {
          field: "agent.interactions.autoAnswer[1].answer",
          reason: "must be an approval (decline: true is refused) under interactions.mode allow-all",
        },
      ],
    });
  });

  it.each(["auto", "ask"])("accepts a declining autoAnswer rule in %s mode", (mode) => {
    const interactions = { mode, autoAnswer: [{ match: { tool: "Bash" }, answer: { decline: true } }] };
    const r = splitAgentBlock({ platform: "codex", interactions }, "codex", platforms);
    expect(r).toEqual({ ok: true, input: expect.objectContaining({ interactions }) });
  });

  it.each([
    ["timeoutMs", 0, "must be a positive number"],
    ["timeoutMs", "30000", "must be a positive number"],
    ["timeoutMs", Number.POSITIVE_INFINITY, "must be a positive number"],
    ["timeoutMs", Number.NaN, "must be a positive number"],
    ["authTimeoutMs", -1, "must be a positive number"],
    ["onTimeout", "retry", "must be one of fail/deny"],
    ["autoAnswer", {}, "must be a list"],
  ])("rejects a malformed %s (%j)", (key, value, reason) => {
    const r = splitAgentBlock({ platform: "codex", interactions: { [key]: value } }, "codex", platforms);
    expect(r).toEqual({ ok: false, errors: [{ field: `agent.interactions.${key}`, reason }] });
  });

  // The wrapper's resolveInteractionPolicy asks for a positive finite number,
  // not an integer: refusing a fractional millisecond here would be a 400 on a
  // value the engine would have honoured.
  it.each(["timeoutMs", "authTimeoutMs"])("accepts a fractional %s", (key) => {
    const interactions = { [key]: 1.5 };
    const r = splitAgentBlock({ platform: "codex", interactions }, "codex", platforms);
    expect(r).toEqual({ ok: true, input: expect.objectContaining({ interactions }) });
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
