// The Quota_Guard (task 17.1; R22.8, R28.1-R28.4, R28.6, OD-8).
//
// Every model call, first generation and repair alike, is counted in
// `quota_day` under two scopes for the current UTC day: `global` (at most
// 150 a day across all visitors) and the caller's Visitor_Key (at most 10 a
// day). The day key is the UTC date of the request, so both counters reset
// at 00:00 UTC.
//
// A call is claimed, never just checked. One D1 batch (a transaction, so
// nothing else runs between its statements) does three things:
//
// 1. inserts the Attempt's `generation_text` row holding this request's
//    claim marker, but only when both of today's counters are below their
//    limits and the Attempt has no row yet;
// 2. and 3. add one to the global counter and to the visitor's counter, but
//    only when the row from step 1 holds this request's marker.
//
// So a claim either takes one slot of each limit and the Attempt, or takes
// nothing. Two requests racing for the last slot cannot both pass, and the
// same Attempt cannot be claimed twice (R13.2: one call per Attempt). The
// claim is the last step before the model call; a refusal means no call is
// made (R28.4). The marker is an SSE comment, which every SSE reader
// ignores; the Generator replaces the whole value with the Attempt's raw
// stream when the stream ends.

import { QUOTA_LIMITS, type QuotaRefusalReason } from "@its-alive/shared";
import { sql, utcDay, type Db, type Statement } from "./db.ts";
import { ApiError } from "./http.ts";

/** Model calls allowed per UTC day (R28.2, R28.3); defined in shared so repo tools plan within the same limits. */
export { QUOTA_LIMITS };

/** The `quota_day.scope` of the counter shared by all visitors. A Visitor_Key is 64 hex digits, so it never equals this. */
export const GLOBAL_QUOTA_SCOPE = "global";

const DAY_MS = 86_400_000;

/** Epoch ms of the next 00:00 UTC after `now`: when today's quota opens again (OD-8). */
export function quotaResetAt(now: number): number {
  return (Math.floor(now / DAY_MS) + 1) * DAY_MS;
}

/** The prefix of every claim marker. */
export const CLAIM_MARKER_PREFIX = ": its-alive-claim ";

/** A fresh claim marker: an SSE comment line naming 128 random bits. */
export function newClaimMarker(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `${CLAIM_MARKER_PREFIX}${hex}\n`;
}

/** Whether a stored `raw_sse` value is still a claim marker: the Attempt's stream has not been stored yet. */
export function isClaimMarker(rawSse: string): boolean {
  return rawSse.startsWith(CLAIM_MARKER_PREFIX);
}

/** One model call to claim: the Attempt it is for, the caller and the request time. */
export interface ModelCallClaim {
  readonly runId: string;
  readonly attempt: number;
  readonly visitorKey: string;
  /** Epoch ms of the request; picks the UTC day. */
  readonly now: number;
  /** From `newClaimMarker()`; unique to this request. */
  readonly marker: string;
}

export type ClaimRefusal = QuotaRefusalReason | "attempt-already-made";

export type ClaimOutcome = { readonly ok: true } | { readonly ok: false; readonly refusal: Exclude<ClaimRefusal, "credit-limit"> };

/** The claim batch: the conditional Attempt row, then the two conditional counter increments. */
export function claimStatements(claim: ModelCallClaim): Statement[] {
  if (claim.visitorKey === GLOBAL_QUOTA_SCOPE || claim.visitorKey === "") throw new RangeError("a Visitor_Key cannot be the global quota scope");
  const day = utcDay(claim.now);
  const attemptRow = sql(
    [
      "INSERT INTO generation_text (run_id, attempt, raw_sse)",
      "SELECT ?1, ?2, ?3",
      "WHERE coalesce((SELECT count FROM quota_day WHERE utc_day = ?4 AND scope = ?5), 0) < ?6",
      "AND coalesce((SELECT count FROM quota_day WHERE utc_day = ?4 AND scope = ?7), 0) < ?8",
      "ON CONFLICT (run_id, attempt) DO NOTHING",
    ].join(" "),
    claim.runId,
    claim.attempt,
    claim.marker,
    day,
    GLOBAL_QUOTA_SCOPE,
    QUOTA_LIMITS.global,
    claim.visitorKey,
    QUOTA_LIMITS.visitor,
  );
  const counter = (scope: string): Statement =>
    sql(
      [
        "INSERT INTO quota_day (utc_day, scope, count)",
        "SELECT ?1, ?2, 1",
        "WHERE EXISTS (SELECT 1 FROM generation_text WHERE run_id = ?3 AND attempt = ?4 AND raw_sse = ?5)",
        "ON CONFLICT (utc_day, scope) DO UPDATE SET count = count + 1",
      ].join(" "),
      day,
      scope,
      claim.runId,
      claim.attempt,
      claim.marker,
    );
  return [attemptRow, counter(GLOBAL_QUOTA_SCOPE), counter(claim.visitorKey)];
}

/** Today's counts for the global scope and one Visitor_Key. One query. */
export async function quotaUsage(db: Db, visitorKey: string, now: number): Promise<{ readonly global: number; readonly visitor: number }> {
  const day = utcDay(now);
  const row = await db.first<{ global_count: number; visitor_count: number }>(
    sql(
      [
        "SELECT coalesce((SELECT count FROM quota_day WHERE utc_day = ?1 AND scope = ?2), 0) AS global_count,",
        "coalesce((SELECT count FROM quota_day WHERE utc_day = ?1 AND scope = ?3), 0) AS visitor_count",
      ].join(" "),
      day,
      GLOBAL_QUOTA_SCOPE,
      visitorKey,
    ),
  );
  return { global: row?.global_count ?? 0, visitor: row?.visitor_count ?? 0 };
}

/**
 * Claims one model call for an Attempt (R28.1-R28.4). On success the
 * Attempt's row holds `claim.marker` and both counters went up by one. On a
 * refusal nothing was written, and the reason says which rule refused.
 * Two queries for a claim (the batch and the write counter), one more to
 * name a refusal.
 */
export async function claimModelCall(db: Db, claim: ModelCallClaim): Promise<ClaimOutcome> {
  const [attemptRow, globalCounter, visitorCounter] = await db.write(...claimStatements(claim));
  const claimed = attemptRow?.meta.changes === 1;
  if (claimed) {
    // The batch is one transaction: the counters follow the Attempt row.
    if (globalCounter?.meta.changes !== 1 || visitorCounter?.meta.changes !== 1) {
      throw new Error("the quota claim wrote the Attempt row without both counters");
    }
    return { ok: true };
  }
  const row = await db.first<{ attempt_rows: number; global_count: number; visitor_count: number }>(
    sql(
      [
        "SELECT (SELECT count(*) FROM generation_text WHERE run_id = ?1 AND attempt = ?2) AS attempt_rows,",
        "coalesce((SELECT count FROM quota_day WHERE utc_day = ?3 AND scope = ?4), 0) AS global_count,",
        "coalesce((SELECT count FROM quota_day WHERE utc_day = ?3 AND scope = ?5), 0) AS visitor_count",
      ].join(" "),
      claim.runId,
      claim.attempt,
      utcDay(claim.now),
      GLOBAL_QUOTA_SCOPE,
      claim.visitorKey,
    ),
  );
  if (row !== null && row.attempt_rows > 0) return { ok: false, refusal: "attempt-already-made" };
  if (row !== null && row.global_count >= QUOTA_LIMITS.global) return { ok: false, refusal: "daily-limit" };
  if (row !== null && row.visitor_count >= QUOTA_LIMITS.visitor) return { ok: false, refusal: "visitor-limit" };
  // Counters only grow within a day and Attempt rows are never deleted, so a
  // refused claim always leaves one of the reasons above in place.
  throw new Error("the quota claim was refused with no recorded reason");
}

/** The 429 for a refused quota, with the reset time for the quota message (R28.4, R28.5, R28.8). */
export function quotaExceeded(reason: QuotaRefusalReason, now: number): ApiError {
  const resetAt = quotaResetAt(now);
  const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
  return new ApiError("quota-exceeded", { reason, resetsAt: new Date(resetAt).toISOString() }, { "Retry-After": String(retryAfterSeconds) });
}
