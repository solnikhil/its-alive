// The `/api/*` router (task 10.4; R25.1, R27.3, R27.5, R28.6, R29.2, R40.1).
//
// A route is declared once with `defineRoute`: its method and path, how its
// input is read from the browser (a JSON body with a size cap, or the query
// string) and validated into a typed value, whether it creates a Run, and its
// handler. For each request the router, in order:
//
// 1. finds the route by exact path (404 `not-found`) and method (405
//    `method-not-allowed`, with `Allow`);
// 2. creates the request's `Budget` and `Db` (R27.3);
// 3. reads and validates the input (400/413/415); the handler sees only the
//    typed value;
// 4. for a route that creates a Run, checks the daily write guard (503
//    `write-limit-reached`, R27.5);
// 5. calls the handler, and maps anything it throws to an error response.
//
// Error responses carry only a code from the shared list and fixed text
// (http.ts). Unexpected errors become `internal-error`; the log line names the
// route and the error class only, so no secret, provider header or browser
// text reaches the log or the response (R29.2).

import { Budget, BudgetExceeded, Db, RowTooLarge, StatementKindError, TooManyParams, WriteGuardTripped } from "./db.ts";
import type { WorkerEnv } from "./env.ts";
import { ApiError, apiErrorResponse, errorResponse } from "./http.ts";
import { readJsonBody } from "./validate.ts";
import { CLIENT_IP_HEADER, MissingClientIp, MissingSecret, visitorKeyFor } from "./visitor-key.ts";

/** Everything a handler may use for one request. */
export interface RequestContext {
  readonly request: Request;
  readonly url: URL;
  readonly env: WorkerEnv;
  readonly execution: ExecutionContext;
  /** This request's D1 query and subrequest budget (R27.3). Wrap upstream fetches with `budgetedFetch(budget, ...)`. */
  readonly budget: Budget;
  /** D1 access charged to `budget`, with the write counter (R27.5). */
  readonly db: Db;
  /** Epoch ms when the router received the request. */
  readonly now: number;
  /** The visitor's Visitor_Key, HMAC-SHA256(IP, IP_SALT), computed on first use (R28.6). */
  visitorKey(): Promise<string>;
}

export type Handler<Input> = (input: Input, context: RequestContext) => Promise<Response>;

interface RouteBase<Input> {
  readonly path: `/api/${string}`;
  /** Check the daily write guard before the handler runs (R27.5). */
  readonly createsRun?: boolean;
  readonly handle: Handler<Input>;
}

export interface PostRouteSpec<Input> extends RouteBase<Input> {
  readonly method: "POST";
  /** Largest JSON body accepted, in bytes. */
  readonly maxBodyBytes: number;
  /** Validates the parsed JSON body; throws `ApiError`. */
  readonly parseBody: (body: unknown) => Input;
}

export interface GetRouteSpec<Input> extends RouteBase<Input> {
  readonly method: "GET";
  /** Validates the query string; throws `ApiError`. */
  readonly parseQuery: (url: URL) => Input;
}

export type RouteSpec<Input> = PostRouteSpec<Input> | GetRouteSpec<Input>;

/** A route with its input type erased, as the router holds it. */
export interface Route {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly createsRun: boolean;
  /** Reads and validates the input, then hands it to the route's handler once `before` has passed. */
  readonly run: (context: RequestContext, before: () => Promise<void>) => Promise<Response>;
}

export function defineRoute<Input>(spec: RouteSpec<Input>): Route {
  const readInput =
    spec.method === "POST"
      ? async (context: RequestContext): Promise<Input> => spec.parseBody(await readJsonBody(context.request, spec.maxBodyBytes))
      : (context: RequestContext): Promise<Input> => Promise.resolve(spec.parseQuery(context.url));
  return {
    method: spec.method,
    path: spec.path,
    createsRun: spec.createsRun ?? false,
    run: async (context, before) => {
      const input = await readInput(context);
      await before();
      return spec.handle(input, context);
    },
  };
}

/** Whether `pathname` belongs to the API (everything else is a static asset). */
export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export type ApiRouter = (request: Request, env: WorkerEnv, execution: ExecutionContext) => Promise<Response>;

/** Builds the router over `routes`. Paths must be unique per method. */
export function createApiRouter(routes: readonly Route[], options: { readonly now?: () => number } = {}): ApiRouter {
  const clock = options.now ?? Date.now;
  const byPath = new Map<string, Route[]>();
  for (const route of routes) {
    const list = byPath.get(route.path) ?? [];
    if (list.some((existing) => existing.method === route.method)) throw new Error(`duplicate route ${route.method} ${route.path}`);
    list.push(route);
    byPath.set(route.path, list);
  }

  return async (request, env, execution) => {
    const url = new URL(request.url);
    const candidates = byPath.get(url.pathname);
    if (candidates === undefined) return errorResponse("not-found");
    const route = candidates.find((candidate) => candidate.method === request.method);
    if (route === undefined) {
      const allow = candidates.map((candidate) => candidate.method).join(", ");
      return errorResponse("method-not-allowed", {}, { Allow: allow });
    }

    const now = clock();
    const budget = new Budget();
    const db = new Db(env.DB, budget, clock);
    let visitorKey: Promise<string> | undefined;
    const context: RequestContext = {
      request,
      url,
      env,
      execution,
      budget,
      db,
      now,
      visitorKey: () => (visitorKey ??= visitorKeyFor(request, env.IP_SALT)),
    };

    try {
      return await route.run(context, async () => {
        if (route.createsRun) await db.assertRunCreationAllowed();
      });
    } catch (error) {
      return errorToResponse(error, `${route.method} ${route.path}`);
    }
  };
}

/** Maps anything a route threw to an API error response, logging only what is safe to log. */
export function errorToResponse(error: unknown, label: string): Response {
  if (error instanceof ApiError) return apiErrorResponse(error);
  if (error instanceof WriteGuardTripped) {
    console.warn(`[api] ${label}: ${error.message}`);
    return errorResponse("write-limit-reached");
  }
  if (error instanceof MissingClientIp) {
    return errorResponse("invalid-request", { field: CLIENT_IP_HEADER, reason: "is required" });
  }
  // Server-side failures. These classes' messages are the Server's own text
  // with numbers and binding names only, so they are safe to log.
  if (
    error instanceof BudgetExceeded ||
    error instanceof RowTooLarge ||
    error instanceof TooManyParams ||
    error instanceof StatementKindError ||
    error instanceof MissingSecret
  ) {
    console.error(`[api] ${label}: ${error.name}: ${error.message}`);
  } else {
    // Unknown errors may carry anything (a provider message, a header), so
    // only the class name is logged.
    console.error(`[api] ${label}: ${error instanceof Error ? error.name : typeof error}`);
  }
  return errorResponse("internal-error");
}
