// The request shape of every `/api/*` endpoint in design.md "HTTP interface"
// (task 10.4; R25.1, R25.4). Each `parse*` function takes the raw browser
// value (a parsed JSON body or the query string) and returns a typed value
// holding only the fields the endpoint accepts, or throws `ApiError`.
// Handlers receive only these values.

import {
  ALIVE_CHECK_NUMBERS,
  ATTEMPTS,
  ERROR_TYPES,
  FINAL_STATES,
  REPORT_REASONS,
  RUN_ID_MAX_LENGTH,
  RUN_ID_PATTERN,
  STAGES,
  errorTypeNamesCheck,
  getCatalogEntry,
  isAliveCheckNumber,
  isAttempt,
  isErrorType,
  isErrorTypeOfStage,
  isFinalState,
  isReportReason,
  isStage,
  type CatalogEntry,
  type GenerateRequestBody,
  type PublishRequest as SharedPublishRequest,
  type ReportReason,
} from "@its-alive/shared";
import { ApiError } from "./http.ts";
import { anyArray, httpUrl, integerString, invalid, member, object, optional, readQuery, string } from "./validate.ts";

// ---------------------------------------------------------------------------
// Shared value shapes

/** The shape of a Catalog id: lowercase words joined by single hyphens, e.g. `usgs-earthquakes`. */
export const CATALOG_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const CATALOG_ID_MAX_LENGTH = 64;

/**
 * The shape of a Run_Id or creature id the browser sends back. Server-made
 * Run_Ids are 32 lowercase hex characters (`newRunId`); the check is looser so
 * that it only guarantees a short, URL-safe token, and the lookup decides
 * whether the id exists. Shared with the Bundle format (bundle.ts).
 */
export { RUN_ID_MAX_LENGTH, RUN_ID_PATTERN };

/** Longest bot-check token accepted (R9.5; Turnstile tokens are up to 2,048 characters). */
export const BOT_TOKEN_MAX_LENGTH = 2048;
/** Longest media URL accepted on `/api/media`. */
export const MEDIA_URL_MAX_LENGTH = 2048;
/** Gallery and Graveyard pages are numbered from 1. */
export const MAX_PAGE = 10_000;

const catalogIdShape = string({
  maxLength: CATALOG_ID_MAX_LENGTH,
  pattern: CATALOG_ID_PATTERN,
  patternText: "must be a Catalog id (lowercase letters, digits and single hyphens)",
});
const runId = string({ maxLength: RUN_ID_MAX_LENGTH, pattern: RUN_ID_PATTERN, patternText: "must be a Run id (letters, digits, '_' and '-')" });
const attempt = member(isAttempt, ATTEMPTS);

/** An unguessable Run_Id: 128 random bits as 32 lowercase hex characters (R9.1). */
export function newRunId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

// ---------------------------------------------------------------------------
// POST /api/run  { a, b, botToken? }  (R9.1-R9.3, R9.5, R11.2)

export interface RunRequest {
  readonly a: CatalogEntry;
  readonly b: CatalogEntry;
  readonly botToken?: string;
}

const runBody = object({
  a: catalogIdShape,
  b: catalogIdShape,
  botToken: optional(string({ maxLength: BOT_TOKEN_MAX_LENGTH })),
});

/**
 * Two different Catalog entries. An unknown id is `unknown-id` naming the id
 * (R9.2); the same id twice is `same-id` (R9.3). Any URL, host or path in
 * the body is ignored (R11.2): only `a`, `b` and `botToken` are read.
 */
export function parseRunRequest(body: unknown): RunRequest {
  const input = runBody(body, "");
  const a = getCatalogEntry(input.a);
  if (a === undefined) throw new ApiError("unknown-id", { field: "a", id: input.a });
  const b = getCatalogEntry(input.b);
  if (b === undefined) throw new ApiError("unknown-id", { field: "b", id: input.b });
  if (a.id === b.id) throw new ApiError("same-id");
  return input.botToken === undefined ? { a, b } : { a, b, botToken: input.botToken };
}

// ---------------------------------------------------------------------------
// POST /api/generate  { runId, attempt, repair? }  (R13, R22.2)

/** What a repair request reports about the previous Attempt's failure (R22.2): a format, parse or ALIVE check failure. */
export const REPAIR_FAILURE_KINDS = ["format", "parse", "check"] as const;
export type RepairFailureKind = (typeof REPAIR_FAILURE_KINDS)[number];

/**
 * Longest error text a repair request may carry, in UTF-16 units. The Page
 * sends at most the 2,000 characters the Harness and Parse_Check report
 * (R18.5); the Server cuts it to 2,000 again for the prompt (R22.2). The
 * extra room only keeps a slightly longer report from failing the request.
 */
export const REPAIR_ERROR_TEXT_MAX_LENGTH = 8_000;

/**
 * Attempt 0 is the first generation and carries nothing else. Attempts 1 and
 * 2 are repairs and carry the previous Attempt's failure, from fixed lists
 * plus the reported error text (R22.2, R25.4). The previous Attempt's code
 * is never taken from the browser: the Server reads its own copy.
 */
export type GenerateRequest = GenerateRequestBody;

const isRepairFailureKind = (value: unknown): value is RepairFailureKind => REPAIR_FAILURE_KINDS.some((kind) => kind === value);

const repairBody = object({
  kind: member(isRepairFailureKind, REPAIR_FAILURE_KINDS),
  check: optional(member(isAliveCheckNumber, ALIVE_CHECK_NUMBERS)),
  errorText: string({ maxLength: REPAIR_ERROR_TEXT_MAX_LENGTH, allowEmpty: true }),
});

const generateBody = object({ runId, attempt, repair: optional(repairBody) });

export function parseGenerateRequest(body: unknown): GenerateRequest {
  const input = generateBody(body, "");
  if (input.attempt === 0) {
    if (input.repair !== undefined) throw invalid("repair", "must be absent when attempt is 0");
    return { runId: input.runId, attempt: 0 };
  }
  if (input.repair === undefined) throw invalid("repair", "is required when attempt is 1 or 2");
  const { kind, check, errorText } = input.repair;
  if (kind === "check") {
    if (check === undefined) throw invalid("repair.check", 'is required when kind is "check"');
    return { runId: input.runId, attempt: input.attempt, repair: { kind, check, errorText } };
  }
  if (check !== undefined) throw invalid("repair.check", 'must be absent unless kind is "check"');
  return { runId: input.runId, attempt: input.attempt, repair: { kind, errorText } };
}

// ---------------------------------------------------------------------------
// GET /api/media?runId=&url=  (R12)

export interface MediaRequest {
  readonly runId: string;
  /** Exactly as sent; the Media_Proxy's `assertMediaUrl` decides whether it may be fetched (R11.4, R12.1). */
  readonly url: string;
}

const mediaQuery = object({ runId, url: httpUrl(MEDIA_URL_MAX_LENGTH) });

export function parseMediaRequest(url: URL): MediaRequest {
  return mediaQuery(readQuery(url, ["runId", "url"]), "");
}

// ---------------------------------------------------------------------------
// POST /api/publish  (R25.4-R25.8, R26)

/**
 * What the browser may claim when publishing (R25.4): the Run_Id, the
 * Attempt, the final state, the failed Stage and check number and the error
 * type from fixed lists, and the expected Result. Everything else in a
 * Bundle or Tombstone comes from the Server's own copies (R25.3). The shape
 * is shared with the Page's Run_Controller.
 */
export type PublishRequest = SharedPublishRequest;

const publishBody = object({
  runId,
  attempt,
  state: member(isFinalState, FINAL_STATES),
  stage: optional(member(isStage, STAGES)),
  check: optional(member(isAliveCheckNumber, ALIVE_CHECK_NUMBERS)),
  errorType: optional(member(isErrorType, ERROR_TYPES)),
  expectedResult: optional(anyArray),
});

/**
 * An ALIVE claim carries the expected Result and no failure fields; a burial
 * carries the failed Stage and the error type, paired as STAGE_ERROR_TYPES
 * allows, and the check number exactly when the burial names an ALIVE check
 * (`errorTypeNamesCheck`). Only the declared fields are read: any other
 * field, text included, is dropped here and never reaches the handler.
 */
export function parsePublishRequest(body: unknown): PublishRequest {
  const input = publishBody(body, "");
  if (input.state === "alive") {
    for (const field of ["stage", "check", "errorType"] as const) {
      if (input[field] !== undefined) throw invalid(field, 'must be absent when state is "alive"');
    }
    if (input.expectedResult === undefined) throw invalid("expectedResult", 'is required when state is "alive"');
    return { runId: input.runId, attempt: input.attempt, state: "alive", expectedResult: input.expectedResult };
  }
  if (input.stage === undefined) throw invalid("stage", 'is required when state is "buried"');
  if (input.errorType === undefined) throw invalid("errorType", 'is required when state is "buried"');
  const { stage, errorType } = input;
  if (!isErrorTypeOfStage(stage, errorType)) throw invalid("errorType", `is not a failure of stage "${stage}"`);
  const base = { runId: input.runId, attempt: input.attempt, state: "buried", stage, errorType } as const;
  if (errorTypeNamesCheck(stage, errorType)) {
    if (input.check === undefined) throw invalid("check", "is required when an ALIVE check failed");
    return { ...base, check: input.check };
  }
  if (input.check !== undefined) throw invalid("check", "must be absent unless an ALIVE check failed");
  return base;
}

// ---------------------------------------------------------------------------
// POST /api/report  { creatureId, reason }  (R39.2, R39.3)

export interface ReportRequest {
  readonly creatureId: string;
  readonly reason: ReportReason;
}

const reportBody = object({ creatureId: runId, reason: member(isReportReason, REPORT_REASONS) });

export function parseReportRequest(body: unknown): ReportRequest {
  return reportBody(body, "");
}

// ---------------------------------------------------------------------------
// GET /api/gallery?page=  and  GET /api/graveyard?page=  (R35, R36)

export interface PageRequest {
  /** 1-based page number; 1 when absent. */
  readonly page: number;
}

const pageQuery = object({ page: optional(integerString(1, MAX_PAGE)) });

export function parsePageRequest(url: URL): PageRequest {
  return { page: pageQuery(readQuery(url, ["page"]), "").page ?? 1 };
}
