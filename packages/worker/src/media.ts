// GET /api/media?runId=&url= (task 12.1; R11.4, R11.5, R12.1-R12.4, R25.2).
//
// The Media_Proxy serves an image only when `assertMediaUrl` allows it for
// the Run: its exact URL appears in a Trimmed_Sample the Server stored for
// the Run, and its host is in the Allowed_Image_Hosts of one of the Run's
// Catalog_Entries. Anything else, including an unknown or abandoned Run, is
// 403 `media-forbidden` with no upstream request (R12.3).
//
// An allowed image is served from the Server's own copy when one exists
// (images, keyed by Run_Id and URL, R12.4). Otherwise it is fetched with
// the polite User-Agent, no redirects and a 4 s deadline over the whole
// body (R12.1). It is refused, and nothing is stored, when the upstream
// status is not 2xx, the Content-Type is not `image/*`, the body is over
// 1.5 MB (counted while streaming), or the bytes are not a JPEG, PNG, GIF,
// WebP or AVIF image (R12.2). SVG is never served: it can carry script.
// An accepted image is stored, then returned with the type its bytes show.
//
// D1 cost: one read of the Run with its samples, one read of the stored
// image, and on a first fetch one write (2 queries).

import { getCatalogEntry, type CatalogEntry, type TrimmedSample } from "@its-alive/shared";
import { budgetedFetch, sql, type Db, type FetchFn, type RunState } from "./db.ts";
import { ApiError } from "./http.ts";
import { assertMediaUrl, mediaUrlAllowed, type MediaRun } from "./outbound.ts";
import type { MediaRequest } from "./requests.ts";
import type { Handler } from "./router.ts";
import { Deadline, describeFetchError, discardBody, readCappedBody, upstreamInit } from "./upstream-http.ts";

/** The largest image the Media_Proxy accepts: 1.5 MB (R12.2, OD-5). */
export const MAX_IMAGE_BYTES = 1_500_000;

/** The image formats the Media_Proxy serves, as their bytes identify them. */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

const ACCEPT = "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9";

/** Why an allowed image could not be served. Fixed words, never upstream text. */
export type MediaRefusal = "upstream-status" | "not-an-image" | "too-large" | "timeout" | "network";

/** Reaches the platform's global fetch. Only this module and fetcher.ts may (scripts/worker-global-fetch.test.ts). */
export const platformImageFetch: FetchFn = (input, init) => fetch(input, init);

function startsWith(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));

/** The image format the bytes' signature shows, or undefined (SVG and every non-image included). */
export function sniffImageType(bytes: Uint8Array): ImageType | undefined {
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, 0, ascii("GIF87a")) || startsWith(bytes, 0, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, 0, ascii("RIFF")) && startsWith(bytes, 8, ascii("WEBP"))) return "image/webp";
  if (startsWith(bytes, 4, ascii("ftyp")) && (startsWith(bytes, 8, ascii("avif")) || startsWith(bytes, 8, ascii("avis")))) return "image/avif";
  return undefined;
}

/** Whether a Content-Type header names an image media type (parameters ignored). */
export function isImageContentType(header: string | null): boolean {
  if (header === null) return false;
  const type = header.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return /^image\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type);
}

/** A stored BLOB as bytes. D1 returns BLOBs as arrays of byte numbers; ArrayBuffers and views are accepted too. */
export function blobBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value) && value.every((byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte < 256)) {
    return Uint8Array.from(value as number[]);
  }
  return undefined;
}

/** The image response: bytes with their sniffed type, never re-interpreted by the browser. */
export function imageResponse(bytes: Uint8Array, type: ImageType): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

interface RunMediaRow {
  readonly a_id: string;
  readonly b_id: string;
  readonly state: RunState;
  readonly sample_json: string | null;
}

/** The Run's entries and stored Trimmed_Samples, or undefined for an unknown or abandoned Run. One query. */
export async function loadMediaRun(runId: string, db: Db): Promise<MediaRun | undefined> {
  const rows = await db.all<RunMediaRow>(
    sql("SELECT r.a_id, r.b_id, r.state, i.sample_json FROM runs r LEFT JOIN input_records i ON i.run_id = r.run_id WHERE r.run_id = ?1 ORDER BY i.slot", runId),
  );
  const [first] = rows;
  if (first === undefined || first.state === "abandoned") return undefined;
  const entries = [first.a_id, first.b_id].map((id) => getCatalogEntry(id)).filter((entry): entry is CatalogEntry => entry !== undefined);
  const samples: TrimmedSample[] = [];
  for (const row of rows) {
    if (row.sample_json === null) continue;
    try {
      samples.push(JSON.parse(row.sample_json) as TrimmedSample);
    } catch {
      // An unreadable stored sample holds no URL.
    }
  }
  return { entries, samples };
}

type Fetched = { readonly ok: true; readonly bytes: Uint8Array; readonly type: ImageType } | { readonly ok: false; readonly reason: MediaRefusal };

/** Fetches one allowed image. The only path to an image request. Never throws except `OutboundRefused`. */
export async function requestImage(url: string, run: MediaRun, fetchFn: FetchFn, timeoutMs: number): Promise<Fetched> {
  assertMediaUrl(url, run);
  const deadline = new Deadline(timeoutMs);
  try {
    const response = await deadline.race(fetchFn(url, upstreamInit(ACCEPT, deadline)));
    if (response.status < 200 || response.status > 299) {
      discardBody(response);
      return { ok: false, reason: "upstream-status" };
    }
    if (!isImageContentType(response.headers.get("Content-Type"))) {
      discardBody(response);
      return { ok: false, reason: "not-an-image" };
    }
    const body = await readCappedBody(response, MAX_IMAGE_BYTES, deadline);
    if (!body.ok) return { ok: false, reason: "too-large" };
    const type = sniffImageType(body.bytes);
    if (type === undefined) return { ok: false, reason: "not-an-image" };
    return { ok: true, bytes: body.bytes, type };
  } catch (error) {
    return { ok: false, reason: describeFetchError(error, timeoutMs).startsWith("timed out") ? "timeout" : "network" };
  }
}

export interface MediaHandlerDeps {
  /** The unbudgeted image fetch; the handler charges each call to the request's Budget. */
  readonly fetch: FetchFn;
  readonly timeoutMs: number;
}

export function createMediaHandler(deps: MediaHandlerDeps): Handler<MediaRequest> {
  return async (input, context) => {
    const run = await loadMediaRun(input.runId, context.db);
    if (run === undefined || !mediaUrlAllowed(input.url, run)) throw new ApiError("media-forbidden");

    const stored = await context.db.first<{ bytes: unknown }>(sql("SELECT bytes FROM images WHERE run_id = ?1 AND url = ?2", input.runId, input.url));
    if (stored !== null) {
      const bytes = blobBytes(stored.bytes);
      const type = bytes === undefined ? undefined : sniffImageType(bytes);
      if (bytes !== undefined && type !== undefined) return imageResponse(bytes, type);
    }

    const fetched = await requestImage(input.url, run, budgetedFetch(context.budget, deps.fetch), deps.timeoutMs);
    if (!fetched.ok) throw new ApiError("media-unavailable", { reason: fetched.reason });
    await context.db.write(
      sql("INSERT INTO images (run_id, url, bytes) VALUES (?1, ?2, ?3) ON CONFLICT (run_id, url) DO NOTHING", input.runId, input.url, fetched.bytes),
    );
    return imageResponse(fetched.bytes, fetched.type);
  };
}
