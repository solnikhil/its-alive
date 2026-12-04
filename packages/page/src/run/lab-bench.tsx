// The operating table: where the Run is, drawn outside the Locked_Frame,
// on LEVEL 2 of the arcade (run-screen.tsx draws the level's heading).
// The two picked cards lie on the table joined by a seam that is stitched
// while the Run is under way, glows when the creature lives and tears when
// it is buried. Under it, the five steps of a Run light up in turn
// (benchSteps); the Attempt reads "ATTEMPT n OF 3". The six-segment health
// bar (../game/health-bar.tsx) is LEVEL 3's, and the run-status line the
// gate driver reads sits in the HUD.
//
// Motion (lab-bench.css): the needle runs along the seam and the current
// step pulses while the Run is active; both are off under reduced motion.

import type { ReactElement, ReactNode } from "react";
import { getCatalogEntry, type CatalogEntryId, type Stage } from "@its-alive/shared";
import { attemptLabel } from "../game/game.ts";
import type { ControllerState } from "./controller.ts";
import "./lab-bench.css";

export type BenchStepKey = "fetch" | "generate" | "parse" | "run" | "check";
export type BenchStepStatus = "waiting" | "current" | "done" | "failed";

export interface BenchStep {
  readonly key: BenchStepKey;
  readonly label: string;
  readonly status: BenchStepStatus;
}

export const BENCH_STEPS: readonly { readonly key: BenchStepKey; readonly label: string }[] = [
  { key: "fetch", label: "Exhume the data" },
  { key: "generate", label: "Write the creature" },
  { key: "parse", label: "Check the stitches" },
  { key: "run", label: "Jolt it" },
  { key: "check", label: "Six checks" },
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

/** The step a phone shows alone: the current or failed one, the last once all are done, else the first. */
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

function partName(id: CatalogEntryId | undefined, slot: "A" | "B"): string {
  if (id === undefined) return `Card ${slot}`;
  return getCatalogEntry(id)?.name ?? id;
}

export interface LabBenchProps {
  readonly state: ControllerState;
  /** The repair Attempt's label ("REVIVE 1 · PARSE CHECK"), on the Attempt's row; null on Attempt 0. */
  readonly revive?: string | null;
  /** Anything to draw under the steps. */
  readonly children?: ReactNode;
}

export function LabBench({ state, revive = null, children }: LabBenchProps): ReactElement {
  const pair = state.status === "idle" ? null : state.pair;
  const seam = seamOf(state);
  const attempt = state.status === "idle" ? null : state.attempt;
  const steps = benchSteps(state);
  const focus = focusStep(steps);
  return (
    <section className="bench" data-seam={seam} aria-label="The operating table">
      {attempt === null ? null : (
        <div className="bench__header">
          <p className="bench__attempt game-level" data-testid="level" data-attempt={String(attempt)}>
            {attemptLabel(attempt)}
          </p>
          {revive === null ? null : (
            <p className="bench__revive game-revive__tag" data-testid="panels-label">
              {revive}
            </p>
          )}
          {/* Phones show only the step in focus, so they say how far through the five it is. */}
          <p className="bench__progress lab-tag" aria-hidden="true">{`Step ${String(focus + 1)} of ${String(steps.length)}`}</p>
        </div>
      )}
      <div className="bench__table" aria-hidden="true">
        <span className="bench__part bench__part--a">
          <span className="bench__slot lab-tag">A</span>
          <span className="bench__name">{partName(pair?.a, "A")}</span>
        </span>
        <span className="bench__seam">
          <svg className="bench__thread" viewBox="0 0 200 40" preserveAspectRatio="none" focusable="false">
            <path className="bench__thread-line" d="M0 20 H200" />
            <path className="bench__thread-cross" d="M10 8 L22 32 M34 8 L46 32 M58 8 L70 32 M82 8 L94 32 M106 8 L118 32 M130 8 L142 32 M154 8 L166 32 M178 8 L190 32" />
          </svg>
          <span className="bench__needle" />
        </span>
        <span className="bench__part bench__part--b">
          <span className="bench__slot lab-tag">B</span>
          <span className="bench__name">{partName(pair?.b, "B")}</span>
        </span>
      </div>
      <ol className="bench__steps" aria-label="Steps of the Run">
        {steps.map((step, index) => (
          <li key={step.key} className="bench__step" data-step={step.key} data-step-status={step.status} data-focus={index === focus ? "true" : "false"}>
            <span className="bench__step-number" aria-hidden="true">
              {String(index + 1)}
            </span>
            <span className="bench__step-label">{step.label}</span>
            <span className="lab-sr-only">{`: ${step.status}`}</span>
          </li>
        ))}
      </ol>
      {children}
    </section>
  );
}
