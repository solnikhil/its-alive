// The abandoned-run sweep (task 22.3; R23.5, OD-4), run by the cron trigger
// in wrangler.toml (every 5 minutes). A Run with no published final state
// 300 s after it was created is marked abandoned: it can no longer be
// published, generated for or proxied (each handler treats an abandoned Run
// as unknown), so it never reaches the Gallery or the Graveyard.
//
// The publish handler applies the same 300 s rule itself (`isExpired`), so
// a Run past its limit is refused at once and never waits for the next
// sweep to be excluded.

import { sql, type Db } from "./db.ts";

/** A Run older than this with no published final state is abandoned (R23.5). */
export const ABANDON_AFTER_MS = 300_000;

/** Marks abandoned Runs as of `now` and returns how many were marked. */
export type Sweep = (db: Db, now: number) => Promise<number>;

/** True when a Run created at `createdAt` is past its limit at `now` (R23.5). */
export function isExpired(createdAt: number, now: number): boolean {
  return now - createdAt >= ABANDON_AFTER_MS;
}

/**
 * Marks every open, unpublished Run created at least 300 s before `now` as
 * abandoned, in one UPDATE (two queries with the write counter; it uses the
 * runs.created_at index). Published Runs and Runs already ALIVE or Buried
 * are never touched.
 */
export const sweepAbandonedRuns: Sweep = async (db, now) => {
  const [result] = await db.write(
    sql("UPDATE runs SET state = 'abandoned' WHERE created_at <= ?1 AND state = 'open' AND published = 0", now - ABANDON_AFTER_MS),
  );
  return result?.meta.changes ?? 0;
};
