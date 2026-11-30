// Hand-written validation of browser values (task 10.4; R25.1). Every value
// the browser sends, in a JSON body or a query string, passes through one of
// these checks before any handler sees it. A failed check throws
// `ApiError("invalid-request")` naming the field and the rule in the
// Server's own words, never echoing the value.
//
// `object()` copies only the fields its shape names into a fresh object, so
// any other key in the request (a URL, a host, a path, `__proto__`) is
// ignored and never read (R11.2). No runtime dependency: the shapes are
// small and fixed, and the checks are a few lines each.

import { ApiError } from "./http.ts";

/** Returns the checked value or throws `ApiError("invalid-request")` naming `field`. */
export type Check<T> = (value: unknown, field: string) => T;

/** A field that may be absent. Present-but-null is still invalid. */
export interface OptionalField<T> {
  readonly optional: true;
  readonly check: Check<T>;
}

type Field = Check<unknown> | OptionalField<unknown>;
type Shape = Readonly<Record<string, Field>>;

/** The object `object(shape)` returns: required keys, then optional keys that are present only when sent. */
export type ShapeOutput<S extends Shape> = {
  readonly [K in keyof S as S[K] extends OptionalField<unknown> ? never : K]: S[K] extends Check<infer T> ? T : never;
} & {
  readonly [K in keyof S as S[K] extends OptionalField<unknown> ? K : never]?: S[K] extends OptionalField<infer T> ? T : never;
};

export function invalid(field: string, reason: string): ApiError {
  return new ApiError("invalid-request", { field, reason });
}

export function optional<T>(check: Check<T>): OptionalField<T> {
  return { optional: true, check };
}

function isOptional(field: Field): field is OptionalField<unknown> {
  return typeof field === "object";
}

/** A plain JSON object (not null, not an array) checked field by field. Unknown keys are ignored. */
export function object<S extends Shape>(shape: S): Check<ShapeOutput<S>> {
  return (value, field) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(field, "must be a JSON object");
    const input = value as Readonly<Record<string, unknown>>;
    const output: Record<string, unknown> = {};
    for (const [key, spec] of Object.entries(shape)) {
      const path = field === "" ? key : `${field}.${key}`;
      const present = Object.hasOwn(input, key);
      if (isOptional(spec)) {
        if (present) output[key] = spec.check(input[key], path);
      } else {
        if (!present) throw invalid(path, "is required");
        output[key] = spec(input[key], path);
      }
    }
    return output as ShapeOutput<S>;
  };
}

/** A string of 1 (or 0 with `allowEmpty`) to `maxLength` UTF-16 units, optionally matching `pattern` (described by `patternText`). */
export function string(options: {
  readonly maxLength: number;
  readonly pattern?: RegExp;
  readonly patternText?: string;
  readonly allowEmpty?: boolean;
}): Check<string> {
  const { maxLength, pattern, patternText, allowEmpty } = options;
  return (value, field) => {
    if (typeof value !== "string") throw invalid(field, "must be a string");
    if (value.length === 0 && allowEmpty !== true) throw invalid(field, "must not be empty");
    if (value.length > maxLength) throw invalid(field, `must be at most ${maxLength} characters`);
    if (pattern !== undefined && !pattern.test(value)) throw invalid(field, patternText ?? "has an invalid format");
    return value;
  };
}

/** An integer in [min, max]. */
export function integer(min: number, max: number): Check<number> {
  return (value, field) => {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      throw invalid(field, `must be an integer from ${min} to ${max}`);
    }
    return value;
  };
}

/** A query-string integer in [min, max], written in plain decimal digits. */
export function integerString(min: number, max: number): Check<number> {
  return (value, field) => {
    if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,8})$/.test(value)) {
      throw invalid(field, `must be an integer from ${min} to ${max}`);
    }
    return integer(min, max)(Number(value), field);
  };
}

/** One value of a fixed list (stages, error types, moods ...), tested with the list's own guard. */
export function member<T>(guard: (value: unknown) => value is T, list: readonly unknown[]): Check<T> {
  const reason = `must be one of ${list.map((item) => JSON.stringify(item)).join(", ")}`;
  return (value, field) => {
    if (!guard(value)) throw invalid(field, reason);
    return value;
  };
}

/** An array of at most `maxItems` items, each checked by `item`. */
export function arrayOf<T>(item: Check<T>, maxItems: number): Check<T[]> {
  return (value, field) => {
    if (!Array.isArray(value)) throw invalid(field, "must be an array");
    if (value.length > maxItems) throw invalid(field, `must have at most ${maxItems} items`);
    return value.map((element: unknown, index) => item(element, `${field}[${index}]`));
  };
}

/** An array whose items are not inspected here; a later, specific check (e.g. the Block_Checker) owns them. */
export const anyArray: Check<unknown[]> = (value, field) => {
  if (!Array.isArray(value)) throw invalid(field, "must be an array");
  return value as unknown[];
};

/** An absolute http(s) URL of at most `maxLength` characters, returned exactly as sent. */
export function httpUrl(maxLength: number): Check<string> {
  return (value, field) => {
    const text = string({ maxLength })(value, field);
    if (!URL.canParse(text)) throw invalid(field, "must be an absolute URL");
    const { protocol } = new URL(text);
    if (protocol !== "https:" && protocol !== "http:") throw invalid(field, "must be an http or https URL");
    return text;
  };
}

// ---------------------------------------------------------------------------
// Request bodies and query strings

/** The Content-Type every JSON request body must declare. */
const JSON_MEDIA_TYPE = "application/json";

/**
 * Reads `request`'s body as JSON of at most `maxBytes` bytes. Throws
 * `ApiError` with `unsupported-media-type`, `payload-too-large` or
 * `invalid-json`. The body is read as a stream and abandoned as soon as it
 * passes the limit, so an oversized body costs no more than the limit.
 */
export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const mediaType = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (mediaType !== JSON_MEDIA_TYPE) throw new ApiError("unsupported-media-type");
  const declared = request.headers.get("Content-Length");
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > maxBytes) throw new ApiError("payload-too-large");
  if (request.body === null) throw new ApiError("invalid-json");

  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new ApiError("payload-too-large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new ApiError("invalid-json");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError("invalid-json");
  }
}

/**
 * The named query parameters of `url` as an object of strings, ready for an
 * `object()` check. A parameter given more than once is invalid; parameters
 * not named are ignored.
 */
export function readQuery(url: URL, names: readonly string[]): Record<string, string> {
  const output: Record<string, string> = {};
  for (const name of names) {
    const values = url.searchParams.getAll(name);
    if (values.length > 1) throw invalid(name, "must appear at most once");
    const [only] = values;
    if (only !== undefined) output[name] = only;
  }
  return output;
}
