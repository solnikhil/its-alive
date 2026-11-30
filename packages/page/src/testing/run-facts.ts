// Test support: the facts of one live Run as `/api/run` would give them, in
// the shapes the Phase 0 creature fixtures read (an earthquake feed for A,
// a poem for B), with Second_Samples whose values differ from the
// Trimmed_Samples (check 3). Never imported by shipped code.

import type { InputRecord, JsonValue } from "@its-alive/shared";
import type { AttemptText, LiveRunFacts } from "../verdict/engine.ts";

export { fixture } from "../../../frame/src/node-tests/frame-rig.ts";

export const SAMPLE_A: JsonValue = { features: [{ properties: { mag: 4.2, place: "10 km N of Ridgecrest" } }] };
export const SAMPLE_B: JsonValue = [
  { title: "Ozymandias", author: "Percy Bysshe Shelley", lines: ["I met a traveller", "from an antique land,", "Who said", "Two vast", "and trunkless", "legs of stone"] },
];
export const SECOND_A: JsonValue = { features: [{ properties: { mag: 6.1, place: "40 km S of Anchorage" } }] };
export const SECOND_B: JsonValue = [
  { title: "Sonnet 18", author: "William Shakespeare", lines: ["Shall I compare thee", "to a summer's day?", "Thou art more lovely", "and more temperate"] },
];

export const FETCHED_AT = "2026-12-01T09:30:00.000Z";

export function liveRecord(entryId: string, sample: JsonValue): InputRecord {
  return { entryId, source: "live", sample, fetchedAt: FETCHED_AT };
}

/** A Run over USGS earthquakes (A) and PoetryDB (B). */
export function liveFacts(overrides: Partial<LiveRunFacts> = {}): LiveRunFacts {
  return {
    runId: "run_engine_test_1",
    pair: ["usgs-earthquakes", "poetrydb"],
    inputs: [liveRecord("usgs-earthquakes", SAMPLE_A), liveRecord("poetrydb", SAMPLE_B)],
    secondSamples: [SECOND_A, SECOND_B],
    creditLines: [{ text: "Earthquake data: U.S. Geological Survey (public domain)." }, { text: "Poems: PoetryDB." }],
    ...overrides,
  };
}

export const ATTEMPT_TEXT: AttemptText = {
  requirementsText: "WHEN the creature wakes THE SYSTEM SHALL show the latest earthquake beside a poem.",
  designText: "The state holds the magnitude and the verse; view draws a title, a stat, a list and buttons.",
};

/** A creature from its four parts. */
export function creature(parts: { readonly meta?: string; readonly setup: string; readonly view: string; readonly on?: string }): string {
  return [
    parts.meta ?? 'const meta = { name: "Probe", mood: "absurd" };',
    parts.setup,
    parts.view,
    parts.on ?? "function on(action, state) { return state; }",
  ].join("\n");
}
