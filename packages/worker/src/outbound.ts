// The outbound URL restriction (R11; design "Outbound restriction";
// sandbox-rules.md "Server outbound requests").
//
// The Server sends upstream requests for two reasons only, and each has one
// guard that every request passes through immediately before `fetch`:
//
// - `assertCatalogUrl(url, run)` (Fetcher, R11.1-R11.3): the URL is the fixed
//   URL or the second URL of a Catalog_Entry in the Run.
// - `assertMediaUrl(url, run)` (Media_Proxy, R11.4-R11.5): the URL appears
//   exactly in a Trimmed_Sample the Server stored for the Run, and its host is
//   in the Allowed_Image_Hosts of a Catalog_Entry in the Run.
//
// Both are pure functions of their arguments with a boolean twin
// (`catalogUrlAllowed`, `mediaUrlAllowed`) that Property 11 also uses.
// An entry counts only when it is the Catalog's own frozen object for its
// id, so a caller cannot widen the allow-list with a look-alike record.

import { getCatalogEntry, type CatalogEntry, type TrimmedSample } from "@its-alive/shared";

/** Thrown when a URL fails its guard. A bug if it ever fires: handlers check before they reach the fetch path. */
export class OutboundRefused extends Error {
  override readonly name = "OutboundRefused";
  readonly kind: "catalog" | "media";
  constructor(kind: "catalog" | "media") {
    super(kind === "catalog" ? "an upstream request outside the Run's Catalog URLs was refused" : "an image request outside the Run's samples and hosts was refused");
    this.kind = kind;
  }
}

/** The Catalog_Entries of one Run (the Pair). */
export interface CatalogRun {
  readonly entries: readonly CatalogEntry[];
}

/** A Run as the Media_Proxy sees it: its entries and the Trimmed_Samples the Server stored for it. */
export interface MediaRun extends CatalogRun {
  readonly samples: readonly TrimmedSample[];
}

function isCatalogEntry(entry: CatalogEntry): boolean {
  return getCatalogEntry(entry.id) === entry;
}

/** Whether `url` is exactly the fixed or second URL of a Catalog_Entry in the Run (R11.1). */
export function catalogUrlAllowed(url: string, run: CatalogRun): boolean {
  return run.entries.some((entry) => isCatalogEntry(entry) && (entry.url === url || entry.secondUrl === url));
}

/** The only gate to an upstream data request (R11.1-R11.3). Throws `OutboundRefused`. */
export function assertCatalogUrl(url: string, run: CatalogRun): void {
  if (!catalogUrlAllowed(url, run)) throw new OutboundRefused("catalog");
}

/** Samples are at most 1,536 bytes; this bounds the walk for any value. */
const MAX_SAMPLE_DEPTH = 64;

/** Every string value anywhere in the samples (object keys excluded). */
export function sampleStrings(samples: readonly TrimmedSample[]): Set<string> {
  const found = new Set<string>();
  const pending: { readonly value: unknown; readonly depth: number }[] = samples.map((value) => ({ value, depth: 0 }));
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { value, depth } = item;
    if (typeof value === "string") found.add(value);
    else if (depth < MAX_SAMPLE_DEPTH && typeof value === "object" && value !== null) {
      const children: readonly unknown[] = Array.isArray(value) ? value : Object.values(value);
      for (const child of children) pending.push({ value: child, depth: depth + 1 });
    }
  }
  return found;
}

/**
 * The host of an image URL the Media_Proxy may fetch, or undefined: http or
 * https, no user name or password, no explicit port. The host is compared
 * as WHATWG URL parsing normalises it (lowercase, IDNA).
 */
export function imageUrlHost(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return undefined;
  return parsed.hostname;
}

/**
 * Whether `url` appears exactly in one of the Run's stored Trimmed_Samples
 * and its host is in the Allowed_Image_Hosts of a Catalog_Entry in the Run
 * (R11.4, OD-5).
 */
export function mediaUrlAllowed(url: string, run: MediaRun): boolean {
  if (!sampleStrings(run.samples).has(url)) return false;
  const host = imageUrlHost(url);
  if (host === undefined) return false;
  return run.entries.some((entry) => isCatalogEntry(entry) && entry.allowedImageHosts.includes(host));
}

/** The only gate to an image request (R11.4, R11.5). Throws `OutboundRefused`. */
export function assertMediaUrl(url: string, run: MediaRun): void {
  if (!mediaUrlAllowed(url, run)) throw new OutboundRefused("media");
}
