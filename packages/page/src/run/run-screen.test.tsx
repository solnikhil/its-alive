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
import { PICKABLE, RepairList, RunScreen, defaultPair, describePublish, describeStatus, writePanelText } from "./run-screen.tsx";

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

  it("offers every Catalog entry in both selects, marking Dead_Cards, starting on the first two Live_Cards", () => {
    expect(PICKABLE).toHaveLength(CATALOG.length);
    expect(html.match(/<option /g)).toHaveLength(CATALOG.length * 2);
    for (const entry of CATALOG.filter((candidate) => !candidate.alive)) expect(html).toContain(`${entry.name} (dead)`);
    const { a, b } = defaultPair();
    expect(a).not.toBe(b);
    expect(CATALOG.find((entry) => entry.id === a)?.alive).toBe(true);
    expect(html).toContain('data-testid="pick-a"');
    expect(html).toContain('data-testid="start"');
  });

  it("draws three empty panels and the Locked_Frame embed exactly", () => {
    for (const section of ["requirements", "design", "code"]) expect(html).toContain(`<pre data-testid="panel-${section}-text"></pre>`);
    expect(html).toContain("<h2>REQUIREMENTS</h2>");
    expect(html).toContain('<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" src="/frame" title="The lab&#x27;s locked frame"></iframe>');
    expect(html).toContain('data-status="idle"');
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
        '<li data-testid="repair" data-attempt="1" data-kind="format" data-check="">Repair 1: format</li>' +
        '<li data-testid="repair" data-attempt="2" data-kind="check" data-check="4">Repair 2: button does something</li></ol>',
    );
  });
});

describe("writePanelText (R32.3)", () => {
  it("sets textContent, so markup in the model's text stays text", () => {
    const element = {
      textContent: "" as string | null,
      set innerHTML(_value: string) {
        throw new Error("panels must not use innerHTML");
      },
    };
    writePanelText(element, "<img src=x onerror=alert(1)>");
    expect(element.textContent).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("describeStatus and describePublish", () => {
  const cases: [ControllerState, string][] = [
    [{ status: "idle" }, "Pick two cards and press Start."],
    [{ status: "active", stage: "generate", attempt: 0, runId: "r", ...clock }, "The model is writing the creature…"],
    [{ status: "active", stage: "check", attempt: 2, runId: "r", ...clock }, "Checking whether it lives (repair 2)…"],
    [{ status: "alive", runId: "r", attempt: 1, endedAt: 9, expectedResult: [], publish: "published", ...clock }, "IT'S ALIVE! It passed all six checks on attempt 2."],
    [
      { status: "buried", runId: "r", attempt: 2, endedAt: 9, stage: "check", check: { number: 4, name: "button does something" }, errorType: "check-failed", errorText: "x", publish: "sending", ...clock },
      'Buried at check, check 4 "button does something".',
    ],
    [{ status: "buried", runId: null, attempt: 0, endedAt: 9, stage: "fetch", check: null, errorType: "out-of-quota", errorText: "x", publish: "none", ...clock }, "Buried at fetch."],
  ];
  it.each(cases)("%j", (state, text) => {
    expect(describeStatus(state)).toBe(text);
  });

  it("names the Gallery or the Graveyard and the Server's refusal", () => {
    const alive: ControllerState = { status: "alive", runId: "r", attempt: 0, endedAt: 9, expectedResult: [], publish: "published", ...clock };
    expect(describePublish(alive, null)).toBe("Published to the Gallery.");
    expect(describePublish({ ...alive, publish: "refused" }, "409 claim-mismatch")).toBe("The Server did not publish it: 409 claim-mismatch");
    expect(describePublish({ status: "idle" }, null)).toBeNull();
  });
});
