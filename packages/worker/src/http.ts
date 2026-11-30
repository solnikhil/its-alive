// JSON responses and the typed API error (task 10.4; R25.1, R29.2, R40.1).
//
// Every `/api/*` error leaves the Worker through `errorResponse`, so its body
// is always `ApiErrorBody`: a code from the shared fixed list, that code's
// fixed message, and at most a field name or a validated Catalog id. No
// provider header, secret, stack trace or free browser text is ever copied
// into a response.

import { API_ERRORS, type ApiErrorBody, type ApiErrorCode } from "@its-alive/shared";

/** Extra, already-validated detail an error body may carry. */
export interface ApiErrorDetail {
  readonly field?: string;
  readonly reason?: string;
  readonly id?: string;
  /** ISO instant a refused quota opens again (`quota-exceeded`). */
  readonly resetsAt?: string;
}

/** Throw from a validator or handler to answer with an API error. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly code: ApiErrorCode;
  readonly detail: ApiErrorDetail;
  /** Extra response headers, e.g. `Allow` for 405. */
  readonly headers: Readonly<Record<string, string>>;
  constructor(code: ApiErrorCode, detail: ApiErrorDetail = {}, headers: Readonly<Record<string, string>> = {}) {
    super(API_ERRORS[code].message);
    this.code = code;
    this.detail = detail;
    this.headers = headers;
  }
}

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

/** A JSON response with the API's standard headers. */
export function jsonResponse(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

/** The response for an API error code. */
export function errorResponse(code: ApiErrorCode, detail: ApiErrorDetail = {}, headers: Readonly<Record<string, string>> = {}): Response {
  const { status, message } = API_ERRORS[code];
  const body: ApiErrorBody = {
    error: {
      code,
      message,
      ...(detail.field === undefined ? {} : { field: detail.field }),
      ...(detail.reason === undefined ? {} : { reason: detail.reason }),
      ...(detail.id === undefined ? {} : { id: detail.id }),
      ...(detail.resetsAt === undefined ? {} : { resetsAt: detail.resetsAt }),
    },
  };
  return jsonResponse(body, status, headers);
}

/** The response for a thrown `ApiError`. */
export function apiErrorResponse(error: ApiError): Response {
  return errorResponse(error.code, error.detail, error.headers);
}
