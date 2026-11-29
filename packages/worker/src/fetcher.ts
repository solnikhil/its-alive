// The Fetcher (task 11.1; R4, R10.1-R10.7, R11.1-R11.3): the two Input_Records
// of a new Run.
//
// For each Catalog_Entry of the Pair, in parallel (R10.1):
//
// 1. A Live_Card whose latest live Trimmed_Sample in D1 (`fossils`) is
//    younger than the 10-minute cache lifetime gets that sample, with its
//    original fetch time, and no upstream request (R4.3, OD-10).
// 2. Otherwise the entry's host must be free: at least 1 s since the last
//    request to it from any isolate (R4.2), and for JokeAPI fewer than 120
//    requests in the current minute (R4.5). `host_last_request` holds that
//    state, and a request is sent only after an atomic claim on the host's
//    row succeeds, so two isolates cannot both pass the check.
// 3. A Live_Card whose host is not free gets its Fossil, labelled "fossil",
//    without an error (R4.4). A Dead_Card has no Fossil and must make a real
//    request (R3.2), so it waits out the spacing and claims again, and only
//    reports the spacing as its error when the host stays busy.
// 4. The request goes to the entry's fixed URL only, through
//    `assertCatalogUrl` (R11.1-R11.3), with the polite User-Agent (R4.1),
//    no redirects, and a 4 s deadline over headers and body (R10.2).
// 5. A response with every field to keep becomes the Trimmed_Sample (the
//    shared builder trims trailing array items to 1,536 bytes, R10.3-R10.4),
//    labelled "live" with the fetch time. A Live_Card's new sample is also
//    returned as `freshFossil` for the caller to store (R10.6).
// 6. Any failure (timeout, error status, redirect, invalid JSON, a missing
//    field, an oversized body) gives a Live_Card its Fossil with the Fossil's
//    original fetch time and the real error text (R10.5), and a Dead_Card a
//    failure carrying the real error text (R10.7).
//
// The Fossil is the newer of the D1 row and the repository baseline
// (`@its-alive/shared/catalog-samples`), so a Live_Card always has one.
//
// D1 cost for a Pair: one read of both fossil rows and one batched claim of
// the hosts that need a request (2 queries); a Dead_Card that waits adds 2
// queries per retry.

import { getCatalogEntry, trimSample, UPSTREAM_HOST_SPACING_MS, type CatalogEntry, type InputOutcome, type TrimmedSample } from "@its-alive/shared";
import { baselineSamples } from "@its-alive/shared/catalog-samples";
import { sql, type Db, type FetchFn, type FossilRow, type Statement } from "./db.ts";
import { assertCatalogUrl, type CatalogRun } from "./outbound.ts";
import { capErrorText, Deadline, describeFetchError, discardBody, httpStatusText, isRedirect, readCappedBody, upstreamInit } from "./upstream-http.ts";

/** A live Trimmed_Sample is served from D1 for this long before the host is asked again (R4.3, OD-10). */
export const SAMPLE_CACHE_LIFETIME_MS = 10 * 60 * 1000;
/** The window of a host's per-minute request cap (R4.5). */
export const HOST_WINDOW_MS = 60 * 1000;
/** JokeAPI's documented limit, which the Fetcher keeps to (R4.5). */
export const JOKEAPI_REQUESTS_PER_MINUTE = 120;
/** Upstream data responses larger than this are refused unread (the largest, USGS all_day, is far smaller). */
export const MAX_UPSTREAM_RESPONSE_BYTES = 4 * 1024 * 1024;
/** How many times a Dead_Card waits out the host spacing before giving up. */
export const DEAD_CARD_SPACING_RETRIES = 2;

/** The host part of a Catalog URL, as `host_last_request` keys it. */
export function upstreamHost(url: string): string {
  return new URL(url).host;
}

function catalogHost(id: string): string {
  const entry = getCatalogEntry(id);
  if (entry === undefined) throw new Error(`the Catalog has no ${id} entry`);
  return upstreamHost(entry.url);
}

/** Per-minute request caps by host (R4.5). Every other host has only the 1 s spacing. */
export const HOST_MINUTE_CAPS: ReadonlyMap<string, number> = new Map([[catalogHost("jokeapi"), JOKEAPI_REQUESTS_PER_MINUTE]]);

/** Reaches the platform's global fetch. Only this module and media.ts may (scripts/worker-global-fetch.test.ts). */
export const platformFetch: FetchFn = (input, init) => fetch(input, init);

export interface FetcherDeps {
  /** The upstream fetch, already charged to the request's Budget (`budgetedFetch`). */
  readonly fetch: FetchFn;
  readonly db: Db;
  /** Epoch ms. */
  readonly clock: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** The per-request deadline (R10.2); `UPSTREAM_TIMEOUT_MS` in production. */
  readonly timeoutMs: number;
}

/** One side of the Pair. */
export interface FetchedInput {
  readonly entry: CatalogEntry;
  readonly outcome: InputOutcome;
  /** A Live_Card's Trimmed_Sample fetched live by this request, to store as its Fossil (R10.6). */
  readonly freshFossil?: { readonly sample: TrimmedSample; readonly fetchedAt: number };
}

interface StoredSample {
  readonly sample: TrimmedSample;
  readonly fetchedAt: number;
}

const iso = (epochMs: number): string => new Date(epochMs).toISOString();

// ---------------------------------------------------------------------------
// D1 statements

/**
 * Claims `host` for a request at `now`: inserts or updates its row only if
 * the last request was at least the spacing ago and, for a capped host, the
 * current one-minute window has room. `meta.changes` is 1 when the claim
 * succeeded and 0 when the host is busy (R4.2, R4.5).
 */
export function claimHostStatement(host: string, now: number): Statement {
  return sql(
    "INSERT INTO host_last_request (host, last_request_at, minute_window_start, minute_count) VALUES (?1, ?2, ?2, 1) " +
      "ON CONFLICT (host) DO UPDATE SET " +
      "last_request_at = excluded.last_request_at, " +
      "minute_window_start = CASE WHEN excluded.last_request_at - host_last_request.minute_window_start >= ?4 THEN excluded.last_request_at ELSE host_last_request.minute_window_start END, " +
      "minute_count = CASE WHEN excluded.last_request_at - host_last_request.minute_window_start >= ?4 THEN 1 ELSE host_last_request.minute_count + 1 END " +
      "WHERE excluded.last_request_at - host_last_request.last_request_at >= ?3 " +
      "AND (?5 IS NULL OR excluded.last_request_at - host_last_request.minute_window_start >= ?4 OR host_last_request.minute_count < ?5)",
    host,
    now,
    UPSTREAM_HOST_SPACING_MS,
    HOST_WINDOW_MS,
    HOST_MINUTE_CAPS.get(host) ?? null,
  );
}

/**
 * Stores a live Trimmed_Sample as the entry's Fossil, replacing the stored
 * one only when it is at least a cache lifetime older, so an entry's Fossil
 * is written at most once per cache lifetime even when Runs race (R10.6).
 */
export function fossilWriteStatement(entryId: string, sample: TrimmedSample, fetchedAt: number): Statement {
  return sql(
    "INSERT INTO fossils (entry_id, sample_json, fetched_at) VALUES (?1, ?2, ?3) " +
      "ON CONFLICT (entry_id) DO UPDATE SET sample_json = excluded.sample_json, fetched_at = excluded.fetched_at " +
      "WHERE excluded.fetched_at - fossils.fetched_at >= ?4",
    entryId,
    JSON.stringify(sample),
    fetchedAt,
    SAMPLE_CACHE_LIFETIME_MS,
  );
}

async function readStoredSamples(entries: readonly CatalogEntry[], db: Db): Promise<Map<string, StoredSample>> {
  const stored = new Map<string, StoredSample>();
  const ids = [...new Set(entries.filter((entry) => entry.alive).map((entry) => entry.id))];
  if (ids.length === 0) return stored;
  const placeholders = ids.map((_, i) => `?${i + 1}`).join(", ");
  const rows = await db.all<FossilRow>(sql(`SELECT entry_id, sample_json, fetched_at FROM fossils WHERE entry_id IN (${placeholders})`, ...ids));
  for (const row of rows) {
    try {
      stored.set(row.entry_id, { sample: JSON.parse(row.sample_json) as TrimmedSample, fetchedAt: row.fetched_at });
    } catch {
      // An unreadable row is no Fossil; the repository baseline stands in.
    }
  }
  return stored;
}

/** Claims each host in one batch; true where the claim succeeded. Same-host claims later in the list see the earlier ones. */
async function claimHosts(hosts: readonly string[], now: number, db: Db): Promise<boolean[]> {
  if (hosts.length === 0) return [];
  const results = await db.write(...hosts.map((host) => claimHostStatement(host, now)));
  return results.map((result) => result.meta.changes > 0);
}

// ---------------------------------------------------------------------------
// One request

type Requested = { readonly ok: true; readonly sample: TrimmedSample; readonly fetchedAt: number } | { readonly ok: false; readonly attemptedAt: number; readonly errorText: string };

/** Requests the entry's fixed URL and trims the response. Never throws except `OutboundRefused`. */
async function requestSample(entry: CatalogEntry, run: CatalogRun, deps: FetcherDeps): Promise<Requested> {
  const url = entry.url;
  assertCatalogUrl(url, run);
  const attemptedAt = deps.clock();
  const failed = (text: string): Requested => ({ ok: false, attemptedAt, errorText: capErrorText(text) });
  const deadline = new Deadline(deps.timeoutMs);
  try {
    const response = await deadline.race(deps.fetch(url, upstreamInit("application/json", deadline)));
    if (isRedirect(response.status)) {
      discardBody(response);
      return failed(`${httpStatusText(response)}: redirect not followed (only Catalog URLs are requested)`);
    }
    if (!response.ok) {
      discardBody(response);
      return failed(httpStatusText(response));
    }
    const body = await readCappedBody(response, MAX_UPSTREAM_RESPONSE_BYTES, deadline);
    if (!body.ok) return failed(`response is over the ${MAX_UPSTREAM_RESPONSE_BYTES}-byte limit`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(body.bytes));
    } catch (error) {
      return failed(`invalid JSON: ${error instanceof Error ? error.message : "unreadable body"}`);
    }
    const trimmed = trimSample(entry, parsed);
    if (!trimmed.ok) return failed(trimmed.error.message);
    return { ok: true, sample: trimmed.sample, fetchedAt: attemptedAt };
  } catch (error) {
    return failed(describeFetchError(error, deps.timeoutMs));
  }
}

// ---------------------------------------------------------------------------
// Outcomes

/** The entry's Fossil: the newer of its D1 row and the repository baseline. */
function fossilOf(entry: CatalogEntry, stored: StoredSample | undefined): StoredSample | undefined {
  const baseline = baselineSamples(entry.id);
  const fromRepo = baseline === undefined ? undefined : { sample: baseline.fossil, fetchedAt: Date.parse(baseline.fossilFetchedAt) };
  if (stored === undefined) return fromRepo;
  if (fromRepo === undefined) return stored;
  return fromRepo.fetchedAt > stored.fetchedAt ? fromRepo : stored;
}

function fossilOutcome(entry: CatalogEntry, stored: StoredSample | undefined, attemptedAt: number, errorText?: string): InputOutcome {
  const fossil = fossilOf(entry, stored);
  if (fossil === undefined) {
    // Unreachable for a valid Catalog (every Live_Card has a baseline Fossil, R1.3).
    return { entryId: entry.id, source: "failed", attemptedAt: iso(attemptedAt), errorText: errorText ?? "no Fossil is stored for this entry" };
  }
  return {
    entryId: entry.id,
    source: "fossil",
    sample: fossil.sample,
    fetchedAt: iso(fossil.fetchedAt),
    ...(errorText === undefined ? {} : { errorText }),
  };
}

function requestedOutcome(entry: CatalogEntry, stored: StoredSample | undefined, requested: Requested): FetchedInput {
  if (requested.ok) {
    const outcome: InputOutcome = { entryId: entry.id, source: "live", sample: requested.sample, fetchedAt: iso(requested.fetchedAt) };
    return entry.alive ? { entry, outcome, freshFossil: { sample: requested.sample, fetchedAt: requested.fetchedAt } } : { entry, outcome };
  }
  if (entry.alive) return { entry, outcome: fossilOutcome(entry, stored, requested.attemptedAt, requested.errorText) };
  return { entry, outcome: { entryId: entry.id, source: "failed", attemptedAt: iso(requested.attemptedAt), errorText: requested.errorText } };
}

/** A Dead_Card whose host was busy: wait out the spacing and claim again, then request or report the spacing. */
async function retryDeadCard(entry: CatalogEntry, run: CatalogRun, deps: FetcherDeps): Promise<FetchedInput> {
  const host = upstreamHost(entry.url);
  for (let attempt = 0; attempt < DEAD_CARD_SPACING_RETRIES; attempt += 1) {
    await deps.sleep(UPSTREAM_HOST_SPACING_MS);
    const [claimed] = await claimHosts([host], deps.clock(), deps.db);
    if (claimed === true) return requestedOutcome(entry, undefined, await requestSample(entry, run, deps));
  }
  return {
    entry,
    outcome: {
      entryId: entry.id,
      source: "failed",
      attemptedAt: iso(deps.clock()),
      errorText: `not requested: ${host} stayed busy (requests to one host are kept at least ${UPSTREAM_HOST_SPACING_MS / 1000} s apart); try again`,
    },
  };
}

/** The Input_Records of the Pair, A then B. See the module comment for the rules. */
export async function fetchPairInputs(pair: readonly [CatalogEntry, CatalogEntry], deps: FetcherDeps): Promise<readonly [FetchedInput, FetchedInput]> {
  const run: CatalogRun = { entries: pair };
  const now = deps.clock();
  const stored = await readStoredSamples(pair, deps.db);

  const cached = pair.map((entry): StoredSample | undefined => {
    const row = stored.get(entry.id);
    return entry.alive && row !== undefined && now - row.fetchedAt < SAMPLE_CACHE_LIFETIME_MS ? row : undefined;
  });
  const needRequest = pair.map((_, i) => cached[i] === undefined);
  const claimed = await claimHosts(
    pair.filter((_, i) => needRequest[i]).map((entry) => upstreamHost(entry.url)),
    now,
    deps.db,
  );

  let claimIndex = 0;
  const sides = pair.map((entry, i): Promise<FetchedInput> => {
    const hit = cached[i];
    if (hit !== undefined) {
      return Promise.resolve({ entry, outcome: { entryId: entry.id, source: "live", sample: hit.sample, fetchedAt: iso(hit.fetchedAt) } });
    }
    const granted = claimed[claimIndex] === true;
    claimIndex += 1;
    if (granted) return requestSample(entry, run, deps).then((requested) => requestedOutcome(entry, stored.get(entry.id), requested));
    if (entry.alive) return Promise.resolve({ entry, outcome: fossilOutcome(entry, stored.get(entry.id), now) });
    return retryDeadCard(entry, run, deps);
  });
  const [a, b] = await Promise.all(sides);
  if (a === undefined || b === undefined) throw new Error("a Pair has two sides");
  return [a, b];
}
