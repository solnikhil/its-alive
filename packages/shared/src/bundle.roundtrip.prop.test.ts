// Feature: its-alive, Property 9: Bundle serialise/load round-trip
// **Validates: Requirements 30.6**
//
// For all Bundles, `parseBundle(serialiseBundle(b))` returns a Bundle equal
// to `b`.
//
// "All Bundles" is every value the Bundle schema version 1 describes
// (bundle.ts): its data is JSON, as the Server builds it from JSON-parsed
// copies, so generated sample data passes through JSON once before use (that
// turns -0 into 0, which `serialiseBundle` refuses because JSON cannot keep
// it). The generators cover:
//
// - unicode text everywhere text appears: astral characters, combining
//   marks, U+2028, NUL and lone surrogates (`unit: "binary"`);
// - every optional field both present and absent: a fossil record's
//   `errorText`, a stat's `unit`, a quote's `by`, `shake`/`glow`, a Credit_Line's
//   `link`;
// - sample data of any JSON shape within the 1,536-byte budget, with image
//   URLs inside it, and objects built in any key order;
// - image Blocks whose `src` comes from the samples, an `images` list naming
//   some of them, and the Result shape the loader requires (the base view,
//   then one Block list per button of it).
//
// Equality is `toStrictEqual`, so a lost field, an extra `undefined` field
// or a changed number would fail. The property also checks that the
// serialised text is canonical: loading and serialising again gives the same
// text. Coverage counters make sure the interesting cases are reached.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkExpectedResult, parseBundle, serialiseBundle } from "./bundle.ts";
import { CATALOG_IDS } from "./catalog/entries.ts";
import { MOODS } from "./creature-contract.ts";
import { TRIMMED_SAMPLE_MAX_BYTES, serialisedByteLength } from "./trim.ts";
import type { Block, Bundle, BundleImage, CreditLine, InputRecord, JsonValue } from "./types.ts";

/** One unit of text: any code point, or (one time in ten) a lone UTF-16 surrogate, which JSON escapes and restores. */
const textUnit = fc.oneof(
  { weight: 9, arbitrary: fc.string({ unit: "binary", minLength: 1, maxLength: 1 }) },
  { weight: 1, arbitrary: fc.integer({ min: 0xd800, max: 0xdfff }).map((code) => String.fromCharCode(code)) },
);
const unicode = (maxLength: number): fc.Arbitrary<string> => fc.string({ unit: textUnit, maxLength });
/** Shown text: non-blank, and free of the coercion leftovers the Block_Checker refuses (filtered by the Result check below). */
const shown = fc.tuple(fc.constantFrom("a", "Ж", "🧪", "é", "9", "鬼"), unicode(16)).map(([head, tail]) => head + tail);
const unit01 = fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }).map((n) => (Object.is(n, -0) ? 0 : n));
const finite = fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => (Object.is(n, -0) ? 0 : n));

const imageUrl = fc
  .tuple(fc.constantFrom("https://images.dog.ceo/breeds/", "https://openaccess-cdn.clevelandart.org/", "http://images.metmuseum.org/"), fc.stringMatching(/^[a-z0-9_/-]{1,24}$/))
  .map(([host, path]) => `${host}${path}.jpg`);

/** Any JSON value, as JSON.parse would return it. */
const jsonData: fc.Arbitrary<JsonValue> = fc.jsonValue({ maxDepth: 3 }).map((value) => JSON.parse(JSON.stringify(value)) as JsonValue);

/** A Trimmed_Sample holding the given image URLs, its keys in a drawn order, within the byte budget. */
function sampleWith(urls: readonly string[]): fc.Arbitrary<JsonValue> {
  return fc
    .tuple(jsonData, fc.boolean(), unicode(12))
    .map(([data, imagesFirst, note]) => {
      const entries: [string, JsonValue][] = [
        ["data", data],
        ["images", [...urls]],
        ["note", note],
      ];
      if (imagesFirst) entries.reverse();
      const sample: Record<string, JsonValue> = {};
      for (const [key, value] of entries) sample[key] = value;
      return sample;
    })
    .filter((sample) => serialisedByteLength(sample) <= TRIMMED_SAMPLE_MAX_BYTES);
}

/**
 * Records as JSON.parse builds them, with Object.prototype. fast-check's
 * default also draws null-prototype objects, which JSON cannot describe; the
 * first run of this property shrank to exactly that (a title Block with
 * `__proto__: null`, logged in docs/kiro-log.md).
 */
const PLAIN = { noNullPrototype: true } as const;

const effects = fc.record({ shake: unit01, glow: unit01 }, { requiredKeys: [], noNullPrototype: true });
function resultBlock(urls: readonly string[]): fc.Arbitrary<Block> {
  const kinds: fc.Arbitrary<Block>[] = [
    fc.record({ kind: fc.constant("text" as const), text: shown }, PLAIN),
    fc.record({ kind: fc.constant("stat" as const), label: shown, value: fc.oneof(finite, shown), unit: shown }, { requiredKeys: ["kind", "label", "value"], noNullPrototype: true }),
    fc.record({ kind: fc.constant("meter" as const), label: shown, value: unit01 }, PLAIN),
    fc.record({ kind: fc.constant("list" as const), items: fc.array(shown, { minLength: 1, maxLength: 6 }) }, PLAIN),
    fc.record({ kind: fc.constant("quote" as const), text: shown, by: shown }, { requiredKeys: ["kind", "text"], noNullPrototype: true }),
  ];
  if (urls.length > 0) kinds.push(fc.record({ kind: fc.constant("image" as const), src: fc.constantFrom(...urls), alt: shown }, PLAIN));
  return fc.tuple(fc.oneof(...kinds), effects).map(([block, extra]) => ({ ...block, ...extra }));
}

const button: fc.Arbitrary<Block> = fc
  .tuple(fc.record({ kind: fc.constant("button" as const), label: shown, action: unicode(12) }, PLAIN), effects)
  .map(([block, extra]) => ({ ...block, ...extra }));

/** A valid view: a title, one to five Result_Blocks and one or two buttons (3 to 8 Blocks), in a drawn order after the title. */
function view(urls: readonly string[]): fc.Arbitrary<readonly Block[]> {
  return fc
    .tuple(
      fc.record({ kind: fc.constant("title" as const), text: shown }, PLAIN),
      fc.array(resultBlock(urls), { minLength: 1, maxLength: 5 }),
      fc.array(button, { minLength: 1, maxLength: 2 }),
      fc.boolean(),
    )
    .map(([title, results, buttons, buttonsFirst]) => [title, ...(buttonsFirst ? [...buttons, ...results] : [...results, ...buttons])]);
}

function expectedResult(urls: readonly string[]): fc.Arbitrary<readonly (readonly Block[])[]> {
  return view(urls).chain((base) => {
    const buttons = base.filter((block) => block.kind === "button").length;
    return fc.array(view(urls), { minLength: buttons, maxLength: buttons }).map((after) => [base, ...after]);
  });
}

const isoInstant = fc.date({ min: new Date("2000-01-01T00:00:00.000Z"), max: new Date("2099-12-31T23:59:59.999Z"), noInvalidDate: true }).map((date) => date.toISOString());

function inputRecord(entryId: string, sample: fc.Arbitrary<JsonValue>): fc.Arbitrary<InputRecord> {
  return fc.oneof(
    fc.record({ entryId: fc.constant(entryId), source: fc.constant("live" as const), sample, fetchedAt: isoInstant }, PLAIN),
    fc.record(
      { entryId: fc.constant(entryId), source: fc.constant("fossil" as const), sample, fetchedAt: isoInstant, errorText: unicode(40) },
      { requiredKeys: ["entryId", "source", "sample", "fetchedAt"], noNullPrototype: true },
    ),
  );
}

const creditLine: fc.Arbitrary<CreditLine> = fc.record(
  { text: fc.tuple(fc.constantFrom("Data: ", "Фото: "), unicode(30)).map(([a, b]) => a + b), link: imageUrl.map((url) => url.replace(/\.jpg$/, "/")) },
  { requiredKeys: ["text"], noNullPrototype: true },
);

const pairArb = fc.uniqueArray(fc.oneof(fc.constantFrom(...CATALOG_IDS), fc.stringMatching(/^[a-z0-9]{1,8}(?:-[a-z0-9]{1,8}){0,2}$/)), { minLength: 2, maxLength: 2 });

const bundleArb: fc.Arbitrary<Bundle> = fc
  .record({
    pair: pairArb,
    urlsA: fc.uniqueArray(imageUrl, { maxLength: 3 }),
    urlsB: fc.uniqueArray(imageUrl, { maxLength: 2 }),
  })
  .chain(({ pair, urlsA, urlsB }) => {
    const [a = "a", b = "b"] = pair;
    const urls = [...new Set([...urlsA, ...urlsB])];
    return fc
      .record({
        runId: fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/),
        creature: fc.record({ name: shown, mood: fc.constantFrom(...MOODS) }, PLAIN),
        creatureCode: fc.tuple(fc.constant("const meta = "), unicode(200)).map(([head, tail]) => head + tail),
        requirementsText: unicode(200),
        designText: unicode(200),
        inputA: inputRecord(a, sampleWith(urlsA)),
        inputB: inputRecord(b, sampleWith(urlsB)),
        secondSamples: fc.tuple(sampleWith([]), jsonData.filter((value) => serialisedByteLength(value) <= TRIMMED_SAMPLE_MAX_BYTES)),
        expectedResult: expectedResult(urls),
        creditLines: fc.array(creditLine, { maxLength: 3 }),
        keys: fc.array(unicode(20).filter((key) => key.length > 0), { minLength: 8, maxLength: 8 }),
        keep: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
      })
      .map((parts): Bundle => {
        const shownSrcs = [...new Set(parts.expectedResult.flatMap((blocks) => blocks.flatMap((block) => (block.kind === "image" ? [block.src] : []))))];
        const images: BundleImage[] = shownSrcs.flatMap((src, i) => (parts.keep[i % 8] === true ? [{ src, bytesKey: parts.keys[i % 8] ?? src }] : []));
        return {
          schema: 1,
          runId: parts.runId,
          pair: [a, b],
          creature: parts.creature,
          creatureCode: parts.creatureCode,
          requirementsText: parts.requirementsText,
          designText: parts.designText,
          inputs: [parts.inputA, parts.inputB],
          secondSamples: parts.secondSamples,
          images,
          creditLines: parts.creditLines,
          expectedResult: parts.expectedResult,
        };
      });
  })
  // Drawn text can, rarely, spell a coercion leftover such as "null" that the Block_Checker refuses; such a value is not a Bundle.
  .filter((bundle) => checkExpectedResult(bundle.expectedResult, [bundle.inputs[0].sample, bundle.inputs[1].sample]).ok);

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe("Property 9: Bundle serialise/load round-trip", () => {
  it("parseBundle(serialiseBundle(b)) equals b, and the text is canonical", () => {
    const seen = { images: 0, fossilError: 0, live: 0, creditLink: 0, noCreditLink: 0, loneSurrogate: 0, astral: 0, statUnit: 0, statNoUnit: 0, effect: 0 };

    fc.assert(
      fc.property(bundleArb, (bundle) => {
        const text = serialiseBundle(bundle);
        const loaded = parseBundle(text);
        expect(loaded).toStrictEqual(bundle);
        expect(serialiseBundle(loaded)).toBe(text);

        if (bundle.images.length > 0) seen.images += 1;
        for (const input of bundle.inputs) {
          if (input.source === "live") seen.live += 1;
          else if (input.errorText !== undefined) seen.fossilError += 1;
        }
        for (const line of bundle.creditLines) {
          if (line.link === undefined) seen.noCreditLink += 1;
          else seen.creditLink += 1;
        }
        if (LONE_SURROGATE.test(bundle.designText + bundle.requirementsText + bundle.creatureCode)) seen.loneSurrogate += 1;
        if (/[\ud800-\udbff][\udc00-\udfff]/.test(bundle.designText + bundle.requirementsText)) seen.astral += 1;
        for (const block of bundle.expectedResult.flat()) {
          if (block.kind === "stat") {
            if (block.unit === undefined) seen.statNoUnit += 1;
            else seen.statUnit += 1;
          }
          if (block.shake !== undefined || block.glow !== undefined) seen.effect += 1;
        }
      }),
      { numRuns: 300 },
    );

    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(0);
  });
});
