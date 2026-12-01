// Swiping a Deck card (task 25.1; R31.3, OD-15): what a finished drag
// means. A drag that travels far enough sideways, and more sideways than up
// or down, picks (right) or skips (left); anything shorter is no decision,
// and the card springs back. Pure, so the thresholds are tested on their own.

export type SwipeDecision = "pick" | "skip" | null;

/** A drag commits at this many CSS pixels sideways, or at SWIPE_FRACTION of the card's width when that is less. */
export const SWIPE_DISTANCE_PX = 96;
export const SWIPE_FRACTION = 0.3;

export interface SwipeMove {
  /** Pointer travel from where it went down, in CSS pixels. */
  readonly dx: number;
  readonly dy: number;
  /** The card's width in CSS pixels; 0 when the layout gives none. */
  readonly width: number;
}

/** The distance a drag must travel sideways to count. */
export function swipeThreshold(width: number): number {
  return width > 0 ? Math.min(SWIPE_DISTANCE_PX, width * SWIPE_FRACTION) : SWIPE_DISTANCE_PX;
}

export function classifySwipe({ dx, dy, width }: SwipeMove): SwipeDecision {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.abs(dx) < swipeThreshold(width) || Math.abs(dy) > Math.abs(dx)) return null;
  return dx > 0 ? "pick" : "skip";
}
