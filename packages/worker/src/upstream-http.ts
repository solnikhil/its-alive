// Request plumbing shared by the Fetcher and the Media_Proxy (R4.1, R10.2,
// R12.1, R12.2): the polite request options, a 4 s deadline that covers the
// response body as well as the headers, a size-capped body reader and the
// real error text for a failed request. Nothing here calls `fetch`; the two
// callers do, each behind its outbound guard (outbound.ts).

import { UPSTREAM_USER_AGENT } from "@its-alive/shared";

/** The longest error text kept from an upstream failure, in UTF-16 code units. */
export const ERROR_TEXT_MAX_CHARS = 500;

/** Raised when the deadline passes; `describeFetchError` reports it as "timed out after N s". */
export class UpstreamTimeout extends Error {
  override readonly name = "TimeoutError";
}

/**
 * One request's deadline. `signal` goes to `fetch` so the platform abandons
 * the request; `race` also bounds any step (headers, each body read) for a
 * fetch implementation that ignores the signal, so no request outlives it.
 */
export class Deadline {
  readonly ms: number;
  readonly signal: AbortSignal;
  readonly #expired: Promise<never>;

  constructor(ms: number) {
    this.ms = ms;
    this.signal = AbortSignal.timeout(ms);
    const signal = this.signal;
    this.#expired = new Promise<never>((_resolve, reject) => {
      const fire = (): void => {
        reject(new UpstreamTimeout(`deadline of ${ms} ms passed`));
      };
      if (signal.aborted) fire();
      else signal.addEventListener("abort", fire, { once: true });
    });
    // Nobody may be racing when it fires; that is not an unhandled rejection.
    this.#expired.catch(() => undefined);
  }

  race<T>(step: Promise<T>): Promise<T> {
    return Promise.race([step, this.#expired]);
  }
}

/** The request options every upstream request carries (R4.1): the polite User-Agent, no redirects, the deadline. */
export function upstreamInit(accept: string, deadline: Deadline): RequestInit {
  return {
    method: "GET",
    headers: { "User-Agent": UPSTREAM_USER_AGENT, Accept: accept },
    // A redirect would be a request to a URL no guard has checked (R11).
    redirect: "manual",
    signal: deadline.signal,
  };
}

export function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

/** `HTTP 404 Not Found`, or `HTTP 404` when the status text is empty. */
export function httpStatusText(response: Response): string {
  return `HTTP ${`${response.status} ${response.statusText}`.trim()}`;
}

/** Releases a response body the caller will not read. */
export function discardBody(response: Response): void {
  response.body?.cancel().catch(() => undefined);
}

export type CappedBody = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly declaredBytes?: number };

/**
 * Reads the body, refusing it as soon as it is known to exceed `maxBytes`
 * (a larger Content-Length, or the running count of streamed bytes). Each
 * read is bounded by `deadline`; on refusal or timeout the stream is
 * cancelled, so nothing past the cap is held.
 */
export async function readCappedBody(response: Response, maxBytes: number, deadline: Deadline): Promise<CappedBody> {
  const declared = Number(response.headers.get("Content-Length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    discardBody(response);
    return { ok: false, declaredBytes: declared };
  }
  if (response.body === null) return { ok: true, bytes: new Uint8Array(0) };
  // Workers types declare a response body as ReadableStream<any>; its chunks are bytes.
  const stream = response.body as ReadableStream<Uint8Array>;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await deadline.race(reader.read());
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => undefined);
        return { ok: false };
      }
      chunks.push(value);
    }
  } catch (error) {
    reader.cancel().catch(() => undefined);
    throw error;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

/** `4 s`, `0.25 s`. */
export function formatSeconds(ms: number): string {
  return `${String(Number((ms / 1000).toFixed(3)))} s`;
}

/** Cuts error text to `ERROR_TEXT_MAX_CHARS`, marking the cut. */
export function capErrorText(text: string): string {
  return text.length <= ERROR_TEXT_MAX_CHARS ? text : `${text.slice(0, ERROR_TEXT_MAX_CHARS - 1)}…`;
}

/**
 * The real error text for a request that produced no response: "timed out
 * after 4 s" for the deadline, otherwise every message in the `cause` chain
 * with system error codes, e.g. `fetch failed: certificate has expired
 * (CERT_HAS_EXPIRED)` (R10.5, R10.7).
 */
export function describeFetchError(error: unknown, timeoutMs: number): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  for (let current: unknown = error; current !== undefined && current !== null && !seen.has(current); ) {
    seen.add(current);
    if (current instanceof Error || (typeof current === "object" && "name" in current && "message" in current)) {
      const { name, message } = current as { readonly name: unknown; readonly message: unknown };
      if (name === "TimeoutError") return `timed out after ${formatSeconds(timeoutMs)}`;
      const code = (current as { readonly code?: unknown }).code;
      const text = typeof message === "string" && message !== "" ? message : typeof name === "string" ? name : "Error";
      parts.push(typeof code === "string" && !text.includes(code) ? `${text} (${code})` : text);
      current = (current as { readonly cause?: unknown }).cause;
    } else {
      parts.push(typeof current === "string" ? current : "unknown error");
      break;
    }
  }
  return capErrorText(parts.length === 0 ? "unknown fetch error" : parts.join(": "));
}
