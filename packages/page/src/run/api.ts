// The Page's client for the Server's Run endpoints (task 23.1; design.md
// "HTTP interface"). Each function makes one same-origin request with an
// injected fetch and turns every answer into data the run session reports
// to the Run_Controller as an event. Nothing here throws for a Server or
// network failure.
//
//   POST /api/run       { a, b }             -> RunResponse
//   POST /api/generate  GenerateRequestBody  -> the OpenRouter SSE stream
//   POST /api/publish   PublishRequest       -> PublishResponse
//
// How refusals map onto the fixed error types (STAGE_ERROR_TYPES):
//
// - /api/run: 503 `write-limit-reached` is `out-of-quota` (R27.5); any other
//   refusal is `fetch-failed` with the Server's code in the text (a 400
//   means the Page sent ids the Catalog does not have).
// - /api/generate before any stream: 429 `quota-exceeded` is `out-of-quota`,
//   or `provider-credit-limit` for OpenRouter's own credit cap (reason
//   `credit-limit`, R28.8); 502 `generation-failed` maps its reason, the
//   OpenRouter failure kind, with the shared `errorTypeForFailure`; every
//   other refusal (no model configured, the Run closed or unknown) is
//   `provider-error`, the lab's model call failing, with the code in the
//   text.
// - A request that gets no answer at all is `lost`: the session reports
//   `connectionLost` (R40.3).

import {
  OPENROUTER_FAILURE_KINDS,
  errorTypeForFailure,
  isApiErrorCode,
  type ApiErrorBody,
  type ErrorType,
  type GenerateRequestBody,
  type PublishRequest,
  type RunResponse,
} from "@its-alive/shared";

/** The Page's fetch. */
export type ServerFetch = (path: string, init: RequestInit) => Promise<Response>;

export const RUN_PATH = "/api/run";
export const GENERATE_PATH = "/api/generate";
export const PUBLISH_PATH = "/api/publish";

/** An error answer from the Server, read from its ApiErrorBody. */
export interface ServerRefusal {
  readonly status: number;
  /** The ApiErrorBody code, or null when the body was not one. */
  readonly code: string | null;
  readonly reason: string | null;
  readonly resetsAt: string | null;
  /** One sentence for the visitor's Tombstone and the panels. */
  readonly text: string;
}

export type RunAnswer =
  | { readonly kind: "created"; readonly run: RunResponse }
  | { readonly kind: "refused"; readonly errorType: "fetch-failed" | "out-of-quota"; readonly refusal: ServerRefusal }
  | { readonly kind: "lost"; readonly detail: string };

export type GenerateAnswer =
  | { readonly kind: "streaming"; readonly body: ReadableStream<Uint8Array> }
  | { readonly kind: "refused"; readonly errorType: ErrorType; readonly refusal: ServerRefusal }
  | { readonly kind: "lost"; readonly detail: string };

export type PublishAnswer =
  | { readonly kind: "published" }
  | { readonly kind: "refused"; readonly refusal: ServerRefusal }
  | { readonly kind: "failed"; readonly detail: string };

function post(body: unknown, signal: AbortSignal | undefined): RequestInit {
  return {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads an error answer. Never throws. */
export async function readRefusal(response: Response): Promise<ServerRefusal> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const error = typeof body === "object" && body !== null ? (body as Partial<ApiErrorBody>).error : undefined;
  const code = isApiErrorCode(error?.code) ? error.code : null;
  const reason = typeof error?.reason === "string" ? error.reason : null;
  const resetsAt = typeof error?.resetsAt === "string" ? error.resetsAt : null;
  const message = typeof error?.message === "string" ? error.message : `HTTP ${String(response.status)}`;
  const text = `The lab's Server answered ${String(response.status)}${code === null ? "" : ` ${code}`}${reason === null ? "" : ` (${reason})`}: ${message}`;
  return { status: response.status, code, reason, resetsAt, text };
}

/** POST /api/run with the two Catalog ids (R31.7). */
export async function createRun(fetch: ServerFetch, pair: { readonly a: string; readonly b: string }, signal?: AbortSignal): Promise<RunAnswer> {
  let response: Response;
  try {
    response = await fetch(RUN_PATH, post({ a: pair.a, b: pair.b }, signal));
  } catch (error: unknown) {
    return { kind: "lost", detail: describe(error) };
  }
  if (!response.ok) {
    const refusal = await readRefusal(response);
    return { kind: "refused", errorType: refusal.code === "write-limit-reached" ? "out-of-quota" : "fetch-failed", refusal };
  }
  try {
    return { kind: "created", run: (await response.json()) as RunResponse };
  } catch (error: unknown) {
    return { kind: "lost", detail: `the /api/run answer could not be read: ${describe(error)}` };
  }
}

/** POST /api/generate; on 200 the caller reads the SSE body. */
export async function startGeneration(fetch: ServerFetch, request: GenerateRequestBody, signal?: AbortSignal): Promise<GenerateAnswer> {
  let response: Response;
  try {
    response = await fetch(GENERATE_PATH, post(request, signal));
  } catch (error: unknown) {
    return { kind: "lost", detail: describe(error) };
  }
  if (response.ok && response.body !== null) return { kind: "streaming", body: response.body };
  const refusal = await readRefusal(response);
  return { kind: "refused", errorType: generateErrorType(refusal), refusal };
}

function generateErrorType(refusal: ServerRefusal): ErrorType {
  if (refusal.code === "quota-exceeded") return refusal.reason === "credit-limit" ? "provider-credit-limit" : "out-of-quota";
  if (refusal.code === "generation-failed") {
    const kind = OPENROUTER_FAILURE_KINDS.find((candidate) => candidate === refusal.reason);
    if (kind !== undefined) return errorTypeForFailure(kind);
  }
  return "provider-error";
}

/** POST /api/publish (R26.1, R26.2). */
export async function publishRun(fetch: ServerFetch, request: PublishRequest): Promise<PublishAnswer> {
  let response: Response;
  try {
    response = await fetch(PUBLISH_PATH, post(request, undefined));
  } catch (error: unknown) {
    return { kind: "failed", detail: describe(error) };
  }
  if (response.ok) return { kind: "published" };
  const refusal = await readRefusal(response);
  return response.status >= 500 ? { kind: "failed", detail: refusal.text } : { kind: "refused", refusal };
}
