// The OpenRouter client's only path to the platform fetch (task 18.1;
// sandbox-rules.md "Server outbound requests", R29.2).
//
// The shared client (packages/shared/src/openrouter.ts) always calls the one
// fixed endpoint, OPENROUTER_CHAT_COMPLETIONS_URL; no configuration, binding
// or request value can change it. This module checks that once more before
// the request leaves the Worker, and sends it with `redirect: "manual"`, so
// a redirect can never carry the Authorization header to another URL: a
// 3xx answer is a provider error with its status.
//
// Tests replace this fetch through `createRoutes({ openRouterFetch })`, a
// code-level parameter. The production route table (`ROUTES`) is built with
// no arguments, so a deployed Worker always uses this function.

import { OPENROUTER_CHAT_COMPLETIONS_URL } from "@its-alive/shared";
import type { FetchFn } from "./db.ts";

/** Thrown when anything asks this path for a URL other than the fixed endpoint. */
export class OpenRouterUrlRefused extends Error {
  override readonly name = "OpenRouterUrlRefused";
  constructor() {
    super("the OpenRouter fetch only reaches the fixed chat-completions endpoint");
  }
}

/** Passes only the fixed chat-completions URL, given as a string. */
export function assertOpenRouterUrl(input: Request | string): string {
  if (typeof input !== "string" || input !== OPENROUTER_CHAT_COMPLETIONS_URL) throw new OpenRouterUrlRefused();
  return input;
}

/** Reaches the platform's global fetch. Only this module, fetcher.ts and media.ts may (scripts/worker-global-fetch.test.ts). */
export const platformOpenRouterFetch: FetchFn = (input, init) => fetch(assertOpenRouterUrl(input), { ...init, redirect: "manual" });
