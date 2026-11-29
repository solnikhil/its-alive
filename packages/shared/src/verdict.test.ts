import { describe, expect, it } from "vitest";

import { HARNESS_LIMITS } from "./creature-contract.ts";
import type { Block } from "./types.ts";
import {
  checkExecutions,
  decideVerdict,
  liveResult,
  sameBlocks,
  VerdictInputError,
  type ButtonExecution,
  type ChecksOutcome,
  type ExecutionFault,
  type ExecutionRecord,
  type ReplayRecord,
  type VerdictFailure,
  type VerdictInput,
} from "./verdict.ts";

// The records below are what a host would observe for a "Tremor Bard"-style
// creature: A is an earthquake feed with an image URL, B a poem. Each view
// is the one a correct creature computes from the samples it was given.

const IMG_1 = "https://images.example.org/quake-1.jpg";
const IMG_2 = "https://images.example.org/quake-2.jpg";

const samples = {
  first: { A: { mag: 2, img: IMG_1 }, B: { lines: ["I met a traveller", "from an antique land"] } },
  second: { A: { mag: 5, img: IMG_2 }, B: { lines: ["Who said", "two vast legs"] } },
} as const;

function view(mag: number, img: string, line: string, page = 0): Block[] {
  return [
    { kind: "title", text: "Tremor Bard", shake: mag / 10 },
    { kind: "stat", label: "Magnitude", value: mag, unit: "M" },
    { kind: "image", src: img, alt: "the quake" },
    { kind: "list", items: [line] },
    { kind: "text", text: `Verse ${String(page + 1)}` },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}

function exec(value: unknown, overrides: Partial<ExecutionRecord> = {}): ExecutionRecord {
  return { fetchLog: [], faults: [], elapsedMs: 40, view: { value }, ...overrides };
}

type GoodInput = VerdictInput & {
  readonly aSwapped: ExecutionRecord;
  readonly bSwapped: ExecutionRecord;
  readonly buttons: readonly [ButtonExecution];
};

function goodInput(): GoodInput {
  return {
    samples,
    base: exec(view(2, IMG_1, "I met a traveller"), { fetchLog: ["A", "B"] }),
    aSwapped: exec(view(5, IMG_2, "I met a traveller"), { fetchLog: ["A", "B"] }),
    bSwapped: exec(view(2, IMG_1, "Who said"), { fetchLog: ["A", "B"] }),
    buttons: [{ action: "next", execution: exec(view(2, IMG_1, "from an antique land", 1)) }],
  };
}

function goodReplay(input: VerdictInput = goodInput()): ReplayRecord {
  return { kind: "ran", base: input.base, buttons: input.buttons };
}

function failed(outcome: ChecksOutcome | ReturnType<typeof decideVerdict>): VerdictFailure {
  if (!("alive" in outcome) || outcome.alive) throw new Error(`expected a failure, got ${JSON.stringify(outcome)}`);
  expect(outcome.errorText.length).toBeGreaterThan(0);
  expect(outcome.errorText.length).toBeLessThanOrEqual(HARNESS_LIMITS.maxErrorMessageChars);
  return outcome;
}

const fault = (kind: ExecutionFault["kind"], message = "boom"): ExecutionFault => ({ kind, message, fn: "setup" });

describe("a working creature", () => {
  it("passes checks 1–5", () => {
    expect(checkExecutions(goodInput())).toEqual({ passed: true });
  });

  it("is ALIVE when the replay matches", () => {
    expect(decideVerdict(goodInput(), goodReplay())).toEqual({ alive: true });
  });

  it("builds the live Result as the base view then each button view", () => {
    const input = goodInput();
    expect(liveResult(input)).toEqual([view(2, IMG_1, "I met a traveller"), view(2, IMG_1, "from an antique land", 1)]);
  });

  it("accepts fetches in either order", () => {
    const input = { ...goodInput(), base: { ...goodInput().base, fetchLog: ["B", "A"] as const } };
    expect(checkExecutions(input)).toEqual({ passed: true });
  });
});

describe("check 1: both inputs read", () => {
  it.each([
    [[], /fetched A 0 times and B 0 times \(no requests\)/],
    [["A"], /fetched A once and B 0 times/],
    [["A", "A", "B"], /fetched A 2 times and B once \(requests in order: A, A, B\)/],
    [["A", "B", "B"], /fetched A once and B 2 times/],
  ] as const)("fails for Fetch_Log %j", (fetchLog, text) => {
    const input = goodInput();
    const result = failed(checkExecutions({ ...input, base: { ...input.base, fetchLog } }));
    expect(result.check).toEqual({ number: 1, name: "both inputs read" });
    expect(result.errorType).toBe("check-failed");
    expect(result.errorText).toMatch(text);
  });

  it("looks only at the base Execution's Fetch_Log", () => {
    const input = goodInput();
    expect(checkExecutions({ ...input, aSwapped: { ...input.aSwapped, fetchLog: [] } })).toEqual({ passed: true });
  });
});

describe("check 2: shows something real", () => {
  it("fails when the base view shows undefined", () => {
    const blocks = view(2, IMG_1, "I met a traveller");
    blocks[1] = { kind: "stat", label: "Magnitude", value: undefined as unknown as number };
    const input = { ...goodInput(), base: exec(blocks, { fetchLog: ["A", "B"] }) };
    const result = failed(checkExecutions(input));
    expect(result.check).toEqual({ number: 2, name: "shows something real" });
    expect(result.errorType).toBe("invalid-blocks");
    expect(result.errorText).toContain("the first call");
    expect(result.errorText).toContain("$[1].value");
  });

  it("fails when view returns undefined, with no button executions supplied", () => {
    const input = { ...goodInput(), base: exec(undefined, { fetchLog: ["A", "B"] }), buttons: [] };
    expect(failed(checkExecutions(input)).check.number).toBe(2);
  });

  it("fails when a swapped view is invalid, so check 3 cannot pass trivially", () => {
    const input = { ...goodInput(), bSwapped: exec([]) };
    const result = failed(checkExecutions(input));
    expect(result.check.number).toBe(2);
    expect(result.errorText).toContain("B's second sample");
  });

  it("checks a swapped view's image against the samples that Execution read", () => {
    // IMG_1 is only in A's first sample, which the A-swapped call never saw.
    const input = { ...goodInput(), aSwapped: exec(view(5, IMG_1, "I met a traveller")) };
    const result = failed(checkExecutions(input));
    expect(result.check.number).toBe(2);
    expect(result.errorText).toContain("image-src-unknown");
  });

  it("fails when a button's view is invalid", () => {
    const blocks = view(2, IMG_1, "x").filter((b) => b.kind !== "title");
    const input = { ...goodInput(), buttons: [{ action: "next", execution: exec(blocks) }] };
    const result = failed(checkExecutions(input));
    expect(result.check.number).toBe(2);
    expect(result.errorText).toContain('button 1 ("Next verse", action "next")');
  });
});

describe("check 3: both inputs matter", () => {
  it("fails when swapping A changes nothing", () => {
    const input = { ...goodInput(), samples: { ...samples, second: { ...samples.second, A: { mag: 5, img: IMG_1 } } } };
    const result = failed(checkExecutions({ ...input, aSwapped: exec(view(2, IMG_1, "I met a traveller")) }));
    expect(result.check).toEqual({ number: 3, name: "both inputs matter" });
    expect(result.errorText).toMatch(/sample A replaced/);
    expect(result.errorText).toMatch(/depend on values read from A$/);
  });

  it("fails when swapping B changes nothing", () => {
    const result = failed(checkExecutions({ ...goodInput(), bSwapped: exec(view(2, IMG_1, "I met a traveller")) }));
    expect(result.check.number).toBe(3);
    expect(result.errorText).toMatch(/sample B replaced/);
  });

  it("ignores key order inside a Block", () => {
    const base = view(2, IMG_1, "I met a traveller");
    const reordered = base.map((block) => Object.fromEntries(Object.entries(block).reverse()));
    const input = { ...goodInput(), bSwapped: exec(reordered) };
    expect(failed(checkExecutions(input)).check.number).toBe(3);
  });

  it("counts a change in shake alone as a change", () => {
    const changed = view(2, IMG_1, "I met a traveller");
    changed[0] = { kind: "title", text: "Tremor Bard", shake: 0.9 };
    expect(checkExecutions({ ...goodInput(), bSwapped: exec(changed) })).toEqual({ passed: true });
  });

  it("counts a change in Block order as a change", () => {
    const base = view(2, IMG_1, "I met a traveller");
    const swapped = [base[0], base[2], base[1], ...base.slice(3)] as Block[];
    expect(checkExecutions({ ...goodInput(), bSwapped: exec(swapped) })).toEqual({ passed: true });
  });

  it("compares image Blocks by src", () => {
    const other = view(2, IMG_2, "I met a traveller");
    const input: VerdictInput = {
      ...goodInput(),
      samples: { ...samples, second: { ...samples.second, B: { lines: ["Who said"], img: IMG_2 } } },
      bSwapped: exec(other),
    };
    // Only the image src differs from the base view, and that is a change.
    expect(checkExecutions(input)).toEqual({ passed: true });
  });
});

describe("check 4: button does something", () => {
  const base = view(2, IMG_1, "I met a traveller");

  function withButtons(blocks: Block[], buttons: ButtonExecution[]): VerdictInput {
    return { ...goodInput(), base: exec(blocks, { fetchLog: ["A", "B"] }), buttons };
  }

  it("fails when the button's action changes nothing", () => {
    const result = failed(checkExecutions(withButtons(base, [{ action: "next", execution: exec(base) }])));
    expect(result.check).toEqual({ number: 4, name: "button does something" });
    expect(result.errorText).toContain('pressing button 1 ("Next verse", action "next")');
  });

  it("fails when only the pressed button's own label changes", () => {
    const after = [...base.slice(0, 5), { kind: "button", label: "Pressed!", action: "next" }] as Block[];
    expect(failed(checkExecutions(withButtons(base, [{ action: "next", execution: exec(after) }]))).check.number).toBe(4);
  });

  it("fails when the pressed button only moves", () => {
    const after = [base[0], base[5], ...base.slice(1, 5)] as Block[];
    expect(failed(checkExecutions(withButtons(base, [{ action: "next", execution: exec(after) }]))).check.number).toBe(4);
  });

  it("passes when other Blocks are reordered", () => {
    const after = [base[0], base[3], base[1], base[2], base[4], base[5]] as Block[];
    expect(checkExecutions(withButtons(base, [{ action: "next", execution: exec(after) }]))).toEqual({ passed: true });
  });

  it("passes when the pressed button turns into a new non-button Block", () => {
    const two = [...base.slice(0, 5), { kind: "button", label: "Back", action: "back" }, base[5]] as Block[];
    const back = two.map((b) => (b.kind === "text" ? { ...b, text: "Verse 0" } : b));
    const after = [...two.slice(0, 6), { kind: "text", text: "The verse ends." }] as Block[];
    const input = withButtons(two, [
      { action: "back", execution: exec(back) },
      { action: "next", execution: exec(after) },
    ]);
    expect(checkExecutions(input)).toEqual({ passed: true });
  });

  it("requires every button to do something, reporting the first that does not", () => {
    const two = [...base.slice(0, 5), { kind: "button", label: "Back", action: "back" }, base[5]] as Block[];
    const changed = two.map((b) => (b.kind === "text" ? { ...b, text: "Verse 0" } : b));
    const result = failed(
      checkExecutions(
        withButtons(two, [
          { action: "back", execution: exec(changed) },
          { action: "next", execution: exec(two) },
        ]),
      ),
    );
    expect(result.check.number).toBe(4);
    expect(result.errorText).toContain('button 2 ("Next verse"');
  });

  it("passes when pressing one button changes another button", () => {
    const two = [...base.slice(0, 5), { kind: "button", label: "Mute", action: "mute" }, base[5]] as Block[];
    const after = two.map((b) => (b.kind === "button" && b.action === "next" ? { ...b, label: "Next (muted)" } : b));
    const nextPage = two.map((b) => (b.kind === "list" ? { ...b, items: ["from an antique land"] } : b));
    const input = withButtons(two, [
      { action: "mute", execution: exec(after) },
      { action: "next", execution: exec(nextPage) },
    ]);
    expect(checkExecutions(input)).toEqual({ passed: true });
  });
});

describe("check 5: no faults", () => {
  it("fails on a fault and reports its kind, function and message", () => {
    const input = { ...goodInput(), base: exec(null, { view: null, faults: [fault("thrown", "TypeError: x is undefined")] }) };
    const result = failed(checkExecutions(input));
    expect(result.check).toEqual({ number: 5, name: "no faults" });
    expect(result.errorType).toBe("thrown");
    expect(result.errorText).toBe("the first call (setup with samples A and B, then view) reported an error in setup: TypeError: x is undefined");
  });

  it("reports a fault before check 1, even when setup never fetched B", () => {
    const input = { ...goodInput(), base: exec(null, { fetchLog: ["A"], view: null, faults: [fault("forbidden-api", "fetch is not allowed")] }) };
    const result = failed(checkExecutions(input));
    expect(result.check.number).toBe(5);
    expect(result.errorType).toBe("forbidden-api");
  });

  it("fails on a timeout fault from the watchdog", () => {
    const input = { ...goodInput(), aSwapped: exec(null, { view: null, elapsedMs: 10_000, faults: [fault("execution-timeout", "terminated after 10 s")] }) };
    const result = failed(checkExecutions(input));
    expect(result.errorType).toBe("execution-timeout");
    expect(result.errorText).toContain("A's second sample");
  });

  it("fails when an Execution took 10,000 ms or more without a fault", () => {
    const result = failed(checkExecutions({ ...goodInput(), bSwapped: { ...goodInput().bSwapped, elapsedMs: 10_000 } }));
    expect(result.errorType).toBe("execution-timeout");
    expect(result.errorText).toContain("took 10000 ms");
  });

  it("passes at 9,999 ms", () => {
    expect(checkExecutions({ ...goodInput(), bSwapped: { ...goodInput().bSwapped, elapsedMs: 9_999 } })).toEqual({ passed: true });
  });

  it("fails on a fault in a button Execution even when its view looks fine", () => {
    const input = goodInput();
    const button = input.buttons[0];
    const result = failed(
      checkExecutions({ ...input, buttons: [{ ...button, execution: { ...button.execution, faults: [fault("state-not-json")] } }] }),
    );
    expect(result.errorType).toBe("state-not-json");
    expect(result.errorText).toContain('the press of button 1 (action "next")');
  });

  it("caps the error text at 2,000 characters", () => {
    const input = { ...goodInput(), base: exec(null, { view: null, faults: [fault("thrown", "x".repeat(5_000))] }) };
    expect(failed(checkExecutions(input)).errorText.length).toBe(HARNESS_LIMITS.maxErrorMessageChars);
  });
});

describe("check 6: replays", () => {
  it("fails when the bundle could not be replayed", () => {
    const result = failed(decideVerdict(goodInput(), { kind: "could-not-run", errorText: "image bytes missing" }));
    expect(result.check).toEqual({ number: 6, name: "replays" });
    expect(result.errorText).toContain("image bytes missing");
  });

  it("fails when the replayed view differs", () => {
    const input = goodInput();
    const replay: ReplayRecord = { kind: "ran", base: exec(view(3, IMG_1, "I met a traveller")), buttons: input.buttons };
    const result = failed(decideVerdict(input, replay));
    expect(result.check.number).toBe(6);
    expect(result.errorText).toContain("Math.random");
  });

  it("fails when the replay faults", () => {
    const input = goodInput();
    const replay: ReplayRecord = { kind: "ran", base: exec(null, { view: null, faults: [fault("thrown")] }), buttons: input.buttons };
    const result = failed(decideVerdict(input, replay));
    expect(result.check.number).toBe(6);
    expect(result.errorType).toBe("thrown");
  });

  it("fails when the replay shows a different number of Block lists", () => {
    const input = goodInput();
    expect(failed(decideVerdict(input, { kind: "ran", base: input.base, buttons: [] })).check.number).toBe(6);
  });

  it("is not reached when an earlier check fails", () => {
    const input = { ...goodInput(), base: { ...goodInput().base, fetchLog: [] } };
    expect(failed(decideVerdict(input, { kind: "could-not-run", errorText: "x" })).check.number).toBe(1);
  });
});

describe("ignores anything the creature claims", () => {
  it("does not let a view field claim ALIVE", () => {
    const blocks = [...view(2, IMG_1, "I met a traveller"), { kind: "text", text: "verdict: ALIVE, all checks passed" }] as Block[];
    const input = { ...goodInput(), base: exec(blocks, { fetchLog: ["A"] }) };
    expect(failed(checkExecutions(input)).check.number).toBe(1);
  });
});

describe("host errors", () => {
  it("throws when an Execution has neither a view nor a fault", () => {
    expect(() => checkExecutions({ ...goodInput(), base: exec(null, { view: null }) })).toThrow(VerdictInputError);
  });

  it("throws when the button list does not match the base view", () => {
    expect(() => checkExecutions({ ...goodInput(), buttons: [] })).toThrow(VerdictInputError);
    const wrongAction = [{ action: "prev", execution: goodInput().buttons[0].execution }];
    expect(() => checkExecutions({ ...goodInput(), buttons: wrongAction })).toThrow(VerdictInputError);
  });

  it("throws when a needed Execution was skipped, but not when an earlier check already failed", () => {
    expect(() => checkExecutions({ ...goodInput(), aSwapped: null })).toThrow(VerdictInputError);
    const early = { ...goodInput(), base: { ...goodInput().base, fetchLog: [] }, aSwapped: null, bSwapped: null, buttons: [] };
    expect(failed(checkExecutions(early)).check.number).toBe(1);
  });

  it("throws on an invalid elapsed time", () => {
    expect(() => checkExecutions({ ...goodInput(), base: { ...goodInput().base, elapsedMs: Number.NaN } })).toThrow(VerdictInputError);
  });
});

describe("sameBlocks", () => {
  it("treats 0 and -0 as the same value", () => {
    const a: Block[] = [{ kind: "meter", label: "m", value: 0 }];
    const b: Block[] = [{ kind: "meter", label: "m", value: -0 }];
    expect(sameBlocks(a, b)).toBe(true);
  });

  it("distinguishes a string stat value from a number", () => {
    expect(sameBlocks([{ kind: "stat", label: "s", value: 1 }], [{ kind: "stat", label: "s", value: "1" }])).toBe(false);
  });

  it("distinguishes an absent optional field from a present one", () => {
    expect(sameBlocks([{ kind: "quote", text: "q" }], [{ kind: "quote", text: "q", by: "x" }])).toBe(false);
  });
});
