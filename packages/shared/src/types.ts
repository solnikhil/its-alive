// Data models shared by the Page, the Server, the Locked_Frame and the repo
// tools (design: Data Models). Fixed lists and the unions derived from them
// live in creature-contract.ts; this module only composes them.

import type {
  AliveCheckNumber,
  Attempt,
  BLOCK_FIELDS,
  BlockEffectField,
  BlockKind,
  DataTypeTag,
  ErrorType,
  FinalState,
  InputSource,
  JoinTag,
  Mood,
  Stage,
} from "./creature-contract.ts";

// ---------------------------------------------------------------------------
// JSON

/** Any value that survives `JSON.stringify` then `JSON.parse` unchanged. */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** An instant as an ISO 8601 UTC string, e.g. `2026-12-01T09:30:00.000Z`. */
export type IsoTimestamp = string;

// ---------------------------------------------------------------------------
// Catalog (R1, R2, R3)

/** A Catalog_Entry id, unique within the Catalog (R1.2). */
export type CatalogEntryId = string;

/** Attribution a Catalog_Entry's licence or terms require (R1.1, R2.11, R38). */
export interface CreditLine {
  readonly text: string;
  /** Present where the terms require a visible link (e.g. sunrise-sunset.org, R38.3). */
  readonly link?: string;
}

/**
 * A path naming one value to keep from an upstream JSON response when
 * building a Trimmed_Sample (R1.1, R10.3). The full grammar and semantics are
 * documented on `trimSample` in trim.ts; in short:
 *
 * - `a.b.c`: object keys, separated by dots.
 * - `[]`: every item of an array, e.g. `data[].t` or a root array `[].title`.
 * - `[n]`: the item at index n of an array, e.g. `[][1]` (column 1 of every row).
 * - `{x,y,z}`: as the last step only, shorthand for several sibling keys,
 *   e.g. `features[].properties.{mag,place,time}`.
 * - `x|y`: a key spelled differently by different upstream URLs; the first
 *   name present is read and the value is always written as `x`, e.g.
 *   `[].{time_tag,Kp|kp}`. Not allowed in `trimRules` paths, which name keys
 *   by their first name.
 */
export type FieldPath = string;

/**
 * Per-entry trimming rules applied while building a Trimmed_Sample, before
 * the 1,536-byte budget (R2.6, R10.4).
 */
export interface TrimRules {
  /**
   * Caps arrays at a maximum length by keeping their first items. Each key is
   * a FieldPath (no `{...}` group) naming an array inside the kept fields;
   * paths through `[]` cap every matching array, a final `[]` is optional
   * (`features` and `features[]` are the same cap) and the root array is
   * `[]`. Example for PoetryDB:
   * `{ "[]": 1, "[].lines": 12 }` keeps the first poem and its first 12 lines.
   */
  readonly maxItems?: Readonly<Record<FieldPath, number>>;
  /**
   * Caps arrays at a maximum length by keeping their last items, for feeds
   * that list oldest first (NOAA's K-index products). Same path rules as
   * `maxItems`; an array may have only one cap. Example: `{ "[]": 8 }`.
   */
  readonly lastItems?: Readonly<Record<FieldPath, number>>;
}

/**
 * One API in the Catalog (R1.1). The Fossil and Second_Sample are stored
 * beside the entry in `catalog/fossils/`, not in this record (R1.3).
 */
export interface CatalogEntry {
  readonly id: CatalogEntryId;
  readonly name: string;
  /** One line. */
  readonly description: string;
  /** The fixed URL, with its fixed parameter set (R1.1). */
  readonly url: string;
  /** The fields to keep when building a Trimmed_Sample (R1.1, R10.3). See `FieldPath`. */
  readonly fields: readonly FieldPath[];
  /** Optional per-entry trimming rules, e.g. PoetryDB's 12-line cap (R2.6). */
  readonly trimRules?: TrimRules;
  /** The second URL or parameter set, used to take the Second_Sample (R1.1). */
  readonly secondUrl: string;
  /** Hosts the Media_Proxy may fetch images from for this entry (R1.1, R11.4). */
  readonly allowedImageHosts: readonly string[];
  readonly creditLine: CreditLine;
  readonly dataTypeTags: readonly DataTypeTag[];
  readonly moodTags: readonly Mood[];
  /** Explicit place/time join signal for the Pair_Scorer (R5.4; design Departure 6). */
  readonly joinTags: readonly JoinTag[];
  /** True for a Live_Card, false for a Dead_Card. */
  readonly alive: boolean;
}

// ---------------------------------------------------------------------------
// Samples and inputs (R10)

/**
 * The JSON produced by keeping only a Catalog_Entry's named fields from an
 * upstream response, at most 1,536 UTF-8 bytes when serialised (R1.5, R10.3).
 * `alive.fetch` resolves to exactly this value.
 */
export type TrimmedSample = JsonValue;

/** An Input_Record whose sample came from a live upstream fetch (R10.3). */
export interface LiveInputRecord {
  readonly entryId: CatalogEntryId;
  readonly source: Extract<InputSource, "live">;
  readonly sample: TrimmedSample;
  readonly fetchedAt: IsoTimestamp;
}

/** An Input_Record that fell back to the entry's Fossil (R4.4, R10.5). */
export interface FossilInputRecord {
  readonly entryId: CatalogEntryId;
  readonly source: Extract<InputSource, "fossil">;
  readonly sample: TrimmedSample;
  /** The Fossil's original fetch time, not the time of this Run (R10.5, R38.4). */
  readonly fetchedAt: IsoTimestamp;
  /** The real upstream error; absent when the fallback was for politeness spacing (R4.4). */
  readonly errorText?: string;
}

/** A Trimmed_Sample with its entry id, source and fetch time (glossary "Input_Record"). */
export type InputRecord = LiveInputRecord | FossilInputRecord;

/**
 * A fetch that produced no Input_Record: a Dead_Card, or a Live_Card with no
 * Fossil, whose upstream request failed (R10.7, R22.6).
 */
export interface FetchFailure {
  readonly entryId: CatalogEntryId;
  readonly source: "failed";
  readonly attemptedAt: IsoTimestamp;
  /** The real error, e.g. "certificate expired", "timed out after 4 s", "HTTP 404". */
  readonly errorText: string;
}

/** What the Fetcher returns for one side of a Pair. */
export type InputOutcome = InputRecord | FetchFailure;

/** One side of a new Run as `/api/run` returns it (R9.1, R9.4). */
export interface RunInput {
  /** The Input_Record, or the failure of a Dead_Card (R10.7). */
  readonly record: InputOutcome;
  /** The entry's Second_Sample for ALIVE check 3; null for a Dead_Card, which has none (R3.3, R9.4). */
  readonly secondSample: TrimmedSample | null;
  /** The entry's Credit_Line, shown outside the Locked_Frame (R9.4, R38.1). */
  readonly creditLine: CreditLine;
}

/** The body of a successful `/api/run` response (design "HTTP interface"). */
export interface RunResponse {
  readonly runId: string;
  /** A, then B, in the order the visitor picked them. */
  readonly inputs: readonly [RunInput, RunInput];
}

// ---------------------------------------------------------------------------
// Generation and publishing requests (R22.2, R25.4)

/**
 * What a repair request reports about the previous Attempt's failure
 * (R22.2): a format failure, a parse failure (syntax or contract), or the
 * ALIVE check that failed, with the reported error text.
 */
export type RepairFailure =
  | { readonly kind: "format"; readonly errorText: string }
  | { readonly kind: "parse"; readonly errorText: string }
  | { readonly kind: "check"; readonly check: AliveCheckNumber; readonly errorText: string };

/**
 * The body of `POST /api/generate`: Attempt 0 carries nothing else; a repair
 * carries the previous Attempt's failure. The previous Attempt's code is
 * never sent: the Server reads its own copy (R22.2).
 */
export type GenerateRequestBody =
  | { readonly runId: string; readonly attempt: 0 }
  | { readonly runId: string; readonly attempt: 1 | 2; readonly repair: RepairFailure };

/**
 * The body of `POST /api/publish`: everything the browser may claim (R25.4).
 * An ALIVE claim names the Attempt whose Creature_Code lived and carries the
 * expected Result, which the Server checks with the Block_Checker (R25.6) and
 * stores only for replay comparison (R25.7). A burial names the Stage and the
 * error type from the fixed lists (paired as STAGE_ERROR_TYPES allows) and,
 * for a failed ALIVE check, its number. Every other part of a Bundle or
 * Tombstone comes from the Server's own copies and the Catalog (R25.3).
 */
export type PublishRequest =
  | {
      readonly runId: string;
      readonly attempt: Attempt;
      readonly state: "alive";
      readonly expectedResult: readonly unknown[];
    }
  | {
      readonly runId: string;
      readonly attempt: Attempt;
      readonly state: "buried";
      readonly stage: Stage;
      /** Present exactly when the burial names an ALIVE check (`errorTypeNamesCheck`). */
      readonly check?: AliveCheckNumber;
      readonly errorType: ErrorType;
    };

/** The body of a successful `/api/publish` response: the Run joined the Gallery (alive) or the Graveyard (buried). */
export interface PublishResponse {
  readonly runId: string;
  readonly state: FinalState;
}

// ---------------------------------------------------------------------------
// Blocks (R20.4, R20.5)

/** Optional effects any Block may carry, each a number in [0, 1] (R20.5). */
type BlockEffects = Partial<Readonly<Record<BlockEffectField, number>>>;

export interface TitleBlock extends BlockEffects {
  readonly kind: "title";
  readonly text: string;
}
export interface TextBlock extends BlockEffects {
  readonly kind: "text";
  readonly text: string;
}
export interface StatBlock extends BlockEffects {
  readonly kind: "stat";
  readonly label: string;
  /** A string or a finite number. */
  readonly value: string | number;
  readonly unit?: string;
}
export interface MeterBlock extends BlockEffects {
  readonly kind: "meter";
  readonly label: string;
  /** From 0 to 1 inclusive. */
  readonly value: number;
}
export interface ListBlock extends BlockEffects {
  readonly kind: "list";
  /** 1 to 6 strings. */
  readonly items: readonly string[];
}
export interface QuoteBlock extends BlockEffects {
  readonly kind: "quote";
  readonly text: string;
  readonly by?: string;
}
export interface ImageBlock extends BlockEffects {
  readonly kind: "image";
  /** A URL string present in one of the Run's Trimmed_Samples (R20.7). */
  readonly src: string;
  readonly alt: string;
}
export interface ButtonBlock extends BlockEffects {
  readonly kind: "button";
  readonly label: string;
  /** Passed to the Creature's `on` function. */
  readonly action: string;
}

/** One display item returned by a Creature's `view`. */
export type Block = TitleBlock | TextBlock | StatBlock | MeterBlock | ListBlock | QuoteBlock | ImageBlock | ButtonBlock;

/** Any Block that is not a title or a button (glossary "Result_Block"). */
export type ResultBlock = Exclude<Block, TitleBlock | ButtonBlock>;

/**
 * The ordered list of Block lists a Creature shows: after `setup` + `view`,
 * then after triggering each button once, in Block order (OD-11).
 */
export type Result = readonly (readonly Block[])[];

// Compile-time agreement between the Block type and the fixed lists in
// creature-contract.ts. A mismatch fails `npm run typecheck`.
type BlockOf<K extends BlockKind> = Extract<Block, { kind: K }>;
type FieldsOf<K extends BlockKind> = Exclude<keyof BlockOf<K>, "kind" | BlockEffectField>;
type RequiredFieldsOf<K extends BlockKind> = {
  [F in FieldsOf<K>]-?: object extends Pick<BlockOf<K>, F> ? never : F;
}[FieldsOf<K>];
type TableRequired<K extends BlockKind> = (typeof BLOCK_FIELDS)[K]["required"][number];
type TableOptional<K extends BlockKind> = (typeof BLOCK_FIELDS)[K]["optional"][number];
type Same<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false;
type BlockFieldsAgree = {
  [K in BlockKind]: Same<RequiredFieldsOf<K>, TableRequired<K>> extends true
    ? Same<Exclude<FieldsOf<K>, RequiredFieldsOf<K>>, TableOptional<K>>
    : false;
}[BlockKind];
type BlockKindsAgree = Same<Block["kind"], BlockKind>;
type Assert<T extends true> = T;
/** Type-level proof that `Block` matches `BLOCK_KINDS` and `BLOCK_FIELDS`. Carries no runtime value. */
export type BlockContractAgreement = [Assert<BlockKindsAgree>, Assert<BlockFieldsAgree>];

// ---------------------------------------------------------------------------
// Creature (R19.3)

/** The Creature's `meta` object literal. */
export interface CreatureMeta {
  readonly name: string;
  readonly mood: Mood;
}

// ---------------------------------------------------------------------------
// Bundle (R30)

/** The Bundle schema version written by this code. Loaders reject other versions. */
export const BUNDLE_SCHEMA_VERSION = 1;

/** A stored image the Creature shows, with its bytes held separately by the Bundle_Store. */
export interface BundleImage {
  /** The upstream URL, exactly as it appears in a Trimmed_Sample (R20.7, R21.10). */
  readonly src: string;
  /** Key of the stored image bytes in the Bundle_Store (R12.4). */
  readonly bytesKey: string;
}

/** The saved record of an ALIVE Run, from which the Gallery replays (R30.1). */
export interface Bundle {
  readonly schema: typeof BUNDLE_SCHEMA_VERSION;
  readonly runId: string;
  /** Catalog_Entry ids of A and B, in pick order. */
  readonly pair: readonly [CatalogEntryId, CatalogEntryId];
  readonly creature: CreatureMeta;
  readonly creatureCode: string;
  readonly requirementsText: string;
  readonly designText: string;
  /** Input_Records for A and B, with source and fetch time. */
  readonly inputs: readonly [InputRecord, InputRecord];
  /** Second_Samples for A and B (ALIVE check 3). */
  readonly secondSamples: readonly [TrimmedSample, TrimmedSample];
  readonly images: readonly BundleImage[];
  readonly creditLines: readonly CreditLine[];
  /** Used only to compare replays; never displayed (R25.7). */
  readonly expectedResult: Result;
}
