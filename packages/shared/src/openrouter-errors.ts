// Failure categories of one OpenRouter Attempt, and how each maps onto the
// fixed ERROR_TYPES list the Run_Controller, publish and the Graveyard use
// (R13.5, R13.6, R13.9, R28.8, R25.4).
//
// Sources (OpenRouter docs, checked 29 Nov 2026):
// - https://openrouter.ai/docs/api_reference/errors-and-debugging.md
//   HTTP codes 400, 401, 402 (insufficient credits), 403, 408, 429, 502, 503;
//   the typed `error.metadata.error_type` vocabulary; budget errors, including
//   a key's own spend limit, are a 403 with `metadata.limit_source`.
// - https://openrouter.ai/docs/api/reference/streaming
//   mid-stream errors arrive as a chunk with a top-level `error` object and
//   `finish_reason: "error"`, with HTTP status still 200.
//
// Nothing in this module ever holds the OpenRouter key or a response header.
// Provider-supplied text is cleaned by `cleanProviderText` before it is put
// into any failure.

import type { ErrorType } from "./creature-contract.ts";

/**
 * Why an Attempt failed. Finer than ERROR_TYPES, for operator logs and the
 * Phase 0 report; `errorTypeForFailure` collapses it onto the fixed list.
 */
export const OPENROUTER_FAILURE_KINDS = [
  "total-timeout", // our total deadline passed (45 s first, 30 s repair) (R13.5, R13.6)
  "idle-timeout", // no new token for 10 s (R13.5, R13.6)
  "aborted", // the caller cancelled, e.g. the visitor's connection closed (R13.8)
  "network", // the request or the stream failed below HTTP
  "credit-limit", // 402, or the key's / workspace's spend limit (R28.8)
  "rate-limited", // 429 from OpenRouter or the provider
  "auth", // 401: key missing, invalid or revoked
  "bad-request", // 400/404/413/422: the request itself was rejected
  "content-blocked", // 403 moderation, guardrail or refusal
  "provider-unavailable", // 502/503: model down or no provider
  "provider-timeout", // 408/504 reported by OpenRouter
  "provider-format", // the response or stream did not follow the documented format
  "provider-error", // any other provider-side failure
] as const;
export type OpenRouterFailureKind = (typeof OPENROUTER_FAILURE_KINDS)[number];

/** One failed Attempt. Plain data: safe to log, store and send to the Page. */
export interface OpenRouterFailure {
  readonly kind: OpenRouterFailureKind;
  /** The fixed-list category the Run_Controller and publish use (R13.9, R25.4). */
  readonly errorType: ErrorType;
  /** HTTP status OpenRouter returned, or the `code` of a mid-stream error; null when there was none. */
  readonly status: number | null;
  /** OpenRouter's typed `error_type`, when it sent one (letters, digits and `_` only). */
  readonly providerErrorType: string | null;
  /** Short operator-facing description, cleaned of keys and control characters. */
  readonly message: string;
}

/** Maps a failure kind onto the fixed ERROR_TYPES list. */
export function errorTypeForFailure(kind: OpenRouterFailureKind): ErrorType {
  switch (kind) {
    case "total-timeout":
    case "idle-timeout":
      return "generation-timeout";
    case "credit-limit":
      return "provider-credit-limit";
    case "aborted":
      return "lost-connection";
    default:
      return "provider-error";
  }
}

/** Builds a failure with its fixed-list error type and a cleaned message. */
export function openRouterFailure(
  kind: OpenRouterFailureKind,
  message: string,
  details: { status?: number | null; providerErrorType?: string | null; secrets?: readonly string[] } = {},
): OpenRouterFailure {
  return {
    kind,
    errorType: errorTypeForFailure(kind),
    status: details.status ?? null,
    providerErrorType: cleanProviderErrorType(details.providerErrorType),
    message: cleanProviderText(message, details.secrets ?? []),
  };
}

/** OpenRouter `limit_source` values that mean a spend budget, including the key's own cap, is used up. */
const SPEND_LIMIT_SOURCES: ReadonlySet<string> = new Set([
  "openrouter_key_limit",
  "openrouter_workspace_budget",
  "openrouter_guardrail_budget",
]);

/** Typed `error_type` values and the failure kind each means. */
const ERROR_TYPE_KINDS: Readonly<Record<string, OpenRouterFailureKind>> = {
  payment_required: "credit-limit",
  token_limit_exceeded: "credit-limit",
  authentication: "auth",
  rate_limit_exceeded: "rate-limited",
  provider_overloaded: "provider-unavailable",
  provider_unavailable: "provider-unavailable",
  timeout: "provider-timeout",
  content_policy_violation: "content-blocked",
  refusal: "content-blocked",
  permission_denied: "content-blocked",
  context_length_exceeded: "bad-request",
  max_tokens_exceeded: "bad-request",
  string_too_long: "bad-request",
  invalid_request: "bad-request",
  invalid_prompt: "bad-request",
  not_found: "bad-request",
  payload_too_large: "bad-request",
  unprocessable: "bad-request",
};

/** What OpenRouter told us about one error, from the HTTP status and the error body or chunk. */
export interface ProviderErrorFacts {
  readonly status: number | null;
  readonly providerErrorType: string | null;
  readonly limitSource: string | null;
}

/**
 * Classifies an OpenRouter error. Spend limits win over everything else, so
 * the USD 1/day key cap always shows the quota message (R28.8); then the
 * typed `error_type`; then the HTTP status.
 */
export function classifyProviderError(facts: ProviderErrorFacts): OpenRouterFailureKind {
  const { status, providerErrorType, limitSource } = facts;
  if (status === 402 || (limitSource !== null && SPEND_LIMIT_SOURCES.has(limitSource))) return "credit-limit";
  if (providerErrorType !== null && Object.hasOwn(ERROR_TYPE_KINDS, providerErrorType)) {
    const kind = ERROR_TYPE_KINDS[providerErrorType];
    if (kind !== undefined) return kind;
  }
  switch (status) {
    case 401:
      return "auth";
    case 403:
      return "content-blocked";
    case 408:
    case 504:
      return "provider-timeout";
    case 429:
      return "rate-limited";
    case 502:
    case 503:
      return "provider-unavailable";
    case 400:
    case 404:
    case 413:
    case 422:
      return "bad-request";
    default:
      return "provider-error";
  }
}

/**
 * Reads the error facts out of a parsed OpenRouter error body or mid-stream
 * chunk (`{ error: { code, message, metadata: { error_type, limit_source } } }`).
 * Returns null when `value` carries no `error` object. Never throws.
 */
export function readProviderError(
  value: unknown,
  fallbackStatus: number | null,
): { facts: ProviderErrorFacts; message: string } | null {
  if (!isRecord(value)) return null;
  const error = ownField(value, "error");
  if (!isRecord(error)) return null;
  const code = ownField(error, "code");
  const metadata = ownField(error, "metadata");
  const message = ownField(error, "message");
  const status = typeof code === "number" && Number.isInteger(code) && code >= 100 && code <= 599 ? code : fallbackStatus;
  return {
    facts: {
      status,
      providerErrorType: isRecord(metadata) ? cleanProviderErrorType(ownField(metadata, "error_type")) : null,
      limitSource: isRecord(metadata) ? cleanProviderErrorType(ownField(metadata, "limit_source")) : null,
    },
    message: typeof message === "string" ? message : "",
  };
}

/** Turns the facts and provider message into a failure. */
export function providerFailure(
  facts: ProviderErrorFacts,
  providerMessage: string,
  secrets: readonly string[] = [],
): OpenRouterFailure {
  const kind = classifyProviderError(facts);
  const parts = [facts.status === null ? "OpenRouter error" : `OpenRouter error ${facts.status}`];
  if (facts.providerErrorType !== null) parts.push(`(${facts.providerErrorType})`);
  const head = parts.join(" ");
  const text = providerMessage.trim() === "" ? head : `${head}: ${providerMessage}`;
  return openRouterFailure(kind, text, { status: facts.status, providerErrorType: facts.providerErrorType, secrets });
}

// ---------------------------------------------------------------------------
// Cleaning provider text

/** Longest message a failure carries. */
export const MAX_FAILURE_MESSAGE_CHARS = 300;

// OpenRouter keys look like `sk-or-v1-<64 hex>`. The prefix is assembled at
// runtime so this file never contains a key-shaped literal (check:secrets
// scans it), and the pattern is as wide as scripts/lib/secret-scan.ts.
const KEY_PREFIX = ["sk", "or", ""].join("-");
const KEY_PATTERN = new RegExp(`${KEY_PREFIX}(?:v\\d+-)?[A-Za-z0-9_-]{8,}`, "g");
// Bearer credentials of any shape, in case a provider echoes the header.
const BEARER_PATTERN = /\bBearer\s+\S+/gi;
// C0/C1 controls (except tab), DEL, and bidi/zero-width format characters.
// eslint-disable-next-line no-control-regex
const CONTROL_PATTERN = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g;

export const REDACTED = "[redacted]";

/**
 * Makes provider-supplied text safe to store and show: removes every given
 * secret, anything shaped like an OpenRouter key or a Bearer credential,
 * collapses control characters to spaces, and caps the length.
 */
export function cleanProviderText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join(REDACTED);
  }
  out = out.replace(KEY_PATTERN, REDACTED).replace(BEARER_PATTERN, `Bearer ${REDACTED}`);
  out = out.replace(CONTROL_PATTERN, " ").replace(/ {2,}/g, " ").trim();
  if (out.length > MAX_FAILURE_MESSAGE_CHARS) out = `${out.slice(0, MAX_FAILURE_MESSAGE_CHARS - 1)}…`;
  return out;
}

/** Keeps a typed error code only when it looks like one: `[a-z0-9_]`, at most 64 characters. */
function cleanProviderErrorType(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Total readers for untrusted JSON

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads an own data property; never runs a getter or follows the prototype. */
export function ownField(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}
