// Fixed lists shared by the Page, the Server, the Locked_Frame and the repo
// tools. Each list is a readonly tuple; its union type is derived from it, so
// a value is valid exactly when it appears in the list.
//
// The creature contract itself (top-level names, block kinds and fields,
// moods, limits) must match `.kiro/steering/creature-codegen.md` word for
// word, because that file is the prompt the model sees (R42).
//
// This module holds data and membership guards only. Validation logic lives
// in block-checker.ts, markers.ts and the Page's parse check.

/**
 * Returns a type guard for membership in a readonly tuple of literals.
 * Calling it has no side effects, so bundlers drop the guards a bundle does
 * not use (the Locked_Frame's inline script imports only HARNESS_LIMITS).
 */
/* @__NO_SIDE_EFFECTS__ */
function memberOf<const T extends readonly (string | number)[]>(list: T): (value: unknown) => value is T[number] {
  const set: ReadonlySet<unknown> = new Set(list);
  return (value: unknown): value is T[number] => set.has(value);
}

// ---------------------------------------------------------------------------
// Moods (R19.3, R33.7) and catalog tags (R1.1, R5)

/** Creature moods; also used as Catalog_Entry mood tags (R5.5). */
export const MOODS = ["cute", "ominous", "absurd"] as const;
export type Mood = (typeof MOODS)[number];
export const isMood = memberOf(MOODS);

/** Catalog_Entry data-type tags (R1.1, R5.1, R5.6). */
export const DATA_TYPE_TAGS = ["number", "text", "time", "place", "image", "list", "plain-text"] as const;
export type DataTypeTag = (typeof DATA_TYPE_TAGS)[number];
export const isDataTypeTag = memberOf(DATA_TYPE_TAGS);

/** Join tags: the shared dimensions that raise a Pair_Score (R5.4). */
export const JOIN_TAGS = ["place", "time"] as const;
export type JoinTag = (typeof JOIN_TAGS)[number];
export const isJoinTag = memberOf(JOIN_TAGS);

// ---------------------------------------------------------------------------
// Inputs (R10, R17.5)

/** The two sample slots a creature reads with `alive.fetch("A" | "B")`. */
export const SAMPLE_SLOTS = ["A", "B"] as const;
export type SampleSlot = (typeof SAMPLE_SLOTS)[number];
export const isSampleSlot = memberOf(SAMPLE_SLOTS);

/** Where a usable Input_Record's sample came from (R10.3, R10.5). */
export const INPUT_SOURCES = ["live", "fossil"] as const;
export type InputSource = (typeof INPUT_SOURCES)[number];
export const isInputSource = memberOf(INPUT_SOURCES);

// ---------------------------------------------------------------------------
// Generation output markers (R14)

/** The four Marker_Lines, in the only order the Stream_Splitter accepts. */
export const MARKER_LINES = ["@@REQUIREMENTS@@", "@@DESIGN@@", "@@CODE@@", "@@END@@"] as const;
export type MarkerLine = (typeof MARKER_LINES)[number];
export const isMarkerLine = memberOf(MARKER_LINES);

/** The three sections between the markers, shown in the Panels (R14.1, R32). */
export const SECTIONS = ["requirements", "design", "code"] as const;
export type Section = (typeof SECTIONS)[number];
export const isSection = memberOf(SECTIONS);

// ---------------------------------------------------------------------------
// Creature code contract (R19)

/**
 * The exactly-four top-level declarations a Creature may contain, in the
 * order the prompt lists them. `setup` is the only async function (R19.4).
 */
export const CREATURE_DECLARATIONS = [
  { name: "meta", kind: "const", async: false, params: [] },
  { name: "setup", kind: "function", async: true, params: ["alive"] },
  { name: "view", kind: "function", async: false, params: ["state"] },
  { name: "on", kind: "function", async: false, params: ["action", "state"] },
] as const;
export type CreatureDeclaration = (typeof CREATURE_DECLARATIONS)[number];

/** The four top-level names of a Creature: meta, setup, view, on. */
export const CREATURE_NAMES = ["meta", "setup", "view", "on"] as const satisfies readonly CreatureDeclaration["name"][];
export type CreatureName = (typeof CREATURE_NAMES)[number];
export const isCreatureName = memberOf(CREATURE_NAMES);

/** The Creature functions that can be running when a fault is reported (R18.1). */
export const CREATURE_FUNCTIONS = ["setup", "view", "on"] as const satisfies readonly CreatureName[];
export type CreatureFunction = (typeof CREATURE_FUNCTIONS)[number];
export const isCreatureFunction = memberOf(CREATURE_FUNCTIONS);

// ---------------------------------------------------------------------------
// Blocks (R20)

/** The eight Block kinds, in the order the prompt lists them. */
export const BLOCK_KINDS = ["title", "text", "stat", "meter", "list", "quote", "image", "button"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];
export const isBlockKind = memberOf(BLOCK_KINDS);

/** Block kinds that count as a Result_Block: every kind except title and button. */
export const RESULT_BLOCK_KINDS = ["text", "stat", "meter", "list", "quote", "image"] as const satisfies readonly BlockKind[];
export type ResultBlockKind = (typeof RESULT_BLOCK_KINDS)[number];
export const isResultBlockKind = memberOf(RESULT_BLOCK_KINDS);

/** Optional visual-effect fields any Block may carry, each a number in [0, 1] (R20.5). */
export const BLOCK_EFFECT_FIELDS = ["shake", "glow"] as const;
export type BlockEffectField = (typeof BLOCK_EFFECT_FIELDS)[number];

/**
 * The fields each Block kind may carry, besides `kind` and the effect fields
 * (R20.4). No other field is allowed. `types.ts` asserts at compile time that
 * this table and the `Block` type agree.
 */
export const BLOCK_FIELDS = {
  title: { required: ["text"], optional: [] },
  text: { required: ["text"], optional: [] },
  stat: { required: ["label", "value"], optional: ["unit"] },
  meter: { required: ["label", "value"], optional: [] },
  list: { required: ["items"], optional: [] },
  quote: { required: ["text"], optional: ["by"] },
  image: { required: ["src", "alt"], optional: [] },
  button: { required: ["label", "action"], optional: [] },
} as const satisfies Record<BlockKind, { readonly required: readonly string[]; readonly optional: readonly string[] }>;

/** Numeric limits of the Block contract (R20.1, R20.4, R20.5). */
export const BLOCK_LIMITS = {
  minBlocks: 3,
  maxBlocks: 8,
  minListItems: 1,
  maxListItems: 6,
  /** Inclusive range of meter `value`, `shake` and `glow`. */
  unitMin: 0,
  unitMax: 1,
} as const;

// ---------------------------------------------------------------------------
// Runs, checks and failures (R21, R22, R23, R25.4, R26.3)

/** Attempt numbers: 0 is the first generation, 1 and 2 are repairs (R22). */
export const ATTEMPTS = [0, 1, 2] as const;
export type Attempt = (typeof ATTEMPTS)[number];
export const isAttempt = memberOf(ATTEMPTS);

/** The Stages of a Run (glossary "Stage"). */
export const STAGES = ["fetch", "generate", "parse", "run", "check", "repair"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = memberOf(STAGES);

/** The two final Run states (R23.1). */
export const FINAL_STATES = ["alive", "buried"] as const;
export type FinalState = (typeof FINAL_STATES)[number];
export const isFinalState = memberOf(FINAL_STATES);

/** The six ALIVE checks, in the order the Verdict_Engine runs them (R21.3–R21.8). */
export const ALIVE_CHECKS = [
  { number: 1, name: "both inputs read" },
  { number: 2, name: "shows something real" },
  { number: 3, name: "both inputs matter" },
  { number: 4, name: "button does something" },
  { number: 5, name: "no faults" },
  { number: 6, name: "replays" },
] as const;
export type AliveCheck = (typeof ALIVE_CHECKS)[number];

export const ALIVE_CHECK_NUMBERS = [1, 2, 3, 4, 5, 6] as const satisfies readonly AliveCheck["number"][];
export type AliveCheckNumber = (typeof ALIVE_CHECK_NUMBERS)[number];
export const isAliveCheckNumber = memberOf(ALIVE_CHECK_NUMBERS);

export type AliveCheckName = AliveCheck["name"];

/** The name of an ALIVE check, by number. */
export const ALIVE_CHECK_NAMES: { readonly [N in AliveCheckNumber]: Extract<AliveCheck, { number: N }>["name"] } = {
  1: "both inputs read",
  2: "shows something real",
  3: "both inputs matter",
  4: "button does something",
  5: "no faults",
  6: "replays",
};

/**
 * Failure categories. The browser may send only one of these when
 * publishing (R25.4), and the shared Graveyard builds a cause of death only
 * from these, the Stage and the check name (R26.3, OD-13).
 */
export const ERROR_TYPES = [
  // fetch
  "fetch-failed", // upstream failed and no Fossil exists (R10.7, R22.6)
  // generate
  "generation-timeout", // 45 s / 30 s total or 10 s idle (R13.5, R13.6)
  "provider-error", // OpenRouter error (R13.9)
  "provider-credit-limit", // OpenRouter credit or key cap (R13.9, R28.8)
  // parse
  "format", // missing or out-of-order Marker_Line (R14.4)
  "syntax", // the parser rejected the Creature_Code (R18.4)
  "contract", // a Creature contract rule was broken (R19.5)
  // run / check
  "thrown", // Creature code threw (R18.1)
  "unhandled-rejection", // Creature code left a promise rejected (R18.1)
  "forbidden-api", // network, eval, timers or DOM use (R16.3, R16.4)
  "policy-violation", // Content-Security-Policy violation (R18.2)
  "execution-timeout", // Execution exceeded 10 s (R16.5)
  "state-not-json", // state did not survive JSON round-trip (R19.6, R19.7)
  "invalid-blocks", // `view` returned a value the Block_Checker rejects (R21.4)
  "check-failed", // an ALIVE check's condition was not met, with no fault
  // run-wide
  "out-of-quota", // Quota_Guard refused a repair (R22.8)
  "ran-out-of-time", // 300 s Run deadline (R23.2)
  "lost-connection", // the Page lost the Server (R40.3)
] as const;
export type ErrorType = (typeof ERROR_TYPES)[number];
export const isErrorType = memberOf(ERROR_TYPES);

/**
 * Cause-of-death text for each error type. The three phrases the
 * requirements fix are used verbatim (R22.8, R23.2, R40.3).
 */
export const ERROR_TYPE_CAUSES: Readonly<Record<ErrorType, string>> = {
  "fetch-failed": "an API did not answer",
  "generation-timeout": "the model fell silent",
  "provider-error": "the model provider failed",
  "provider-credit-limit": "out of quota",
  format: "the creature came out in the wrong shape",
  syntax: "the creature's code would not parse",
  contract: "the creature broke the contract",
  thrown: "the creature threw an error",
  "unhandled-rejection": "the creature left a promise rejected",
  "forbidden-api": "the creature reached for something forbidden",
  "policy-violation": "the creature hit the frame's policy",
  "execution-timeout": "the creature took longer than 10 seconds",
  "state-not-json": "the creature's state was not plain JSON",
  "invalid-blocks": "the creature showed invalid blocks",
  "check-failed": "the creature failed an ALIVE check",
  "out-of-quota": "out of quota",
  "ran-out-of-time": "ran out of time",
  "lost-connection": "lost connection to the lab",
};

/**
 * Error types that can end a Run at any Stage: the 300 s Run deadline
 * (R23.2) and the Page losing the Server (R40.3).
 */
export const RUN_WIDE_ERROR_TYPES = ["ran-out-of-time", "lost-connection"] as const satisfies readonly ErrorType[];

/** The runtime fault kinds: a fault in any Execution fails check 5 or, in a replay, check 6 (R21.7, R21.8). */
const FAULT_ERROR_TYPES = [
  "thrown",
  "unhandled-rejection",
  "forbidden-api",
  "policy-violation",
  "execution-timeout",
  "state-not-json",
  "contract",
] as const satisfies readonly ErrorType[];

/**
 * The error types a Run may be buried with at each Stage, besides the
 * run-wide ones (design.md "Error Handling"; R22.5-R22.8, R25.4, R26.3).
 * The Run_Controller buries only with a pair from this table and the publish
 * endpoint accepts only such a pair, so a Tombstone's cause always names a
 * failure that can happen at its Stage.
 *
 * - fetch: an input is missing (R22.6), or the Server refused to create the
 *   Run because today's writes are used up (R27.5).
 * - generate: the Attempt's stream timed out or OpenRouter failed (R22.7),
 *   or the quota refused the first generation (R28.4).
 * - parse: a format, syntax or contract failure on Attempt 2 (R22.5).
 * - run: the Executions themselves have no failure of their own: a fault is
 *   a check 5 failure (design.md state diagram, run --> check).
 * - check: an ALIVE check failed on Attempt 2 (R22.5): a runtime fault
 *   (checks 5 and 6), invalid blocks (check 2) or an unmet condition.
 * - repair: the quota refused the repair (R22.8) or its model call failed
 *   before its stream started.
 */
export const STAGE_ERROR_TYPES: Readonly<Record<Stage, readonly ErrorType[]>> = {
  fetch: ["fetch-failed", "out-of-quota"],
  generate: ["generation-timeout", "provider-error", "provider-credit-limit", "out-of-quota"],
  parse: ["format", "syntax", "contract"],
  run: [],
  check: [...FAULT_ERROR_TYPES, "invalid-blocks", "check-failed"],
  repair: ["out-of-quota", "generation-timeout", "provider-error", "provider-credit-limit"],
};

/** True when a Run may be buried at `stage` with `errorType` (STAGE_ERROR_TYPES or a run-wide type). */
export function isErrorTypeOfStage(stage: Stage, errorType: ErrorType): boolean {
  return (RUN_WIDE_ERROR_TYPES as readonly ErrorType[]).includes(errorType) || STAGE_ERROR_TYPES[stage].includes(errorType);
}

/**
 * True when a burial with `errorType` at `stage` names an ALIVE check: every
 * check-Stage failure except the run-wide ones (R21.9, R25.4).
 */
export function errorTypeNamesCheck(stage: Stage, errorType: ErrorType): boolean {
  return stage === "check" && !(RUN_WIDE_ERROR_TYPES as readonly ErrorType[]).includes(errorType);
}

// ---------------------------------------------------------------------------
// Reports (R39.2)

/** The reasons a visitor may give when reporting a creature. */
export const REPORT_REASONS = ["offensive", "broken", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const isReportReason = memberOf(REPORT_REASONS);

// ---------------------------------------------------------------------------
// Harness limits (R16.5, R18.5, R22.2)

export const HARNESS_LIMITS = {
  /** An Execution is terminated after this many milliseconds (R16.5). */
  executionTimeoutMs: 10_000,
  /** Reported error messages are cut to this many characters (R18.5, R22.2). */
  maxErrorMessageChars: 2_000,
} as const;
