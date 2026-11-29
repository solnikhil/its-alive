// The route table: design.md "HTTP interface" (task 10.4). Each endpoint's
// input is validated here by its `parse*` function (requests.ts); the
// handler receives the typed value and the request context.
//
// Endpoints whose handler is not built yet answer 501 `not-implemented`
// after full validation. Each later task replaces `notImplemented` with its
// handler module (18.x generate.ts, 22.3 publish.ts, 28.x gallery/graveyard,
// 30.x report) and keeps the parse function, body cap and flags unless the
// design changes. /api/run (task 11.2) and /api/media (task 12.1) are built.
//
// `createRoutes(deps)` takes what the handlers reach outside the Worker: the
// upstream fetch, the clock and the bot check. Production uses the
// defaults (`ROUTES`); tests pass a fetch spy and a test clock.

import { UPSTREAM_TIMEOUT_MS } from "@its-alive/shared";
import type { FetchFn } from "./db.ts";
import { platformFetch } from "./fetcher.ts";
import { errorResponse } from "./http.ts";
import { createMediaHandler, platformImageFetch } from "./media.ts";
import {
  parseGenerateRequest,
  parseMediaRequest,
  parsePageRequest,
  parsePublishRequest,
  parseReportRequest,
  parseRunRequest,
} from "./requests.ts";
import { defineRoute, type Handler, type Route } from "./router.ts";
import { createRunHandler, type BotCheck } from "./run.ts";

/** Body caps, in bytes. A publish carries the expected Result (a few KiB of Blocks); the rest are a few ids. */
export const BODY_LIMITS = {
  run: 4 * 1024,
  generate: 1024,
  publish: 256 * 1024,
  report: 1024,
} as const;

/** The handler of an endpoint whose task has not landed yet. */
export const notImplemented: Handler<unknown> = () => Promise.resolve(errorResponse("not-implemented"));

/** What the handlers use from outside the Worker. Every field has a production default. */
export interface RouteDeps {
  /** Upstream data requests (Fetcher). Default: the platform fetch. */
  readonly upstreamFetch?: FetchFn;
  /** Image requests (Media_Proxy). Default: the platform fetch. */
  readonly imageFetch?: FetchFn;
  /** Epoch ms. Default: `Date.now`. Pass the same clock to `createApiRouter`. */
  readonly clock?: () => number;
  /** Waits, for a Dead_Card's host spacing. Default: a timer. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** The per-request upstream deadline. Default: 4 s (R10.2, R12.1). */
  readonly upstreamTimeoutMs?: number;
  /** The bot check (R9.5). Default: none, i.e. disabled until task 29.4. */
  readonly botCheck?: BotCheck;
}

const timerSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export function createRoutes(deps: RouteDeps = {}): readonly Route[] {
  const clock = deps.clock ?? Date.now;
  const timeoutMs = deps.upstreamTimeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const handleRun = createRunHandler({
    fetch: deps.upstreamFetch ?? platformFetch,
    clock,
    sleep: deps.sleep ?? timerSleep,
    timeoutMs,
    ...(deps.botCheck === undefined ? {} : { botCheck: deps.botCheck }),
  });
  const handleMedia = createMediaHandler({ fetch: deps.imageFetch ?? platformImageFetch, timeoutMs });
  return [
    defineRoute({
      method: "POST",
      path: "/api/run",
      maxBodyBytes: BODY_LIMITS.run,
      parseBody: parseRunRequest,
      createsRun: true,
      handle: handleRun,
    }),
    defineRoute({ method: "POST", path: "/api/generate", maxBodyBytes: BODY_LIMITS.generate, parseBody: parseGenerateRequest, handle: notImplemented }),
    defineRoute({ method: "GET", path: "/api/media", parseQuery: parseMediaRequest, handle: handleMedia }),
    defineRoute({ method: "POST", path: "/api/publish", maxBodyBytes: BODY_LIMITS.publish, parseBody: parsePublishRequest, handle: notImplemented }),
    defineRoute({ method: "POST", path: "/api/report", maxBodyBytes: BODY_LIMITS.report, parseBody: parseReportRequest, handle: notImplemented }),
    defineRoute({ method: "GET", path: "/api/gallery", parseQuery: parsePageRequest, handle: notImplemented }),
    defineRoute({ method: "GET", path: "/api/graveyard", parseQuery: parsePageRequest, handle: notImplemented }),
  ];
}

/** The production route table. */
export const ROUTES: readonly Route[] = createRoutes();
