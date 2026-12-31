import { describe, expect, it } from "vitest";
import { Lifecycle } from "./lifecycle.js";

describe("Lifecycle", () => {
  it("starts uninitialised", () => {
    const l = new Lifecycle();
    expect(l.state).toBe("uninitialised");
    expect(l.status()).toEqual({ state: "uninitialised" });
  });

  it("advances through states", () => {
    const l = new Lifecycle();
    l.set("booting");
    l.set("cloning");
    expect(l.state).toBe("cloning");
  });

  it("records failure with structured detail", () => {
    const l = new Lifecycle();
    l.fail({ step: "cloning", message: "repo unreachable" });
    expect(l.state).toBe("failed");
    expect(l.status()).toEqual({ state: "failed", error: { step: "cloning", message: "repo unreachable" } });
  });

  // `prepared` is a terminal REST state, not a failure state: a snapshot is taken
  // here, and the sandbox restored from it still accepts one /api/initialise.
  // GET /api/status has to report it, because the control plane's poller is what
  // decides the snapshot is ready to capture.
  it("reports prepared as a plain state, with no error", () => {
    const l = new Lifecycle();
    l.set("prepared");
    expect(l.status()).toEqual({ state: "prepared" });
  });

  describe("setup steps", () => {
    const d = new Date("2026-12-31T01:00:00.000Z");
    const d2 = new Date("2026-12-31T01:00:02.000Z");

    it("omits setup before setup begins", () => {
      const l = new Lifecycle();
      l.set("booting");
      expect(l.status()).toEqual({ state: "booting" });
    });

    it("reports steps as they start and finish", () => {
      const l = new Lifecycle();
      l.set("setup");
      l.beginSetup();
      expect(l.status()).toEqual({ state: "setup", setup: { steps: [] } });
      l.stepStarted(0, d);
      l.stepFinished(0, 1200, 0);
      l.stepStarted(1, d2);
      expect(l.status()).toEqual({
        state: "setup",
        setup: {
          steps: [{ started_at: d.toISOString(), duration_ms: 1200, exit_code: 0 }, { started_at: d2.toISOString() }],
        },
      });
    });

    it("keeps steps after ready and after failure", () => {
      const l = new Lifecycle();
      l.beginSetup();
      l.stepStarted(0, d);
      l.stepFinished(0, 5, 0);
      l.set("ready");
      expect(l.status().setup?.steps).toHaveLength(1);
      l.fail({ step: "boot", message: "x" });
      expect(l.status()).toEqual({
        state: "failed",
        error: { step: "boot", message: "x" },
        setup: { steps: [{ started_at: d.toISOString(), duration_ms: 5, exit_code: 0 }] },
      });
    });

    it("ignores a step that would leave a gap", () => {
      const l = new Lifecycle();
      l.beginSetup();
      l.stepStarted(2, d);
      expect(l.status().setup?.steps).toEqual([]);
    });

    it("set('booting') clears steps", () => {
      const l = new Lifecycle();
      l.beginSetup();
      l.stepStarted(0, d);
      l.set("booting");
      expect(l.status()).toEqual({ state: "booting" });
    });
  });
});
