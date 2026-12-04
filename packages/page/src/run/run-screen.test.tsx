// The minimal run screen (task 23.1; R31.7, R32.3). The session it draws is
// tested end to end in session.test.ts; here: the screen's first render,
// its pure helpers, and that panel text is written with textContent only.
// The browser run of the whole screen is tests/e2e/run-screen.spec.ts.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOG } from "@its-alive/shared";
import type { ControllerState } from "./controller.ts";
import type { RunScreenEnvironment } from "./run-screen.tsx";
import { DECK_HINT } from "../deck/deck.tsx";
import { PLAY_AGAIN_AFTER_BURIAL, PLAY_AGAIN_PROMPT, PREPARING_SPECIMEN, RepairList, RunScreen, START_LABEL, VERDICT_COMING, describePublish, describeStatus, filingLabel, hudStatus, levelPrompt, morgueIntro, morgueStatus, playCheckBlips, playVerdictCue, reviveOf, tableIntro, tankMessage } from "./run-screen.tsx";

const NEVER: RunScreenEnvironment = {
  createHost: () => {
    throw new Error("effects do not run in a static render");
  },
  fetch: () => Promise.reject(new Error("no request in a static render")),
  media: {
    fetch: () => Promise.reject(new Error("no request")),
    decode: () => Promise.reject(new Error("no image")),
    createCanvas: () => {
      throw new Error("no canvas");
    },
  },
  clock: { now: () => 0, setTimer: () => 0, clearTimer: () => undefined },
};

const clock = { pair: { a: "usgs-earthquakes", b: "poetrydb" }, startedAt: 0, deadlineAt: 300_000 };

describe("the first render", () => {
  const html = renderToStaticMarkup(createElement(RunScreen, { environment: NEVER }));

  it("starts with the Deck on its first card and no pair, so there is no Start button yet", () => {
    const [first] = CATALOG;
    expect(html).toContain(`data-testid="deck-card" data-entry-id="${first?.id ?? ""}"`);
    expect(html).toContain('data-testid="deck-pick"');
    expect(html).toContain('data-testid="deck-skip"');
    expect(html).not.toContain('data-testid="start"');
  });

  it("draws three empty panels and the Locked_Frame embed exactly", () => {
    for (const section of ["requirements", "design", "code"]) expect(html).toMatch(new RegExp(`<pre [^>]*data-testid="panel-${section}-text"[^>]*></pre>`));
    expect(html).toContain(">REQUIREMENTS</h2>");
    expect(html).not.toContain('data-testid="inputs"');
    expect(html).toContain('<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" src="/frame" title="The lab&#x27;s locked frame"></iframe>');
    expect(html).toContain('data-status="idle"');
  });

  it("shows an empty scoreboard and an idle health bar without any storage", () => {
    expect(html).toContain('data-testid="scoreboard-alive">00<');
    expect(html).toContain('data-testid="scoreboard-buried">00<');
    expect(html).toContain('data-testid="health-bar" data-health="idle"');
  });

  it("puts the HUD and every scene inside the monitor's screen, with SCORE and HI at zero and dashes for the tries", () => {
    expect(html).toMatch(/^<div class="cabinet">/);
    expect(html).toContain('<main class="run-screen arcade screen"');
    expect(html).toContain('data-testid="hud-score">000000<');
    expect(html).toContain('data-testid="hud-high">000000<');
    expect(html).toContain(">TRY -/3 · CONTINUES -<");
    // The monitor's effects are decoration: hidden from assistive tech.
    expect(html).toContain('<div class="screen-fx" aria-hidden="true">');
  });
});

describe("filingLabel", () => {
  it("says FILING…, FILED or FILING FAILED, and nothing before a verdict", () => {
    const alive: ControllerState = { status: "alive", runId: "r", attempt: 0, endedAt: 9, expectedResult: [], publish: "published", ...clock };
    expect(filingLabel(alive)).toBe("Filed");
    expect(filingLabel({ ...alive, publish: "sending" })).toBe("Filing…");
    expect(filingLabel({ ...alive, publish: "refused" })).toBe("Filing failed");
    expect(filingLabel({ ...alive, publish: "failed" })).toBe("Filing failed");
    expect(filingLabel({ ...alive, publish: "none" })).toBeNull();
    expect(filingLabel({ status: "idle" })).toBeNull();
  });
});

describe("tankMessage", () => {
  it("says the tank is charging while the Run is under way", () => {
    expect(tankMessage("active", false)).toBe("Charging…");
  });

  it("says the specimen stopped when the creature's player failed", () => {
    expect(tankMessage("alive", true, true)).toBe("Specimen stopped");
  });

  it("keeps the overlay, preparing the specimen, between ALIVE and the creature being drawn, so the tank is never an empty box", () => {
    expect(tankMessage("alive", false)).toBe(PREPARING_SPECIMEN);
    expect(PREPARING_SPECIMEN).toBe("Preparing specimen…");
  });

  it("removes the overlay once the creature is drawn", () => {
    expect(tankMessage("alive", true)).toBeNull();
  });

  it("says the tank is empty before a Run and NO SIGNAL after a burial", () => {
    expect(tankMessage("idle", false)).toBe("Tank empty");
    expect(tankMessage("buried", false)).toBe("No signal");
  });

  it("draws the overlay in the first render, outside the iframe", () => {
    const html = renderToStaticMarkup(createElement(RunScreen, { environment: NEVER }));
    expect(html).toContain('<p class="run-screen__tank-empty" data-testid="tank-message" aria-hidden="true">Tank empty</p>');
  });
});

describe("tableIntro", () => {
  it("says to watch the model while the Run is under way, and reads as lab notes in the past tense once it has ended", () => {
    const active: ControllerState = { status: "active", stage: "generate", attempt: 0, runId: "r", ...clock };
    const alive: ControllerState = { status: "alive", runId: "r", attempt: 1, endedAt: 9, expectedResult: [], publish: "published", ...clock };
    const buried: ControllerState = { status: "buried", runId: "r", attempt: 0, endedAt: 9, stage: "fetch", check: null, errorType: "fetch-failed", errorText: "x", publish: "published", ...clock };
    expect(tableIntro({ status: "idle" })).toBe("Watch the model write it. A failed attempt earns a REVIVE.");
    expect(tableIntro(active)).toBe("Watch the model write it. A failed attempt earns a REVIVE.");
    expect(tableIntro(alive)).toBe("What the model wrote. A failed attempt earned a REVIVE.");
    expect(tableIntro(buried)).toBe("What the model wrote. A failed attempt earned a REVIVE.");
  });
});

describe("RepairList", () => {
  it("draws one item per repair with its Attempt, kind and failed check, for the e2e spec and the gate script", () => {
    const html = renderToStaticMarkup(
      createElement(RepairList, {
        repairs: [
          { attempt: 1, kind: "format", check: null, label: "Repair 1: format" },
          { attempt: 2, kind: "check", check: 4, label: "Repair 2: button does something" },
        ],
      }),
    );
    expect(html).toBe(
      '<ol class="run-screen__repairs" data-testid="repairs" aria-label="Repairs">' +
        '<li class="game-revive" data-testid="repair" data-attempt="1" data-kind="format" data-check="">' +
        '<span class="game-revive__tag">REVIVE 1</span><span class="game-revive__failed">failed: format</span><span class="game-revive__level">→ ATTEMPT 2 OF 3</span></li>' +
        '<li class="game-revive" data-testid="repair" data-attempt="2" data-kind="check" data-check="4">' +
        '<span class="game-revive__tag">REVIVE 2</span><span class="game-revive__failed">failed: button does something</span><span class="game-revive__level">→ ATTEMPT 3 OF 3</span></li></ol>',
    );
  });
});

describe("reviveOf", () => {
  it("titles the panels' repair label REVIVE n · WHAT FAILED from the repair it belongs to", () => {
    const repairs = [
      { attempt: 1, kind: "parse", check: null, label: "Repair 1: parse check" },
      { attempt: 2, kind: "check", check: 4, label: "Repair 2: button does something" },
    ] as const;
    expect(reviveOf(repairs.slice(0, 1), "Repair 1: parse check")).toBe("REVIVE 1 · PARSE CHECK");
    expect(reviveOf(repairs, "Repair 2: button does something")).toBe("REVIVE 2 · BUTTON DOES SOMETHING");
    expect(reviveOf([], "Repair 1: format")).toBe("Repair 1: format");
  });
});

describe("describeStatus and describePublish", () => {
  const cases: [ControllerState, string][] = [
    [{ status: "idle" }, "Pick two cards: swipe right or press Pick, swipe left or press Skip."],
    [{ status: "active", stage: "generate", attempt: 0, runId: "r", ...clock }, "The model is writing the creature…"],
    [{ status: "active", stage: "check", attempt: 2, runId: "r", ...clock }, "Checking whether it lives (repair 2)…"],
    [{ status: "alive", runId: "r", attempt: 1, endedAt: 9, expectedResult: [], publish: "published", ...clock }, "IT'S ALIVE! It passed all six checks on attempt 2."],
    [
      { status: "buried", runId: "r", attempt: 2, endedAt: 9, stage: "check", check: { number: 4, name: "button does something" }, errorType: "check-failed", errorText: "x", publish: "sending", ...clock },
      "Died on the six checks: check 4, button does something.",
    ],
    [{ status: "buried", runId: null, attempt: 0, endedAt: 9, stage: "fetch", check: null, errorType: "out-of-quota", errorText: "x", publish: "none", ...clock }, "Died exhuming the data."],
  ];
  it.each(cases)("%j", (state, text) => {
    expect(describeStatus(state)).toBe(text);
  });

  it("files the Run in the lab's records, promises no page the Page does not have, and gives the Server's refusal", () => {
    const alive: ControllerState = { status: "alive", runId: "r", attempt: 0, endedAt: 9, expectedResult: [], publish: "published", ...clock };
    expect(describePublish(alive, null)).toBe("Filed in the lab's records.");
    expect(describePublish({ ...alive, publish: "sending" }, null)).toBe("Filing it in the lab's records…");
    expect(describePublish({ ...alive, publish: "refused" }, "409 claim-mismatch")).toBe("The lab did not file it: 409 claim-mismatch");
    expect(describePublish({ status: "idle" }, null)).toBeNull();
    for (const publish of ["sending", "published", "refused", "failed"] as const) expect(describePublish({ ...alive, publish }, "x")).not.toMatch(/Gallery|Graveyard/);
  });
});

describe("the verdict's sound", () => {
  const alive: ControllerState = { status: "alive", runId: "r", attempt: 0, endedAt: 9, expectedResult: [], publish: "published", ...clock };
  const buriedAt4: ControllerState = { status: "buried", runId: "r", attempt: 2, endedAt: 9, stage: "check", check: { number: 4, name: "button does something" }, errorType: "check-failed", errorText: "x", publish: "sending", ...clock };

  it("plays the check blips with the HP bar and keeps the fanfare or GAME OVER for the result screen", () => {
    const calls: string[] = [];
    const sound = {
      playChecks: (count: number, finale: string | null) => calls.push(`checks ${String(count)} ${String(finale)}`),
      play: (effect: string) => calls.push(`play ${effect}`),
    };
    playCheckBlips(sound, alive);
    playCheckBlips(sound, buriedAt4);
    expect(calls).toEqual(["checks 6 null", "checks 3 null"]);
    calls.length = 0;
    playVerdictCue(sound, alive);
    playVerdictCue(sound, buriedAt4);
    playVerdictCue(sound, { status: "idle" });
    expect(calls).toEqual(["play alive", "play gameover"]);
  });
});

describe("the Morgue's prompt and HUD line", () => {
  it("asks for Pick and Skip until two cards are on the slab, and names Start experiment only once it is there", () => {
    const idle: ControllerState = { status: "idle" };
    expect([0, 1, 2].map((picks) => levelPrompt("morgue", idle, picks))).toEqual(["Insert two specimens", "Insert one more specimen", "Pair ready"]);
    expect(hudStatus("morgue", idle, false, 0)).not.toContain("Start experiment");
    expect(hudStatus("morgue", idle, false, 1)).not.toContain("Start experiment");
    expect(hudStatus("morgue", idle, false, 1)).toContain("Pick one more");
    expect(hudStatus("morgue", idle, false, 2)).toBe("Pair ready. Press Start experiment.");
    expect(morgueStatus(2)).toBe("Pair ready. Press Start experiment.");
  });

  it("swaps the swipe tutorial for what to do with a full slab, and names the button by its one label", () => {
    const idle: ControllerState = { status: "idle" };
    expect(morgueIntro(idle, 0)).toBe(DECK_HINT);
    expect(morgueIntro(idle, 1)).toBe(DECK_HINT);
    expect(morgueIntro(idle, 2)).toBe("Press Start experiment. Replace B swaps the second card.");
    expect(START_LABEL).toBe("Start experiment");
    expect(morgueStatus(2)).toContain(`Press ${START_LABEL}.`);
  });

  it("says a Run is under way instead of asking for specimens while one runs", () => {
    const active: ControllerState = { status: "active", stage: "generate", attempt: 0, runId: "r", ...clock };
    expect(levelPrompt("morgue", active, 2)).toBe("Experiment under way");
    expect(hudStatus("morgue", active, false, 2)).toBe("The model is writing the creature…");
  });
});

describe("hudStatus", () => {
  const alive: ControllerState = { status: "alive", runId: "r", attempt: 1, endedAt: 9, expectedResult: [], publish: "published", ...clock };
  const buried: ControllerState = { status: "buried", runId: "r", attempt: 0, endedAt: 9, stage: "fetch", check: null, errorType: "fetch-failed", errorText: "B (quotable): HTTP 530", publish: "published", ...clock };

  it("waits for the result screen, then prompts PLAY AGAIN there instead of repeating the verdict", () => {
    expect(hudStatus("jolt", alive, false)).toBe(VERDICT_COMING);
    expect(hudStatus("result", alive, true)).toBe(PLAY_AGAIN_PROMPT);
    expect(hudStatus("table", alive, true)).toBe("IT'S ALIVE! It passed all six checks on attempt 2.");
    expect(hudStatus("result", buried, true)).toBe(`Died exhuming the data. ${PLAY_AGAIN_AFTER_BURIAL}`);
  });
});
