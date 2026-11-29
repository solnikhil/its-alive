// Stable error codes of the Server's HTTP API (task 10.4; R25.1, R29.2,
// R40.1). Every error the Server returns is a JSON body of the shape
// `ApiErrorBody` carrying one of these codes. The Page maps the code (never
// the message) to a message in the lab's voice that states what failed and
// what the visitor can do next (R40.1).
//
// The list is append-only: a code, once shipped, keeps its meaning and its
// HTTP status, because published Pages and tests map them. Messages are short
// fixed English text for developers; they never carry a secret, a provider
// header or any browser value. The only browser values an error body may echo
// are the `field` name the Server itself chose (with a `reason` in the
// Server's own words) and, for `unknown-id`, the Catalog id the request named
// after it passed the id shape check (R9.2).

export const API_ERRORS = {
  // Routing and request shape (R25.1)
  "not-found": { status: 404, message: "No such API endpoint." },
  "method-not-allowed": { status: 405, message: "This endpoint does not accept that method." },
  "unsupported-media-type": { status: 415, message: "The request body must be JSON (Content-Type: application/json)." },
  "payload-too-large": { status: 413, message: "The request body is too large." },
  "invalid-json": { status: 400, message: "The request body is not valid UTF-8 JSON." },
  "invalid-request": { status: 400, message: "A request value is missing or invalid." },

  // Starting a Run (R9, R27.5)
  "unknown-id": { status: 400, message: "That id is not in the Catalog." },
  "same-id": { status: 400, message: "A creature needs two different cards." },
  "bot-check-failed": { status: 403, message: "The bot check did not pass." },
  "write-limit-reached": { status: 503, message: "The lab has used up today's storage writes; new Runs reopen at 00:00 UTC." },

  // A Run the request names (R12, R25)
  "run-not-found": { status: 404, message: "No such Run." },
  "media-forbidden": { status: 403, message: "That image is not part of this Run." },
  "media-unavailable": { status: 502, message: "The image could not be fetched or is not an allowed image." },

  // Generation and quota (R13, R28, R29.3)
  "quota-exceeded": { status: 429, message: "Today's model-call quota is used up; it resets at 00:00 UTC." },
  "model-not-configured": { status: 503, message: "No model is configured on the Server." },

  // Publishing (R25.5, R25.6, R25.8)
  "no-generation-text": { status: 409, message: "The Server holds no complete Generation_Text for that Run and Attempt." },
  "already-published": { status: 409, message: "That Run was already published." },
  "invalid-result": { status: 422, message: "The expected Result is not a valid Block list." },

  // Server side
  "not-implemented": { status: 501, message: "This endpoint is not built yet." },
  "internal-error": { status: 500, message: "The Server failed while handling the request." },
} as const satisfies Readonly<Record<string, { readonly status: number; readonly message: string }>>;

export type ApiErrorCode = keyof typeof API_ERRORS;

/** Every code, in the order above. */
export const API_ERROR_CODES = Object.freeze(Object.keys(API_ERRORS)) as readonly ApiErrorCode[];

export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === "string" && Object.hasOwn(API_ERRORS, value);
}

/** The JSON body of every error response from `/api/*`. */
export interface ApiErrorBody {
  readonly error: {
    readonly code: ApiErrorCode;
    readonly message: string;
    /** The request field that failed validation (`invalid-request`), e.g. `"a"` or `"attempt"`. */
    readonly field?: string;
    /** The rule the field broke, in the Server's own fixed words (`invalid-request`). */
    readonly reason?: string;
    /** The Catalog id that was not found (`unknown-id`, R9.2). */
    readonly id?: string;
  };
}
