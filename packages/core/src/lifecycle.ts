export type LifecycleState =
  | "uninitialised"
  | "booting"
  | "cloning"
  | "setup"
  | "prepared"
  | "ready"
  | "failed";

export interface FailureDetail {
  step: string;
  message: string;
}

/** One setup command's progress, index-aligned with the manifest. Never carries command text. */
export interface SetupStep {
  started_at: string;
  duration_ms?: number;
  exit_code?: number;
}

export interface StatusView {
  state: LifecycleState;
  error?: FailureDetail;
  setup?: { steps: SetupStep[] };
}

export class Lifecycle {
  state: LifecycleState = "uninitialised";
  private failure?: FailureDetail;
  /** Undefined until setup begins; kept through ready and failed, cleared on `booting`. */
  private steps?: SetupStep[];

  set(state: Exclude<LifecycleState, "failed">): void {
    // A snapshot-restored run resumes with the prepare run's steps; a new
    // initialise/prepare passes through `booting`, so clearing here covers both.
    if (state === "booting") this.steps = undefined;
    this.state = state;
  }

  /** Setup is starting: `setup` now appears in the status, possibly empty. */
  beginSetup(): void {
    this.steps = [];
  }

  stepStarted(index: number, startedAt: Date): void {
    // Only the next index or an existing one: a gap would serialise a sparse array.
    if (!this.steps || !Number.isInteger(index) || index < 0 || index > this.steps.length) return;
    this.steps[index] = { started_at: startedAt.toISOString() };
  }

  stepFinished(index: number, durationMs: number, exitCode: number): void {
    const step = this.steps?.[index];
    if (!step) return;
    step.duration_ms = durationMs;
    step.exit_code = exitCode;
  }

  fail(detail: FailureDetail): void {
    this.state = "failed";
    this.failure = detail;
  }

  status(): StatusView {
    const view: StatusView = { state: this.state };
    if (this.failure) view.error = this.failure;
    if (this.steps) view.setup = { steps: this.steps.map((s) => ({ ...s })) };
    return view;
  }
}
