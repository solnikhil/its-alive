// The visitor's reduced-motion preference for the Page's own UI (R34.2,
// product.md "Respect prefers-reduced-motion"). Components that move use it
// to draw a static version; their stylesheets also turn every animation off
// under the same media query, so the preference holds even before React
// reads it.

import { useSyncExternalStore } from "react";

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

function prefersReducedMotion(): boolean {
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** True while the visitor's system asks for reduced motion; false when rendered outside a browser. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
}
