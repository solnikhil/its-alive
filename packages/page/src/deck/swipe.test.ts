// What a finished drag on a Deck card means (task 25.1; R31.3).

import { describe, expect, it } from "vitest";
import { SWIPE_DISTANCE_PX, SWIPE_FRACTION, classifySwipe, swipeThreshold } from "./swipe.ts";

describe("swipeThreshold", () => {
  it("is the fixed distance on a wide card, a fraction of a narrow card's width, and the fixed distance with no layout", () => {
    expect(swipeThreshold(1000)).toBe(SWIPE_DISTANCE_PX);
    expect(swipeThreshold(200)).toBe(200 * SWIPE_FRACTION);
    expect(swipeThreshold(0)).toBe(SWIPE_DISTANCE_PX);
  });
});

describe("classifySwipe", () => {
  const width = 320;
  const threshold = swipeThreshold(width);

  it("picks on a long enough drag right and skips on one left", () => {
    expect(classifySwipe({ dx: threshold, dy: 0, width })).toBe("pick");
    expect(classifySwipe({ dx: -threshold, dy: 10, width })).toBe("skip");
  });

  it("decides nothing for a short drag, a tap or a mostly vertical drag", () => {
    expect(classifySwipe({ dx: threshold - 1, dy: 0, width })).toBeNull();
    expect(classifySwipe({ dx: 0, dy: 0, width })).toBeNull();
    expect(classifySwipe({ dx: threshold + 10, dy: threshold + 11, width })).toBeNull();
  });

  it("decides nothing for non-finite travel", () => {
    expect(classifySwipe({ dx: Number.NaN, dy: 0, width })).toBeNull();
    expect(classifySwipe({ dx: Number.POSITIVE_INFINITY, dy: 0, width })).toBeNull();
  });
});
