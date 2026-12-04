// The health bar and the scoreboard (game restyle), rendered into
// happy-dom. The scoreboard's counts go through happy-dom's own
// localStorage; the motion check loads the real game.css.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ControllerState } from "../run/controller.ts";
import { emulateReducedMotion } from "../testing/emulation.ts";
import { EMPTY_SCOREBOARD, SCOREBOARD_KEY, readScoreboard, recordVerdict } from "./game.ts";
import { RESULT_DELAY_MS } from "../arcade/levels.ts";
import { HEALTH_FILL_MS, HealthBar } from "./health-bar.tsx";
import { Scoreboard } from "./scoreboard.tsx";

const GAME_CSS = readFileSync(join(import.meta.dirname, "game.css"), "utf8");
const clock = { pair: { a: "usgs-earthquakes", b: "poetrydb" }, startedAt: 0, deadlineAt: 300_000 } as const;
const alive: ControllerState = { status: "alive", runId: "r", attempt: 0, endedAt: 9, expectedResult: [], publish: "published", ...clock };
const buriedAt4: ControllerState = { status: "buried", runId: "r", attempt: 2, endedAt: 9, stage: "check", check: { number: 4, name: "button does something" }, errorType: "check-failed", errorText: "x", publish: "sending", ...clock };

afterEach(() => {
  localStorage.clear();
  for (const style of document.head.querySelectorAll("style[data-test-styles]")) style.remove();
});

function loadGameStyles(): void {
  const style = document.createElement("style");
  style.setAttribute("data-test-styles", "game");
  style.textContent = GAME_CSS;
  document.head.append(style);
}

const animationOf = (element: Element): string => {
  const computed = window.getComputedStyle(element);
  return computed.getPropertyValue("animation") || computed.getPropertyValue("animation-name");
};

describe("HealthBar", () => {
  it("draws six segments, flatlined at the failed check, with the words beside it", () => {
    render(<HealthBar state={buriedAt4} />);
    const bar = screen.getByTestId("health-bar");
    expect(bar.getAttribute("data-health")).toBe("flatline");
    expect(bar.getAttribute("data-failed-check")).toBe("4");
    expect(bar.getAttribute("data-passed")).toBe("3");
    expect(screen.getAllByTestId("health-segment").map((segment) => segment.getAttribute("data-segment"))).toEqual(["full", "full", "full", "flatline", "dead", "dead"]);
    expect(screen.getByTestId("health-text").textContent).toBe("Flatlined at check 4: button does something");
  });

  it("fills in 1.4 s and then holds full health on LEVEL 3 for at least a second before the result screen", () => {
    expect(HEALTH_FILL_MS).toBe(1_400);
    expect(RESULT_DELAY_MS - HEALTH_FILL_MS).toBeGreaterThanOrEqual(1_000);
  });

  it("fills its segments with an animation, and stands still under reduced motion", () => {
    loadGameStyles();
    const { unmount } = render(<HealthBar state={alive} />);
    for (const segment of screen.getAllByTestId("health-segment")) expect(animationOf(segment)).toMatch(/^health-fill /);
    unmount();
    emulateReducedMotion(true);
    render(<HealthBar state={alive} />);
    for (const segment of screen.getAllByTestId("health-segment")) expect(["", "none"]).toContain(animationOf(segment));
  });
});

describe("the scoreboard", () => {
  it("counts verdicts in localStorage and draws them", () => {
    expect(readScoreboard(localStorage)).toEqual(EMPTY_SCOREBOARD);
    recordVerdict(localStorage, "alive");
    recordVerdict(localStorage, "buried");
    const board = recordVerdict(localStorage, "alive");
    expect(board).toEqual({ alive: 2, buried: 1 });
    expect(JSON.parse(localStorage.getItem(SCOREBOARD_KEY) ?? "null")).toEqual({ alive: 2, buried: 1 });
    render(<Scoreboard board={readScoreboard(localStorage)} />);
    expect(screen.getByTestId("scoreboard-alive").textContent).toBe("02");
    expect(screen.getByTestId("scoreboard-buried").textContent).toBe("01");
  });

  it("reads a malformed or hostile value as zero", () => {
    for (const raw of ["not json", "null", "[]", '{"alive":-3,"buried":1.5}', '{"alive":"9"}']) {
      localStorage.setItem(SCOREBOARD_KEY, raw);
      expect(readScoreboard(localStorage)).toEqual(EMPTY_SCOREBOARD);
    }
    expect(readScoreboard(null)).toEqual(EMPTY_SCOREBOARD);
    expect(recordVerdict(null, "buried")).toEqual({ alive: 0, buried: 1 });
  });
});
