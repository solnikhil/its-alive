// A recording stand-in for the upstream internet, injected as the Fetcher's
// and Media_Proxy's fetch in tests (no test may reach a real upstream).
// Every call is recorded with its URL and request options, so tests and
// Property 11 can assert exactly which URLs the Server asked for. Answers
// come from a per-test function, built from the repository's real samples
// (the Fossils) and real image bytes.

import { trimSample, type CatalogEntry, type TrimmedSample } from "@its-alive/shared";
import { baselineSamples } from "@its-alive/shared/catalog-samples";
import type { FetchFn } from "../src/db.ts";

export interface RecordedCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
  readonly headers: Headers;
}

export type Answer = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

export class UpstreamSpy {
  readonly calls: RecordedCall[] = [];
  answer: Answer;

  constructor(answer: Answer = () => new Response("no answer configured", { status: 599 })) {
    this.answer = answer;
  }

  readonly fetch: FetchFn = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    this.calls.push({ url, init, headers: new Headers(init?.headers) });
    return this.answer(url, init);
  };

  get urls(): string[] {
    return this.calls.map((call) => call.url);
  }
}

/** `init` with a Content-Type header unless it already names one. */
function withContentType(init: ResponseInit, contentType: string): ResponseInit {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", contentType);
  return { status: 200, ...init, headers };
}

/** A JSON response, as an upstream API sends it. */
export function jsonUpstream(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), withContentType(init, "application/json"));
}

/** The entry's Fossil as an upstream response body: real data, of the shape the entry's fields describe. */
export function fossilBody(entry: CatalogEntry): TrimmedSample {
  const samples = baselineSamples(entry.id);
  if (samples === undefined) throw new Error(`${entry.id} has no Fossil`);
  return samples.fossil;
}

/** What the Fetcher keeps from `fossilBody(entry)`. */
export function trimmedFossilBody(entry: CatalogEntry): TrimmedSample {
  const trimmed = trimSample(entry, fossilBody(entry));
  if (!trimmed.ok) throw new Error(`${entry.id}: ${trimmed.error.message}`);
  return trimmed.sample;
}

/** Answers each Catalog fixed URL with that entry's Fossil as the body; anything else with 404. */
export function catalogAnswer(entries: readonly CatalogEntry[]): Answer {
  return (url) => {
    const entry = entries.find((candidate) => candidate.url === url && candidate.alive);
    return entry === undefined ? new Response("not found", { status: 404, statusText: "Not Found" }) : jsonUpstream(fossilBody(entry));
  };
}

/** A request that never answers until its signal aborts, then rejects with the abort reason, as the platform fetch does. */
export function hangUntilAborted(init: RequestInit | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (signal === undefined || signal === null) return;
    if (signal.aborted) reject(signal.reason as Error);
    signal.addEventListener("abort", () => {
      reject(signal.reason as Error);
    });
  });
}

/** A request that never answers at all, ignoring its signal. */
export function hangForever(): Promise<Response> {
  return new Promise(() => undefined);
}

function base64Bytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

/** A real 1x1 PNG. */
export const PNG_1X1 = base64Bytes("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=");
/** A real 1x1 GIF. */
export const GIF_1X1 = base64Bytes("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==");

/** An image response with the given bytes and Content-Type. */
export function imageUpstream(bytes: Uint8Array, contentType = "image/png", init: ResponseInit = {}): Response {
  return new Response(bytes, withContentType(init, contentType));
}

/** A body streamed in `chunkBytes` pieces, `totalBytes` long, starting with `prefix`, with no Content-Length. */
export function streamedBody(prefix: Uint8Array, totalBytes: number, chunkBytes = 64 * 1024): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - sent);
      const chunk = new Uint8Array(size);
      if (sent === 0) chunk.set(prefix.subarray(0, Math.min(prefix.length, size)));
      sent += size;
      controller.enqueue(chunk);
    },
  });
}

/** A clock tests move by hand; `sleep` advances it instead of waiting. */
export class TestClock {
  current: number;
  readonly sleeps: number[] = [];

  constructor(start = Date.parse("2026-12-01T12:00:00.000Z")) {
    this.current = start;
  }

  readonly now = (): number => this.current;

  readonly sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.current += ms;
    return Promise.resolve();
  };

  advance(ms: number): void {
    this.current += ms;
  }

  iso(offsetMs = 0): string {
    return new Date(this.current + offsetMs).toISOString();
  }
}
