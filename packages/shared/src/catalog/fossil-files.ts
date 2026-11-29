// File naming for the Catalog's saved samples in `catalog/fossils/` (R1.3).
//
// Each Live_Card has three files, all written by the Resurrect_Script:
//
// - `<id>.fossil.json`: the Fossil, the Trimmed_Sample of the fixed URL.
// - `<id>.second.json`: the Second_Sample, from the second URL.
// - `<id>.tested.json`: the last successful re-test (a `FossilTestRecord`):
//   when it ran, each request's HTTP status and response time, and the
//   SHA-256 of the two sample files it wrote, so a half-finished refresh is
//   detectable.
//
// Dead_Cards have none of these (R3.3). Each Dead_Card has one file instead:
//
// - `<id>.dead.json`: the last re-test that found it dead (a
//   `DeadCardTestRecord`): when it ran and, for the fixed URL stored in the
//   Catalog (R3.2) and the second URL, the HTTP status if any and the real
//   error text. It holds no sample, so it is not a Fossil. Build-time
//   validation and the Graveyard can show what killed the card without
//   making a request.
//
// The names live in shared code so the Resurrect_Script, build-time
// validation (task 3.10) and the re-test hook (task 3.8) agree on them.

import type { CatalogEntryId, IsoTimestamp } from "../types.ts";

/** The three files kept per Live_Card. */
export const FOSSIL_FILE_KINDS = ["fossil", "second", "tested"] as const;
export type FossilFileKind = (typeof FOSSIL_FILE_KINDS)[number];

/** The one file kept per Dead_Card. */
export const DEAD_CARD_FILE_KIND = "dead";
export type DeadCardFileKind = typeof DEAD_CARD_FILE_KIND;

/** Every kind of file in the fossils directory. */
export type CatalogSampleFileKind = FossilFileKind | DeadCardFileKind;

/** The fossils directory, relative to the repository root. */
export const FOSSIL_DIR_FROM_ROOT = "packages/shared/src/catalog/fossils";

/** The catalog entries module, relative to the repository root. */
export const CATALOG_ENTRIES_FROM_ROOT = "packages/shared/src/catalog/entries.ts";

/** `<id>.<kind>.json`. */
export function fossilFileName(id: CatalogEntryId, kind: CatalogSampleFileKind): string {
  return `${id}.${kind}.json`;
}

const FILE_NAME = /^(.+)\.(fossil|second|tested|dead)\.json$/;

/** The id and kind a fossils-directory file name stands for, or undefined for any other name. */
export function parseFossilFileName(name: string): { readonly id: CatalogEntryId; readonly kind: CatalogSampleFileKind } | undefined {
  const match = FILE_NAME.exec(name);
  const id = match?.[1];
  const kind = match?.[2];
  if (id === undefined || id.includes("/") || id.includes("\\")) return undefined;
  if (kind !== "fossil" && kind !== "second" && kind !== "tested" && kind !== DEAD_CARD_FILE_KIND) return undefined;
  return { id, kind };
}

/** One request of a successful re-test. */
export interface FossilTestRequest {
  readonly url: string;
  readonly httpStatus: number;
  readonly responseMs: number;
  /** Lowercase hex SHA-256 of the sample file's exact bytes. */
  readonly sha256: string;
}

/** Contents of `<id>.tested.json`: the last re-test that refreshed both samples (R7.2, R8.3). */
export interface FossilTestRecord {
  readonly entryId: CatalogEntryId;
  readonly testedAt: IsoTimestamp;
  readonly fossil: FossilTestRequest;
  readonly second: FossilTestRequest;
}

/** One request of a Dead_Card re-test. */
export interface DeadCardTestRequest {
  readonly url: string;
  /** Absent when no HTTP response arrived (network error, timeout). */
  readonly httpStatus?: number;
  readonly responseMs: number;
  /**
   * The real error text, e.g. `fetch failed: certificate has expired
   * (CERT_HAS_EXPIRED)`. Absent only when this request answered with every
   * field while the other one failed.
   */
  readonly error?: string;
}

/**
 * Contents of `<id>.dead.json`: the last re-test that found a Dead_Card dead
 * (R3.2, R3.3). At least one request carries an error; a card where both
 * answer is not dead and gets no new record.
 */
export interface DeadCardTestRecord {
  readonly entryId: CatalogEntryId;
  readonly testedAt: IsoTimestamp;
  readonly fixed: DeadCardTestRequest;
  readonly second: DeadCardTestRequest;
}
