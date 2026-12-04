// The stitch meter on LEVEL 2, beside the CRT (run-screen.tsx draws the
// scene's heading): the Attempt (ATTEMPT n OF 3) and the repair's label,
// the two inputs by name with FETCHING, LIVE, FOSSIL or FAILED, and the
// five marks FETCH · WRITE · PARSE · JOLT · CHECK with a needle that steps
// to the controller's real Stage (300 ms, stepped). STITCHING… shows while
// the model writes. On a new repair the meter shows CONTINUE USED ·
// REVIVE n and what failed for 700 ms (the run screen's `flash`).
//
// Motion (lab-bench.css): the needle's step and the flash's entrance; both
// are drawn at once under reduced motion.
//
// Test hooks: level (data-attempt), panels-label, bench-inputs (one li per
// slot, data-source), bench-step (data-step, data-step-status), revive-flash.

import type { ReactElement, ReactNode } from "react";
import { getCatalogEntry, type CatalogEntryId, type Stage } from "@its-alive/shared";
import { attemptLabel, failedName } from "../game/game.ts";
import type { ControllerState } from "./controller.ts";
import type { InputView, RepairView } from "./session.ts";
import "./lab-bench.css";

export type BenchStepKey = "fetch" | "generate" | "parse" | "run" | "check";
export type BenchStepStatus = "waiting" | "current" | "done" | "failed";

export interface BenchStep {
  readonly key: BenchStepKey;
  readonly label: string;
  readonly status: BenchStepStatus;
}

export const BENCH_STEPS: readonly { readonly key: BenchStepKey; readonly label: string }[] = [
  { key: "fetch", label: "Fetch" },
  { key: "generate", label: "Write" },
  { key: "parse", label: "Parse" },
  { key: "run", label: "Jolt" },
  { key: "check", label: "Check" },
];

/** A repair asks the model again, so it lights the writing step. */
function stepOf(stage: Stage): BenchStepKey {
  return stage === "repair" ? "generate" : stage;
}

/** The five steps and how far the Run has come through them. */
export function benchSteps(state: ControllerState): readonly BenchStep[] {
  const statusAt = (index: number): BenchStepStatus => {
    switch (state.status) {
      case "idle":
        return "waiting";
      case "alive":
        return "done";
      case "active":
      case "buried": {
        const at = BENCH_STEPS.findIndex((step) => step.key === stepOf(state.stage));
        if (index < at) return "done";
        if (index > at) return "waiting";
        return state.status === "active" ? "current" : "failed";
      }
    }
  };
  return BENCH_STEPS.map((step, index) => ({ ...step, status: statusAt(index) }));
}

/** The step the needle points at: the current or failed one, the last once all are done, else the first. */
export function focusStep(steps: readonly BenchStep[]): number {
  const at = steps.findIndex((step) => step.status === "current" || step.status === "failed");
  if (at !== -1) return at;
  return steps.length > 0 && steps.every((step) => step.status === "done") ? steps.length - 1 : 0;
}

/** The seam between the two parts: being stitched, whole and glowing, or torn. */
export function seamOf(state: ControllerState): "empty" | "stitching" | "alive" | "torn" {
  switch (state.status) {
    case "idle":
      return "empty";
    case "active":
      return "stitching";
    case "alive":
      return "alive";
    case "buried":
      return "torn";
  }
}

/** An input's state on the meter: FETCHING until the Server answers, then LIVE, FOSSIL or FAILED. */
export function inputState(input: InputView | undefined): "Fetching" | "Live" | "Fossil" | "Failed" {
  if (input === undefined) return "Fetching";
  return input.source === "live" ? "Live" : input.source === "fossil" ? "Fossil" : "Failed";
}

/** "CONTINUE USED · REVIVE 1". */
export function reviveFlashLabel(repair: Pick<RepairView, "attempt">): string {
  return `Continue used · Revive ${String(repair.attempt)}`;
}

function partName(id: CatalogEntryId | undefined, slot: "A" | "B"): string {
  if (id === undefined) return `Card ${slot}`;
  return getCatalogEntry(id)?.name ?? id;
}

export interface LabBenchProps {
  readonly state: ControllerState;
  /** The repair Attempt's label ("REVIVE 1 · PARSE CHECK"); null on Attempt 0. */
  readonly revive?: string | null;
  /** The Input_Records the Server answered with; empty while it fetches. */
  readonly inputs?: readonly InputView[];
  /** The repair just asked for, shown for 700 ms; null otherwise. */
  readonly flash?: RepairView | null;
  /** Anything to draw under the meter. */
  readonly children?: ReactNode;
}

const NO_INPUTS: readonly InputView[] = [];

export function LabBench({ state, revive = null, inputs = NO_INPUTS, flash = null, children }: LabBenchProps): ReactElement {
  const pair = state.status === "idle" ? null : state.pair;
  const seam = seamOf(state);
  const attempt = state.status === "idle" ? null : state.attempt;
  const steps = benchSteps(state);
  const focus = focusStep(steps);
  const writing = state.status === "active" && (state.stage === "generate" || state.stage === "repair");
  return (
    <section className="bench" data-seam={seam} aria-label="The stitch meter">
      <div className="bench__header">
        <p className="bench__attempt" data-testid="level" data-attempt={attempt === null ? "" : String(attempt)}>
          {attempt === null ? "No Run yet" : attemptLabel(attempt)}
        </p>
        {revive === null ? null : (
          <p className="bench__revive" data-testid="panels-label">
            {revive}
          </p>
        )}
      </div>

      <ul className="bench__inputs" data-testid="bench-inputs" aria-label="The two specimens">
        {(["A", "B"] as const).map((slot) => {
          const input = inputs.find((candidate) => candidate.slot === slot);
          const word = inputState(input);
          return (
            <li key={slot} className="bench__input" data-slot={slot} data-source={input?.source ?? "pending"}>
              <span className="bench__slot">{slot}</span>
              <span className="bench__name">{partName(slot === "A" ? pair?.a : pair?.b, slot)}</span>
              <span className="bench__state">{word}</span>
            </li>
          );
        })}
      </ul>

      <div className="bench__meter" data-at={String(focus)}>
        <span className="bench__needle" aria-hidden="true" />
        <ol className="bench__steps" aria-label="Steps of the Run">
          {steps.map((step) => (
            <li key={step.key} className="bench__step" data-testid="bench-step" data-step={step.key} data-step-status={step.status}>
              <span className="bench__step-label">{step.label}</span>
              <span className="lab-sr-only">{`: ${step.status}`}</span>
            </li>
          ))}
        </ol>
      </div>

      {writing ? (
        <p className="bench__stitching arcade-blink" aria-hidden="true">
          Stitching…
        </p>
      ) : null}

      {flash === null ? null : (
        <p className="bench__flash" data-testid="revive-flash" role="status">
          <span className="bench__flash-title">{reviveFlashLabel(flash)}</span>
          <span className="bench__flash-failed">{`Failed: ${failedName(flash)}`}</span>
        </p>
      )}
      {children}
    </section>
  );
}
