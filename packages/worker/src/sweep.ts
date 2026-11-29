// The abandoned-run sweep (R23.5, OD-4), run by the cron trigger in
// wrangler.toml. A Run with no published final state 300 s after creation
// is marked abandoned and hidden.
//
// Task 10.4 wires the scheduled handler, its Budget and Db; task 22.3 writes
// the sweep's query and its tests. Until then the sweep marks nothing.

import type { Db } from "./db.ts";

/** A Run older than this with no published final state is abandoned (R23.5). */
export const ABANDON_AFTER_MS = 300_000;

/** Marks abandoned Runs as of `now` and returns how many were marked. */
export type Sweep = (db: Db, now: number) => Promise<number>;

/** Not built yet (task 22.3): marks nothing. */
export const sweepAbandonedRuns: Sweep = () => Promise.resolve(0);
