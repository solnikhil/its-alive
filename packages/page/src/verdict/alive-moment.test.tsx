// The ALIVE moment and the burial scene (task 26.3; R34.1-R34.4, R22.9,
// R40.4), rendered into happy-dom. The motion checks load the real
// verdict.css into the document, so happy-dom's style engine evaluates its
// prefers-reduced-motion query against the emulated preference.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ALIVE_CHECK_NAMES, ALIVE_CHECK_NUMBERS } from "@its-alive/shared";
import type { BuriedState } from "../run/controller.ts";
import { emulateReducedMotion } from "../testing/emulation.ts";
import { AliveBadge, CELEBRATION_MS, CELEBRATION_WORDS, Celebration, aliveSummary, attemptSummary } from "./alive-moment.tsx";
import { BurialScene } from "./burial-scene.tsx";

const VERDICT_CSS = readFileSync(join(import.meta.dirname, "verdict.css"), "utf8");

/** A clock the test moves by hand, like the session's. */
function manualClock() {
  let now = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  let nextId = 1;
  return {
    setTimer(callback: () => void, ms: number): unknown {
      const id = nextId++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimer(handle: unknown): void {
      if (typeof handle === "number") timers.delete(handle);
    },
    advance(ms: number): void {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          act(() => {
            timer.callback();
          });
        }
      }
    },
    pending: () => timers.size,
  };
}

function loadVerdictStyles(): void {
  const style = document.createElement("style");
  style.setAttribute("data-test-styles", "verdict");
  style.textContent = VERDICT_CSS;
  document.head.append(style);
}

afterEach(() => {
  for (const style of document.head.querySelectorAll("style[data-test-styles]")) style.remove();
});

/** The computed `animation` (happy-dom keeps the shorthand as written and does not expand it into animation-name). */
const animationOf = (element: Element): string => {
  const computed = window.getComputedStyle(element);
  return computed.getPropertyValue("animation") || computed.getPropertyValue("animation-name");
};

describe("the celebration (R34.1)", () => {
  it("shows IT'S ALIVE! outside any frame and leaves after CELEBRATION_MS, which is at most 3 s", () => {
    const clock = manualClock();
    render(<Celebration clock={clock} />);
    const celebration = screen.getByTestId("celebration");
    expect(within(celebration).getByText(CELEBRATION_WORDS)).toBeTruthy();
    expect(celebration.closest("iframe")).toBeNull();
    expect(CELEBRATION_MS).toBeLessThanOrEqual(3_000);

    clock.advance(CELEBRATION_MS - 1);
    expect(screen.queryByTestId("celebration")).not.toBeNull();
    clock.advance(1);
    expect(screen.queryByTestId("celebration")).toBeNull();
    expect(clock.pending()).toBe(0);
  });

  it("clears its timer when it leaves the page early", () => {
    const clock = manualClock();
    const { unmount } = render(<Celebration clock={clock} />);
    expect(clock.pending()).toBe(1);
    unmount();
    expect(clock.pending()).toBe(0);
  });

  it("times every animation in verdict.css to at most 3 s", () => {
    const durations = [...VERDICT_CSS.matchAll(/animation:\s*[\w-]+\s+([\d.]+)(m?s)/g)].map(([, value, unit]) => Number(value) * (unit === "ms" ? 1 : 1000));
    expect(durations.length).toBeGreaterThanOrEqual(4);
    for (const duration of durations) expect(duration).toBeLessThanOrEqual(3_000);
    expect(durations).toContain(CELEBRATION_MS);
  });

  it("animates the words when the visitor has no reduced-motion preference", () => {
    loadVerdictStyles();
    render(<Celebration clock={manualClock()} />);
    const celebration = screen.getByTestId("celebration");
    expect(celebration.getAttribute("data-motion")).toBe("full");
    expect(animationOf(within(celebration).getByText(CELEBRATION_WORDS))).toBe(`lab-wake ${String(CELEBRATION_MS / 1000)}s ease-out both`);
  });
});

describe("reduced motion (R34.2)", () => {
  it("draws the celebration static: data-motion reduced and no animation on any part of it", () => {
    emulateReducedMotion(true);
    loadVerdictStyles();
    render(<Celebration clock={manualClock()} />);
    const celebration = screen.getByTestId("celebration");
    expect(celebration.getAttribute("data-motion")).toBe("reduced");
    for (const element of [celebration, ...celebration.querySelectorAll("*")]) expect(["", "none"]).toContain(animationOf(element));
    // Still the same words, with their static glow.
    expect(within(celebration).getByText(CELEBRATION_WORDS)).toBeTruthy();
  });

  it("turns the celebration's animations off under the media query even where data-motion says full", () => {
    // The stylesheet alone, without React: markup that asks for full motion.
    emulateReducedMotion(true);
    loadVerdictStyles();
    const celebration = document.createElement("div");
    celebration.className = "celebration";
    celebration.setAttribute("data-motion", "full");
    const words = document.createElement("p");
    words.className = "celebration__words";
    const bolt = document.createElement("span");
    bolt.className = "celebration__bolt celebration__bolt--left";
    celebration.append(bolt, words);
    document.body.append(celebration);
    for (const element of [celebration, words, bolt]) expect(animationOf(element)).toBe("none");
    celebration.remove();
  });

  it("would animate that same markup without the preference, so the check above is not vacuous", () => {
    loadVerdictStyles();
    const celebration = document.createElement("div");
    celebration.className = "celebration";
    celebration.setAttribute("data-motion", "full");
    const words = document.createElement("p");
    words.className = "celebration__words";
    celebration.append(words);
    document.body.append(celebration);
    expect(animationOf(words)).toMatch(/^lab-wake /);
    expect(animationOf(celebration)).toMatch(/^lab-fade /);
    celebration.remove();
  });

  it("keeps the Tombstone still, where it otherwise rises", () => {
    loadVerdictStyles();
    const { unmount } = render(<BurialScene state={buried({})} />);
    expect(animationOf(screen.getByTestId("tombstone"))).toMatch(/^lab-rise /);
    unmount();
    emulateReducedMotion(true);
    render(<BurialScene state={buried({})} />);
    expect(["", "none"]).toContain(animationOf(screen.getByTestId("tombstone")));
  });
});

describe("the ALIVE badge (R34.3)", () => {
  it("lists the six checks, each passed, in order", () => {
    render(<AliveBadge attempt={1} />);
    const badge = screen.getByTestId("alive");
    expect(badge.getAttribute("data-attempt")).toBe("1");
    const checks = within(badge).getAllByTestId("alive-check");
    expect(checks.map((check) => check.getAttribute("data-check"))).toEqual(ALIVE_CHECK_NUMBERS.map(String));
    expect(checks.map((check) => check.textContent)).toEqual(ALIVE_CHECK_NUMBERS.map((n) => `✓ ${String(n)}. ${ALIVE_CHECK_NAMES[n]}: passed`));
    expect(within(badge).getByTestId("alive-summary").textContent).toBe("All six checks, after one repair.");
  });

  it("says what came alive: the pair by the Deck's card names and the outcome", () => {
    render(<AliveBadge attempt={1} pair={{ a: "sunrise-sunset", b: "cleveland-art" }} />);
    expect(screen.getByTestId("alive-summary").textContent).toBe("Sunrise-Sunset + Cleveland Museum of Art: all six checks, after one repair.");
  });

  it("opens the certificate with the six checks and the attempt summary, and closes it with focus back on its button", () => {
    render(<AliveBadge attempt={1} />);
    const open = screen.getByTestId("open-certificate");
    open.focus();
    fireEvent.click(open);
    const dialog = screen.getByTestId("dialog-certificate");
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(within(dialog).getByText(attemptSummary(1))).toBeTruthy();
    expect(attemptSummary(1)).toBe("Lived on attempt 2 of 3 (1 revive used).");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(document.activeElement).toBe(open);
  });

  it("says first try, or how many repairs it took", () => {
    expect(aliveSummary(0, { a: "usgs-earthquakes", b: "poetrydb" })).toBe("USGS Earthquakes + PoetryDB: all six checks, first try.");
    expect(aliveSummary(2, null)).toBe("All six checks, after 2 repairs.");
  });
});

function buried(overrides: Partial<BuriedState>): BuriedState {
  return {
    status: "buried",
    runId: "run-1",
    attempt: 2,
    endedAt: 9,
    stage: "check",
    check: { number: 4, name: "button does something" },
    errorType: "check-failed",
    errorText: "pressing button 1 changed nothing",
    publish: "sending",
    pair: { a: "usgs-earthquakes", b: "poetrydb" },
    startedAt: 0,
    deadlineAt: 300_000,
    ...overrides,
  };
}

describe("the burial scene (R34.4, R22.9)", () => {
  it("shows the Tombstone with the pair, the epitaph, what failed, the Stage, the failed check and the full error text, as text", () => {
    const errorText = `${"x".repeat(3_000)}<img src=x onerror="alert(1)"><script>alert(2)</script>`;
    render(<BurialScene state={buried({ errorText })} />);
    const tombstone = screen.getByTestId("tombstone");
    expect(tombstone.getAttribute("data-error-type")).toBe("check-failed");
    expect(tombstone.getAttribute("data-check")).toBe("4");
    expect(within(tombstone).getByRole("heading", { name: "Here lies USGS Earthquakes + PoetryDB" })).toBeTruthy();
    expect(screen.getByTestId("tombstone-epitaph").textContent).toBe("Died on the six checks");
    expect(screen.getByTestId("tombstone-why").textContent).toBe("Check 4 (button does something) failed: pressing a button changed nothing else on screen.");
    expect(screen.getByTestId("tombstone-stage").textContent).toBe("Stage: check");
    expect(screen.getByTestId("tombstone-check").textContent).toBe("Failed check 4: button does something");
    const error = screen.getByTestId("tombstone-error");
    expect(error.textContent).toBe(errorText);
    expect(error.children).toHaveLength(0);
    expect(document.querySelectorAll("img, script")).toHaveLength(0);
    expect(tombstone.closest("iframe")).toBeNull();
  });

  it("names no check when the burial has none, and leaves what to do next to the result screen's PLAY AGAIN", () => {
    render(<BurialScene state={buried({ runId: null, stage: "fetch", check: null, errorType: "out-of-quota", errorText: "The lab is out of sparks for today." })} />);
    expect(screen.queryByTestId("tombstone-check")).toBeNull();
    expect(screen.getByTestId("tombstone").getAttribute("data-check")).toBe("");
    expect(screen.getByTestId("tombstone-stage").textContent).toBe("Stage: fetch");
    expect(screen.getByTestId("tombstone-epitaph").textContent).toBe("Died exhuming the data");
    expect(screen.getByTestId("tombstone-why").textContent).toBe("Out of quota.");
    // No chip on the stone's grass repeating PLAY AGAIN's instruction.
    expect(document.body.textContent).not.toMatch(/try again/i);
    expect(document.querySelector(".burial__ground")).toBeNull();
    // No page the Page does not have: the Gallery and the Graveyard are not promised.
    expect(document.body.textContent).not.toMatch(/goes to the Graveyard|Published to/);
  });

  it("puts BURIED · the failed check and [n]/6 passed on the stone, and the full error only in the cause of death", () => {
    render(<BurialScene state={buried({})} />);
    const tombstone = screen.getByTestId("tombstone");
    expect(within(tombstone).getByText("3/6 passed")).toBeTruthy();
    expect(within(tombstone).getByTestId("verdict-stamp").textContent).toBe("Buried");
    expect(within(tombstone).queryByTestId("tombstone-error")).toBeNull();
    expect(screen.getByTestId("dialog-cause").contains(screen.getByTestId("tombstone-error"))).toBe(true);
    expect(screen.getByTestId("dialog-cause").hasAttribute("open")).toBe(false);
  });

  it("names the dead card that did not answer at fetch, by its Deck name", () => {
    render(<BurialScene state={buried({ stage: "fetch", check: null, errorType: "fetch-failed", errorText: "B (quotable): HTTP 530 <none>", pair: { a: "usgs-earthquakes", b: "quotable" } })} />);
    expect(screen.getByRole("heading", { name: "Here lies USGS Earthquakes + Quotable" })).toBeTruthy();
    expect(screen.getByTestId("tombstone-why").textContent).toBe("Card B, Quotable, did not answer, so there was nothing to stitch.");
    expect(screen.getByTestId("tombstone-error").textContent).toBe("B (quotable): HTTP 530 <none>");
  });
});
