// The route table: design.md "HTTP interface" (task 10.4). Each endpoint's
// input is validated here by its `parse*` function (requests.ts); the
// handler receives the typed value and the request context.
//
// Endpoints whose handler is not built yet answer 501 `not-implemented`
// after full validation. Each later task replaces `notImplemented` with its
// handler module (task 11.2 run.ts, 12.1 media.ts, 18.x generate.ts, 22.3
// publish.ts, 28.x gallery/graveyard, 30.x report) and keeps the parse
// function, body cap and flags unless the design changes.

import { errorResponse } from "./http.ts";
import {
  parseGenerateRequest,
  parseMediaRequest,
  parsePageRequest,
  parsePublishRequest,
  parseReportRequest,
  parseRunRequest,
} from "./requests.ts";
import { defineRoute, type Handler, type Route } from "./router.ts";

/** Body caps, in bytes. A publish carries the expected Result (a few KiB of Blocks); the rest are a few ids. */
export const BODY_LIMITS = {
  run: 4 * 1024,
  generate: 1024,
  publish: 256 * 1024,
  report: 1024,
} as const;

/** The handler of an endpoint whose task has not landed yet. */
export const notImplemented: Handler<unknown> = () => Promise.resolve(errorResponse("not-implemented"));

export const ROUTES: readonly Route[] = [
  defineRoute({
    method: "POST",
    path: "/api/run",
    maxBodyBytes: BODY_LIMITS.run,
    parseBody: parseRunRequest,
    createsRun: true,
    handle: notImplemented,
  }),
  defineRoute({ method: "POST", path: "/api/generate", maxBodyBytes: BODY_LIMITS.generate, parseBody: parseGenerateRequest, handle: notImplemented }),
  defineRoute({ method: "GET", path: "/api/media", parseQuery: parseMediaRequest, handle: notImplemented }),
  defineRoute({ method: "POST", path: "/api/publish", maxBodyBytes: BODY_LIMITS.publish, parseBody: parsePublishRequest, handle: notImplemented }),
  defineRoute({ method: "POST", path: "/api/report", maxBodyBytes: BODY_LIMITS.report, parseBody: parseReportRequest, handle: notImplemented }),
  defineRoute({ method: "GET", path: "/api/gallery", parseQuery: parsePageRequest, handle: notImplemented }),
  defineRoute({ method: "GET", path: "/api/graveyard", parseQuery: parsePageRequest, handle: notImplemented }),
];
