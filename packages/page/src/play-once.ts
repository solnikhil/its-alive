// Play an entrance animation once (design review, 4 Dec 2026). Every level
// of the arcade stays mounted and the ones off screen carry the hidden
// attribute, so a CSS animation on a level restarts each time the level is
// shown again. usePlayOnce says when an animation has had its one showing:
// components draw data-settled="true" then, and their stylesheets animate
// only under data-settled="false".
//
// - key names what the animation is for (a verdict, a slot's card); a new
//   key plays again.
// - active is whether the element is on screen. The animation's one
//   showing starts the first time it is active for its key and ends after
//   durationMs, or as soon as it leaves the screen, whichever comes first.
// - playOnMount: whether the key the component mounts with plays (a badge
//   drawn for a new verdict) or starts settled (a slot already filled).
// - Under reduced motion everything is settled at once.

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "./reduced-motion.ts";

export interface PlayOnceOptions {
  readonly key: string;
  readonly active: boolean;
  readonly durationMs: number;
  readonly playOnMount: boolean;
}

/** True once the animation for `key` has played (or must not play). */
export function usePlayOnce({ key, active, durationMs, playOnMount }: PlayOnceOptions): boolean {
  const reduced = useReducedMotion();
  const [state, setState] = useState(() => ({ key, settled: !playOnMount }));
  let settled = state.settled;
  if (state.key !== key) {
    // A new key plays again: adjust the state during render (React's pattern for state derived from a prop).
    settled = false;
    setState({ key, settled: false });
  }
  const shownFor = useRef<string | null>(null);

  useEffect(() => {
    if (settled || reduced) return undefined;
    const settle = (): void => {
      setState((current) => (current.key === key ? { key, settled: true } : current));
    };
    if (active) {
      shownFor.current = key;
      const timer = window.setTimeout(settle, durationMs);
      return () => {
        window.clearTimeout(timer);
      };
    }
    // Shown, then taken off screen before the end: it has had its showing.
    if (shownFor.current === key) settle();
    return undefined;
  }, [key, active, settled, reduced, durationMs]);

  return settled || reduced;
}
