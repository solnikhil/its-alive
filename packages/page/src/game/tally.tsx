// The score tally on STAGE CLEAR and GAME OVER: CHECKS, CLEAR BONUS,
// FIRST TRY, MATCH BONUS and TOTAL (game.ts runScore), and NEW HIGH only
// for a strict record. The TOTAL counts up in stepped frames over
// TALLY_COUNT_MS the first time the result is on screen; under reduced
// motion, and on every later showing, it shows the final value at once.
// The final value is always on data-total.
//
// Test hooks: score-tally (data-tone), score-row (data-term), score-total
// (data-total), new-high.

import { useEffect, useState, type ReactElement } from "react";
import { usePlayOnce } from "../play-once.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import { formatScore, type RunScore } from "./game.ts";

/** How long the TOTAL takes to count up, in TALLY_STEPS stepped frames. */
export const TALLY_COUNT_MS = 600;
export const TALLY_STEPS = 12;

export const TALLY_TERMS: readonly { readonly term: Exclude<keyof RunScore, "total">; readonly label: string }[] = [
  { term: "checks", label: "Checks" },
  { term: "clear", label: "Clear bonus" },
  { term: "firstTry", label: "First try" },
  { term: "match", label: "Match bonus" },
];

export interface ScoreTallyProps {
  readonly score: RunScore;
  /** True when this Run set a strict new high score. */
  readonly record: boolean;
  /** Names the Run, so a new Run counts up again. */
  readonly runKey: string;
  /** Whether the result is on screen. */
  readonly current: boolean;
  readonly tone: "alive" | "buried";
}

export function ScoreTally({ score, record, runKey, current, tone }: ScoreTallyProps): ReactElement {
  const reduced = useReducedMotion();
  const settled = usePlayOnce({ key: runKey, active: current, durationMs: TALLY_COUNT_MS, playOnMount: true });
  const [step, setStep] = useState(0);
  const counting = !settled && !reduced && current;

  useEffect(() => {
    if (!counting) return undefined;
    let frame = 0;
    const timer = window.setInterval(() => {
      frame += 1;
      setStep(frame);
      if (frame >= TALLY_STEPS) window.clearInterval(timer);
    }, TALLY_COUNT_MS / TALLY_STEPS);
    return () => {
      window.clearInterval(timer);
    };
  }, [counting]);

  const shown = counting ? Math.round((score.total * Math.min(step, TALLY_STEPS)) / TALLY_STEPS) : score.total;
  return (
    <section className="tally" data-testid="score-tally" data-tone={tone} aria-label="Score">
      <dl className="tally__rows">
        {TALLY_TERMS.map(({ term, label }) => (
          <div key={term} className="tally__row" data-testid="score-row" data-term={term} data-zero={score[term] === 0 ? "true" : "false"}>
            <dt className="tally__label">{label}</dt>
            <dd className="tally__value">{formatScore(score[term])}</dd>
          </div>
        ))}
        <div className="tally__row tally__row--total">
          <dt className="tally__label">Total</dt>
          <dd className="tally__value" data-testid="score-total" data-total={String(score.total)}>
            <span aria-hidden="true">{formatScore(shown)}</span>
            <span className="lab-sr-only">{String(score.total)}</span>
          </dd>
        </div>
      </dl>
      {record ? (
        <p className="tally__record arcade-blink" data-testid="new-high">
          New high
        </p>
      ) : null}
    </section>
  );
}
