// Test support: a family of deterministic creatures for replay tests
// (task 22.6, Property 10, and the Node replay determinism test).
//
// A template is ALIVE by construction: setup reads A and B once each; the
// title shows a word from B and a text Block shows a score from A (so both
// inputs matter, check 3); every button adds to a press counter that text
// Block shows (check 4). On top of that the parameters choose the creature's
// name and mood, the sample values, a mix of extra Blocks (stat, meter,
// list, quote, image), shake and glow, how many buttons, and whether the
// creature reads Math.random or Date (which the Harness pins, R16.6). The
// templates avoid engine-dependent built-ins (transcendental Math,
// locale formatting), so a Bundle made in one JavaScript engine replays to
// the same Result in every other: what the Gallery needs when a Bundle made
// in one visitor's browser is replayed in another's.
//
// Never imported by shipped code.

import fc from "fast-check";
import { CATALOG_IDS, MOODS, type CatalogEntryId, type JsonValue, type Mood } from "@its-alive/shared";
import type { AttemptText, LiveRunFacts } from "../verdict/engine.ts";

export const EXTRA_BLOCKS = ["stat", "meter", "list", "quote", "image"] as const;
export type ExtraBlock = (typeof EXTRA_BLOCKS)[number];

export interface TemplateParams {
  readonly runId: string;
  readonly pair: readonly [CatalogEntryId, CatalogEntryId];
  readonly name: string;
  readonly mood: Mood;
  /** A: named scores; the first score is shown. */
  readonly items: readonly { readonly name: string; readonly score: number }[];
  /** B: words; the first is shown in the title. */
  readonly words: readonly string[];
  /** B carries a photo URL, shown when `extras` has "image". */
  readonly photo: string | null;
  /** Extra Blocks, in order, at most three. */
  readonly extras: readonly ExtraBlock[];
  /** 1 to 3 buttons. */
  readonly buttons: number;
  readonly shake: boolean;
  readonly glow: boolean;
  readonly useRandom: boolean;
  readonly useDate: boolean;
  /** Key order of the A sample's items: replay must keep sample data byte for byte. */
  readonly scoreFirst: boolean;
}

/** The Creature_Code of a template. */
export function templateCreature(params: TemplateParams): string {
  const extras = params.extras
    .filter((kind) => kind !== "image" || params.photo !== null)
    .map((kind) => EXTRA_SOURCE[kind]);
  const buttons = Array.from({ length: params.buttons }, (_, i) => `{ kind: "button", label: ${JSON.stringify(`Push ${String(i + 1)}`)}, action: "b${String(i)}" }`);
  const effects = [
    params.shake ? "shake: (state.presses % 10) / 10" : "",
    params.glow ? "glow: Math.min(1, state.names.length / 6)" : "",
  ].filter((field) => field !== "");
  const title = `{ kind: "title", text: (state.words[0] || "Silence") + " of " + ${JSON.stringify(params.name)}${effects.length === 0 ? "" : `, ${effects.join(", ")}`} }`;
  const pressed = `{ kind: "text", text: "Score " + String(state.score) + ", pressed " + String(state.presses)${params.useRandom ? ' + ", luck " + String(state.luck) + "/" + String(Math.floor(Math.random() * 100))' : ""}${params.useDate ? ' + ", day " + new Date().toISOString().slice(0, 10) + " at " + String(state.stamp)' : ""} }`;
  return [
    `const meta = { name: ${JSON.stringify(params.name)}, mood: ${JSON.stringify(params.mood)} };`,
    "async function setup(alive) {",
    '  const a = await alive.fetch("A");',
    '  const b = await alive.fetch("B");',
    "  const items = a && Array.isArray(a.items) ? a.items : [];",
    "  const words = b && Array.isArray(b.words) ? b.words.filter((w) => typeof w === \"string\" && w.trim() !== \"\") : [];",
    "  return {",
    "    score: Number(items[0] && items[0].score) || 0,",
    '    names: items.map((item) => String(item.name)).filter((n) => n.trim() !== ""),',
    "    words,",
    '    photo: b && typeof b.photo === "string" ? b.photo : null,',
    "    presses: 0,",
    `    luck: ${params.useRandom ? "Math.floor(Math.random() * 1000)" : "0"},`,
    `    stamp: ${params.useDate ? "Date.now() % 100000" : "0"},`,
    "  };",
    "}",
    "function view(state) {",
    `  return [${[title, pressed, ...extras, ...buttons].join(", ")}];`,
    "}",
    "function on(action, state) {",
    "  const step = action === \"b0\" ? 1 : action === \"b1\" ? 2 : action === \"b2\" ? 3 : 0;",
    `  return { ...state, presses: state.presses + step${params.useRandom ? ", luck: Math.floor(Math.random() * 1000)" : ""} };`,
    "}",
  ].join("\n");
}

const EXTRA_SOURCE: Readonly<Record<ExtraBlock, string>> = {
  stat: '{ kind: "stat", label: "Double", value: state.score * 2 + state.presses, unit: "pts" }',
  meter: '{ kind: "meter", label: "Charge", value: Math.abs(state.score % 10) / 10 }',
  list: '{ kind: "list", items: state.names.length > 0 ? state.names.slice(0, 6) : ["nobody"] }',
  quote: '{ kind: "quote", text: state.words.length > 0 ? state.words.join(" ") : "silence", by: "the lab" }',
  image: '{ kind: "image", src: state.photo, alt: "A picture from sample B" }',
};

/** The samples of a template: A's items and B's words, and the Second_Samples with changed values. */
export function templateFacts(params: TemplateParams): LiveRunFacts {
  const item = (entry: { readonly name: string; readonly score: number }, bump: number): JsonValue =>
    params.scoreFirst ? { score: entry.score + bump, name: entry.name } : { name: entry.name, score: entry.score + bump };
  const a: JsonValue = { items: params.items.map((entry) => item(entry, 0)) };
  const secondA: JsonValue = { items: params.items.map((entry, i) => item(entry, i === 0 ? 7 : 0)) };
  const b: { readonly words: readonly string[]; readonly photo?: string } = params.photo === null ? { words: params.words } : { words: params.words, photo: params.photo };
  const secondB: JsonValue = { ...b, words: [`${params.words[0] ?? "echo"}s`, ...params.words.slice(1)] };
  return {
    runId: params.runId,
    pair: params.pair,
    inputs: [
      { entryId: params.pair[0], source: "live", sample: a, fetchedAt: "2026-12-01T09:30:00.000Z" },
      { entryId: params.pair[1], source: "fossil", sample: b, fetchedAt: "2026-11-20T00:00:00.000Z", errorText: "HTTP 503" },
    ],
    secondSamples: [secondA, secondB],
    creditLines: [{ text: "Template data A." }, { text: "Template data B.", link: "https://example.org/b" }],
  };
}

export const TEMPLATE_TEXT: AttemptText = {
  requirementsText: "WHEN a button is pressed THE SYSTEM SHALL count the press.",
  designText: "The state holds the score, the names, the words, the presses and the luck.",
};

// ---------------------------------------------------------------------------
// Arbitraries

const WORDS = ["ember", "moss", "quill", "lantern", "fjord", "cinder", "tide", "marrow", "velvet", "omen", "pebble", "zephyr", "crane", "ash", "briar"] as const;
const SUFFIXES = ["", "", "", "é", "ø", " 🌙", " ñ"] as const;

const word = fc.tuple(fc.constantFrom(...WORDS), fc.constantFrom(...SUFFIXES)).map(([w, s]) => `${w}${s}`);

export const templateParams: fc.Arbitrary<TemplateParams> = fc
  .record({
    runId: fc.stringMatching(/^[A-Za-z0-9_-]{8,24}$/),
    pairIndex: fc.tuple(fc.nat({ max: CATALOG_IDS.length - 1 }), fc.integer({ min: 1, max: CATALOG_IDS.length - 1 })),
    name: fc.array(word, { minLength: 1, maxLength: 3 }).map((parts) => parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ")),
    mood: fc.constantFrom(...MOODS),
    items: fc.array(fc.record({ name: word, score: fc.integer({ min: -500, max: 500 }) }), { minLength: 1, maxLength: 6 }),
    words: fc.array(word, { minLength: 1, maxLength: 5 }),
    photo: fc.option(fc.nat({ max: 9999 }).map((n) => `https://images.example.org/photo/${String(n)}.png`), { nil: null }),
    extras: fc.uniqueArray(fc.constantFrom(...EXTRA_BLOCKS), { maxLength: 3 }),
    buttons: fc.integer({ min: 1, max: 3 }),
    shake: fc.boolean(),
    glow: fc.boolean(),
    useRandom: fc.boolean(),
    useDate: fc.boolean(),
    scoreFirst: fc.boolean(),
  })
  .map(({ pairIndex: [first, offset], ...rest }) => {
    const a = CATALOG_IDS[first] ?? "usgs-earthquakes";
    const b = CATALOG_IDS[(first + offset) % CATALOG_IDS.length] ?? "poetrydb";
    return { ...rest, pair: [a, b] as const };
  });

/** Fixed templates for the Node determinism test: each Block kind, both clocks, one to three buttons. */
export const TEMPLATE_EXAMPLES: readonly TemplateParams[] = [
  {
    runId: "tpl_plain_1",
    pair: ["usgs-earthquakes", "poetrydb"],
    name: "Ember Quill",
    mood: "cute",
    items: [{ name: "moss", score: 3 }],
    words: ["tide"],
    photo: null,
    extras: [],
    buttons: 1,
    shake: false,
    glow: false,
    useRandom: false,
    useDate: false,
    scoreFirst: false,
  },
  {
    runId: "tpl_random_2",
    pair: ["dog-ceo", "cat-facts"],
    name: "Omen 🌙",
    mood: "ominous",
    items: [{ name: "ash", score: -41 }, { name: "briar", score: 9 }],
    words: ["zephyr", "crane"],
    photo: "https://images.example.org/photo/7.png",
    extras: ["image", "meter", "list"],
    buttons: 3,
    shake: true,
    glow: true,
    useRandom: true,
    useDate: false,
    scoreFirst: true,
  },
  {
    runId: "tpl_date_3",
    pair: ["spacex", "jokeapi"],
    name: "Velvet Marrow Pebble",
    mood: "absurd",
    items: [{ name: "fjordé", score: 500 }, { name: "cinder", score: 0 }, { name: "lantern", score: 12 }],
    words: ["omen", "ember", "moss", "quill"],
    photo: null,
    extras: ["quote", "stat", "image"],
    buttons: 2,
    shake: false,
    glow: true,
    useRandom: true,
    useDate: true,
    scoreFirst: false,
  },
];
