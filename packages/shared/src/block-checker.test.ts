import { describe, expect, it } from "vitest";

import { BLOCK_RULES, checkBlocks, createBlockCheckContext, type BlockCheckResult } from "./block-checker.ts";
import { HARNESS_LIMITS } from "./creature-contract.ts";

const IMAGE_URL = "https://images.metmuseum.org/CRDImages/ep/original/DT1567.jpg";
const context = createBlockCheckContext([
  { primaryImageSmall: IMAGE_URL, title: "Wheat Field with Cypresses" },
  [{ lines: ["I met a traveller from an antique land"] }],
]);

/** The blocks the Tremor Bard example in creature-codegen.md returns. */
function tremorBard(): unknown[] {
  return [
    { kind: "title", text: "Tremor Bard", shake: 0.3 },
    { kind: "stat", label: "Magnitude", value: 2.4, unit: "M" },
    { kind: "list", items: ["I met a traveller from an antique land", "Who said"] },
    { kind: "text", text: "Verse 1" },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}

function rejection(result: BlockCheckResult): { path: string; rule: string } {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("accepted");
  expect(result.message.length).toBeGreaterThan(0);
  expect(result.message.length).toBeLessThanOrEqual(HARNESS_LIMITS.maxErrorMessageChars);
  return { path: result.path, rule: result.rule };
}

function withBlock(index: number, block: unknown): unknown[] {
  const blocks = tremorBard();
  blocks[index] = block;
  return blocks;
}

describe("accepts valid block lists", () => {
  it("accepts the example from the creature contract", () => {
    expect(checkBlocks(tremorBard(), context)).toEqual({ ok: true });
  });

  it("accepts every kind with its optional fields, and values at the range edges", () => {
    const blocks = [
      { kind: "title", text: "All kinds", glow: 1 },
      { kind: "meter", label: "Dread", value: 0, shake: 0 },
      { kind: "meter", label: "Joy", value: 1 },
      { kind: "quote", text: "Look on my works", by: "Ozymandias" },
      { kind: "image", src: IMAGE_URL, alt: "Cypresses" },
      { kind: "stat", label: "Name", value: "Beagle" },
      { kind: "button", label: "Poke", action: "" },
    ];
    expect(checkBlocks(blocks, context)).toEqual({ ok: true });
  });

  it("accepts words that merely contain a placeholder token, other cases, and any action", () => {
    for (const text of ["nullable", "Undefined", "nan", "NaNa", "infinity", "undefined_x", "x2null", "[object object]", "{object Object}"]) {
      expect(checkBlocks(withBlock(3, { kind: "text", text }), context), text).toEqual({ ok: true });
    }
    expect(checkBlocks(withBlock(4, { kind: "button", label: "Go", action: "undefined" }), context)).toEqual({ ok: true });
  });

  it("accepts a placeholder token the samples themselves contain", () => {
    const poem = createBlockCheckContext([{ lines: ["Hold Infinity in the palm of your hand"] }, { note: null }]);
    expect(checkBlocks(withBlock(3, { kind: "text", text: "Hold Infinity" }), poem)).toEqual({ ok: true });
    // A JSON null in a sample is not text, so "null" stays a leftover.
    expect(rejection(checkBlocks(withBlock(3, { kind: "text", text: "null" }), poem))).toEqual({ path: "$[3].text", rule: "placeholder-text" });
    expect(rejection(checkBlocks(withBlock(3, { kind: "text", text: "Infinity and NaN" }), poem))).toEqual({ path: "$[3].text", rule: "placeholder-text" });
  });

  it("accepts null-prototype blocks", () => {
    const title = Object.assign(Object.create(null) as object, { kind: "title", text: "Bare" });
    expect(checkBlocks(withBlock(0, title), context)).toEqual({ ok: true });
  });
});

describe("rejects each rule with the path of the first invalid field", () => {
  const cases: [string, unknown, { path: string; rule: string }][] = [
    ["not an array", { kind: "title" }, { path: "$", rule: "wrong-type" }],
    ["two blocks", tremorBard().slice(3), { path: "$", rule: "block-count" }],
    ["nine blocks", [...tremorBard(), ...tremorBard().slice(1)], { path: "$", rule: "block-count" }],
    ["a block that is a string", withBlock(1, "stat"), { path: "$[1]", rule: "wrong-type" }],
    ["a block that is a Date", withBlock(1, new Date(0)), { path: "$[1]", rule: "wrong-type" }],
    ["a missing kind", withBlock(3, { text: "hi" }), { path: "$[3].kind", rule: "missing-field" }],
    ["an unknown kind", withBlock(3, { kind: "chart", text: "hi" }), { path: "$[3].kind", rule: "unknown-kind" }],
    ["first block not a title", withBlock(0, { kind: "text", text: "hi" }), { path: "$[0].kind", rule: "title-first" }],
    ["a second title", withBlock(3, { kind: "title", text: "again" }), { path: "$[3].kind", rule: "single-title" }],
    ["an unknown field", withBlock(3, { kind: "text", text: "hi", colour: "red" }), { path: "$[3].colour", rule: "unknown-field" }],
    ["a field of another kind", withBlock(3, { kind: "text", text: "hi", by: "me" }), { path: "$[3].by", rule: "unknown-field" }],
    ["a missing required field", withBlock(1, { kind: "stat", label: "Magnitude" }), { path: "$[1].value", rule: "missing-field" }],
    ["null text", withBlock(3, { kind: "text", text: null }), { path: "$[3].text", rule: "wrong-type" }],
    ["empty text", withBlock(3, { kind: "text", text: "" }), { path: "$[3].text", rule: "blank-text" }],
    ["whitespace-only label", withBlock(4, { kind: "button", label: " \n\t", action: "next" }), { path: "$[4].label", rule: "blank-text" }],
    ["an optional field set to undefined", withBlock(1, { kind: "stat", label: "M", value: 1, unit: undefined }), { path: "$[1].unit", rule: "wrong-type" }],
    ["a stat value of NaN", withBlock(1, { kind: "stat", label: "M", value: Number.NaN }), { path: "$[1].value", rule: "not-finite" }],
    ["a stat value of Infinity", withBlock(1, { kind: "stat", label: "M", value: Infinity }), { path: "$[1].value", rule: "not-finite" }],
    ["a stat value that is an object", withBlock(1, { kind: "stat", label: "M", value: { n: 1 } }), { path: "$[1].value", rule: "wrong-type" }],
    ["a meter above 1", withBlock(1, { kind: "meter", label: "Dread", value: 1.01 }), { path: "$[1].value", rule: "out-of-range" }],
    ["a meter given as a string", withBlock(1, { kind: "meter", label: "Dread", value: "0.5" }), { path: "$[1].value", rule: "wrong-type" }],
    ["a negative shake", withBlock(3, { kind: "text", text: "hi", shake: -0.1 }), { path: "$[3].shake", rule: "out-of-range" }],
    ["a glow of NaN", withBlock(3, { kind: "text", text: "hi", glow: Number.NaN }), { path: "$[3].glow", rule: "not-finite" }],
    ["an empty list", withBlock(2, { kind: "list", items: [] }), { path: "$[2].items", rule: "list-length" }],
    ["a list of seven", withBlock(2, { kind: "list", items: ["a", "b", "c", "d", "e", "f", "g"] }), { path: "$[2].items", rule: "list-length" }],
    ["a list item that is a number", withBlock(2, { kind: "list", items: ["a", 2] }), { path: "$[2].items[1]", rule: "wrong-type" }],
    // eslint-disable-next-line no-sparse-arrays
    ["a list with a hole", withBlock(2, { kind: "list", items: ["a", , "c"] }), { path: "$[2].items[1]", rule: "missing-field" }],
    ["an image src not in the samples", withBlock(3, { kind: "image", src: "https://example.com/a.jpg", alt: "x" }), { path: "$[3].src", rule: "image-src-unknown" }],
    ["an image src that differs in case", withBlock(3, { kind: "image", src: IMAGE_URL.toUpperCase(), alt: "x" }), { path: "$[3].src", rule: "image-src-unknown" }],
    ["a non-string action", withBlock(4, { kind: "button", label: "Go", action: 1 }), { path: "$[4].action", rule: "wrong-type" }],
    ["a quote by undefined", withBlock(3, { kind: "quote", text: "Look on my works", by: "by undefined" }), { path: "$[3].by", rule: "placeholder-text" }],
    ["a stat value of NaN km", withBlock(1, { kind: "stat", label: "Depth", value: "NaN km" }), { path: "$[1].value", rule: "placeholder-text" }],
    ["a stat unit of null", withBlock(1, { kind: "stat", label: "Depth", value: 3, unit: "null" }), { path: "$[1].unit", rule: "placeholder-text" }],
    ["text holding [object Object]", withBlock(3, { kind: "text", text: "Quake: [object Object]" }), { path: "$[3].text", rule: "placeholder-text" }],
    ["text holding [object Array]", withBlock(3, { kind: "text", text: "[object Array]" }), { path: "$[3].text", rule: "placeholder-text" }],
    ["a list item of -Infinity%", withBlock(2, { kind: "list", items: ["a", "-Infinity%"] }), { path: "$[2].items[1]", rule: "placeholder-text" }],
    ["a button label of undefined", withBlock(4, { kind: "button", label: "Go (undefined)", action: "next" }), { path: "$[4].label", rule: "placeholder-text" }],
    [
      "no button",
      [{ kind: "title", text: "T" }, { kind: "text", text: "a" }, { kind: "text", text: "b" }],
      { path: "$", rule: "needs-button" },
    ],
    [
      "no Result_Block",
      [{ kind: "title", text: "T" }, { kind: "button", label: "a", action: "a" }, { kind: "button", label: "b", action: "b" }],
      { path: "$", rule: "needs-result-block" },
    ],
  ];

  it.each(cases)("%s", (_name, value, expected) => {
    expect(rejection(checkBlocks(value, context))).toEqual(expected);
  });

  it("quotes odd keys and symbol keys in the path", () => {
    expect(rejection(checkBlocks(withBlock(3, { kind: "text", text: "hi", "my key": 1 }), context))).toEqual({
      path: '$[3]["my key"]',
      rule: "unknown-field",
    });
    expect(rejection(checkBlocks(withBlock(3, { kind: "text", text: "hi", [Symbol("x")]: 1 }), context))).toEqual({
      path: "$[3][Symbol(x)]",
      rule: "unknown-field",
    });
  });

  it("rejects an array with extra own keys", () => {
    const blocks = Object.assign(tremorBard(), { extra: true });
    expect(rejection(checkBlocks(blocks, context))).toEqual({ path: "$.extra", rule: "unknown-field" });
  });

  it("names only rules from BLOCK_RULES", () => {
    for (const value of [null, [], tremorBard().slice(1), withBlock(1, 5)]) {
      const result = checkBlocks(value, context);
      if (!result.ok) expect(BLOCK_RULES).toContain(result.rule);
    }
  });
});

describe("edge cases at the R20 limits (task 4.8)", () => {
  const title = { kind: "title", text: "T" };
  const button = { kind: "button", label: "Go", action: "go" };
  const text = (n: number) => ({ kind: "text", text: `line ${String(n)}` });
  /** A valid list of `count` blocks: a title, a button, then text blocks. */
  const listOf = (count: number): unknown[] => [title, button, ...Array.from({ length: count - 2 }, (_, i) => text(i))];
  const items = (count: number) => Array.from({ length: count }, (_, i) => `item ${String(i)}`);

  it("rejects an empty block list (R20.1)", () => {
    expect(rejection(checkBlocks([], context))).toEqual({ path: "$", rule: "block-count" });
  });

  it("accepts 3 and 8 blocks and rejects 2 and 9 (R20.1)", () => {
    expect(checkBlocks(listOf(3), context)).toEqual({ ok: true });
    expect(checkBlocks(listOf(8), context)).toEqual({ ok: true });
    expect(rejection(checkBlocks(listOf(3).slice(0, 2), context))).toEqual({ path: "$", rule: "block-count" });
    expect(rejection(checkBlocks(listOf(9), context))).toEqual({ path: "$", rule: "block-count" });
  });

  it("rejects two titles side by side at the top, naming the second (R20.2)", () => {
    expect(rejection(checkBlocks([title, { kind: "title", text: "T2" }, button, text(0)], context))).toEqual({
      path: "$[1].kind",
      rule: "single-title",
    });
  });

  it("rejects a title that is not first even when one comes later (R20.2)", () => {
    expect(rejection(checkBlocks([text(0), title, button], context))).toEqual({ path: "$[0].kind", rule: "title-first" });
  });

  it("rejects a list with a Result_Block but no button, at any length (R20.3)", () => {
    for (const count of [3, 8]) {
      const blocks = [title, ...Array.from({ length: count - 1 }, (_, i) => text(i))];
      expect(rejection(checkBlocks(blocks, context))).toEqual({ path: "$", rule: "needs-button" });
    }
  });

  it.each([
    ["a stat", { kind: "stat", label: "M", value: Number.NaN }, "$[2].value"],
    ["a meter", { kind: "meter", label: "M", value: Number.NaN }, "$[2].value"],
    ["a shake", { kind: "text", text: "hi", shake: Number.NaN }, "$[2].shake"],
  ])("rejects value NaN in %s (R20.6)", (_name, block, path) => {
    expect(rejection(checkBlocks([title, button, block], context))).toEqual({ path, rule: "not-finite" });
  });

  it.each([
    ["undefined", undefined, "wrong-type"],
    ["null", null, "wrong-type"],
    ["NaN", Number.NaN, "not-finite"],
    ["-Infinity", -Infinity, "not-finite"],
    ["an object", { n: 1 }, "wrong-type"],
    ["an array", [1], "wrong-type"],
  ])("rejects a stat value of %s where a string or number is required (R20.6)", (_name, value, rule) => {
    expect(rejection(checkBlocks([title, button, { kind: "stat", label: "M", value }], context))).toEqual({ path: "$[2].value", rule });
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a number", 3],
    ["an object", { text: "hi" }],
    ["an array", ["hi"]],
  ])("rejects a text of %s where a string is required (R20.6)", (_name, value) => {
    expect(rejection(checkBlocks([title, button, { kind: "text", text: value }], context))).toEqual({ path: "$[2].text", rule: "wrong-type" });
  });

  it("accepts a meter at 0 and 1 and rejects 1.01 and -0.01 (R20.4)", () => {
    const meter = (value: number) => [title, button, { kind: "meter", label: "Dread", value }];
    expect(checkBlocks(meter(0), context)).toEqual({ ok: true });
    expect(checkBlocks(meter(1), context)).toEqual({ ok: true });
    expect(rejection(checkBlocks(meter(1.01), context))).toEqual({ path: "$[2].value", rule: "out-of-range" });
    expect(rejection(checkBlocks(meter(-0.01), context))).toEqual({ path: "$[2].value", rule: "out-of-range" });
  });

  it("accepts lists of 1 and 6 items and rejects 0 and 7 (R20.4)", () => {
    const list = (count: number) => [title, button, { kind: "list", items: items(count) }];
    expect(checkBlocks(list(1), context)).toEqual({ ok: true });
    expect(checkBlocks(list(6), context)).toEqual({ ok: true });
    expect(rejection(checkBlocks(list(0), context))).toEqual({ path: "$[2].items", rule: "list-length" });
    expect(rejection(checkBlocks(list(7), context))).toEqual({ path: "$[2].items", rule: "list-length" });
  });

  it.each([
    ["a URL in no sample", "https://example.com/a.jpg"],
    ["a prefix of a sample URL", IMAGE_URL.slice(0, -4)],
    ["a sample URL with a query added", `${IMAGE_URL}?w=200`],
    ["a sample URL with surrounding space", ` ${IMAGE_URL}`],
    ["a sample string that is not a URL", "Wheat Field with Cypresses"],
    ["a data URL", "data:image/png;base64,iVBORw0KGgo="],
  ])("rejects an image src that is %s (R20.7)", (_name, src) => {
    expect(rejection(checkBlocks([title, button, { kind: "image", src, alt: "x" }], context))).toEqual({ path: "$[2].src", rule: "image-src-unknown" });
  });

  it("accepts an image src only against the Run's own samples (R20.7)", () => {
    const blocks = [title, button, { kind: "image", src: IMAGE_URL, alt: "Cypresses" }];
    expect(checkBlocks(blocks, context)).toEqual({ ok: true });
    const otherRun = createBlockCheckContext([{ message: "https://images.dog.ceo/breeds/beagle/1.jpg" }, { fact: "Cats sleep." }]);
    expect(rejection(checkBlocks(blocks, otherRun))).toEqual({ path: "$[2].src", rule: "image-src-unknown" });
  });
});

describe("never throws and never runs creature code", () => {
  it("rejects a getter without calling it", () => {
    let called = false;
    const block = {
      kind: "text",
      get text(): string {
        called = true;
        throw new Error("boom");
      },
    };
    expect(rejection(checkBlocks(withBlock(3, block), context))).toEqual({ path: "$[3].text", rule: "unreadable" });
    expect(called).toBe(false);
  });

  it("rejects Proxies whose traps throw", () => {
    const hostile = new Proxy(
      {},
      {
        getOwnPropertyDescriptor: () => {
          throw new Error("trap");
        },
        ownKeys: () => {
          throw new Error("trap");
        },
        getPrototypeOf: () => Object.prototype,
      },
    );
    expect(rejection(checkBlocks(withBlock(3, hostile), context))).toEqual({ path: "$[3].kind", rule: "unreadable" });

    const hostileList = new Proxy(tremorBard(), {
      ownKeys: () => {
        throw new Error("trap");
      },
    });
    expect(rejection(checkBlocks(hostileList, context))).toEqual({ path: "$", rule: "unreadable" });
  });

  it("rejects revoked Proxies at the root and inside a block", () => {
    const { proxy, revoke } = Proxy.revocable([], {});
    revoke();
    expect(rejection(checkBlocks(proxy, context))).toEqual({ path: "$", rule: "unreadable" });
    expect(rejection(checkBlocks(withBlock(1, proxy), context))).toEqual({ path: "$[1]", rule: "unreadable" });
  });

  it("does not loop on cyclic values", () => {
    const block: Record<string, unknown> = { kind: "text", text: "hi" };
    block.self = block;
    expect(rejection(checkBlocks(withBlock(3, block), context))).toEqual({ path: "$[3].self", rule: "unknown-field" });

    const items: unknown[] = ["a"];
    items.push(items);
    expect(rejection(checkBlocks(withBlock(2, { kind: "list", items }), context))).toEqual({
      path: "$[2].items[1]",
      rule: "wrong-type",
    });
  });

  it("cuts long keys in paths so messages stay short", () => {
    const result = checkBlocks(withBlock(3, { kind: "text", text: "hi", ["k".repeat(5000)]: 1 }), context);
    const { path, rule } = rejection(result);
    expect(rule).toBe("unknown-field");
    expect(path.length).toBeLessThan(100);
  });
});

describe("createBlockCheckContext", () => {
  it("collects every http(s) string, at any depth, and nothing else", () => {
    const { sampleUrls } = createBlockCheckContext([
      { message: "https://images.dog.ceo/breeds/beagle/n02088364_1.jpg", status: "success" },
      { a: [{ b: { c: "HTTP://Example.org/x.png" } }], d: "ftp://nope", e: "not a url", f: 3 },
    ]);
    expect([...sampleUrls].sort()).toEqual(["HTTP://Example.org/x.png", "https://images.dog.ceo/breeds/beagle/n02088364_1.jpg"]);
  });

  it("collects the placeholder tokens written in sample strings, not JSON nulls or keys", () => {
    const { sampleTokens } = createBlockCheckContext([
      { lines: ["To see a World", "Hold Infinity in the palm"], null: null, undefined: 1 },
      [{ note: "a [object Object] in the wild, and nullable" }],
    ]);
    expect([...sampleTokens].sort()).toEqual(["Infinity", "[object Object]"]);
  });

  it("survives cycles, getters and hostile Proxies in samples", () => {
    const cyclic: Record<string, unknown> = { url: "https://a.example/1.png" };
    cyclic.self = cyclic;
    const withGetter = {
      get url(): string {
        throw new Error("boom");
      },
    };
    const hostile = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("trap");
        },
      },
    );
    const { sampleUrls } = createBlockCheckContext([cyclic, withGetter, hostile]);
    expect([...sampleUrls]).toEqual(["https://a.example/1.png"]);
  });

  // Found by Property 4 (block-checker.total.prop.test.ts), whose run hung on
  // a `sparse` samples recipe of length 2^32 - 1; reduced by hand. Holes in
  // the samples array cost no node, so the walk read every index.
  it("stops at the node budget on a huge sparse samples array", () => {
    const samples: unknown[] = new Array<unknown>(2 ** 32 - 1);
    samples[0] = "https://a.example/first.png";
    const started = Date.now();
    const { sampleUrls } = createBlockCheckContext(samples);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect([...sampleUrls]).toEqual(["https://a.example/first.png"]);
  });
});
