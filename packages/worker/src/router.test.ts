// The router in Node: routing, method checks, validation and error mapping,
// on every path that must answer without touching D1 or the assets service
// (test/node-env.ts makes those bindings throw). The paths that reach D1
// (the write guard, handlers, the assets fall-through) are covered in
// router.runtime.test.ts.

import { API_ERRORS, CATALOG, isApiErrorCode, type ApiErrorBody } from "@its-alive/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IP_SALT_FOR_NODE_TESTS, OPENROUTER_KEY_FOR_NODE_TESTS, nodeExecutionContext, nodeTestEnv } from "../test/node-env.ts";
import { BudgetExceeded, RowTooLarge, StatementKindError, TooManyParams, WriteGuardTripped } from "./db.ts";
import type { WorkerEnv } from "./env.ts";
import { ApiError, jsonResponse } from "./http.ts";
import { BODY_LIMITS, ROUTES } from "./routes.ts";
import { createApiRouter, defineRoute, errorToResponse, isApiPath } from "./router.ts";
import { MissingClientIp, MissingSecret, visitorKey } from "./visitor-key.ts";

const router = createApiRouter(ROUTES);
const [first, second] = CATALOG;
if (first === undefined || second === undefined) throw new Error("the Catalog needs two entries");

function send(path: string, init: RequestInit = {}, env: WorkerEnv = nodeTestEnv()): Promise<Response> {
  return router(new Request(`https://lab.test${path}`, init), env, nodeExecutionContext());
}

function postJson(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return send(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } });
}

/** Asserts `response` is an API error with `code` and its status, and returns the body. */
async function expectError(response: Response, code: keyof typeof API_ERRORS): Promise<ApiErrorBody["error"]> {
  expect(response.status).toBe(API_ERRORS[code].status);
  expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const body = await response.json<ApiErrorBody>();
  expect(isApiErrorCode(body.error.code)).toBe(true);
  expect(body.error.code).toBe(code);
  expect(body.error.message).toBe(API_ERRORS[code].message);
  return body.error;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("route table", () => {
  it("serves exactly the design's HTTP interface", () => {
    expect(ROUTES.map((route) => `${route.method} ${route.path}`)).toEqual([
      "POST /api/run",
      "POST /api/generate",
      "GET /api/media",
      "POST /api/publish",
      "POST /api/report",
      "GET /api/gallery",
      "GET /api/graveyard",
    ]);
    expect(ROUTES.filter((route) => route.createsRun).map((route) => route.path)).toEqual(["/api/run"]);
  });

  it("refuses a duplicate route", () => {
    const route = defineRoute({ method: "GET", path: "/api/x", parseQuery: () => null, handle: () => Promise.resolve(jsonResponse({})) });
    expect(() => createApiRouter([route, route])).toThrow("duplicate route GET /api/x");
  });

  it("isApiPath matches /api and /api/* only", () => {
    expect(isApiPath("/api")).toBe(true);
    expect(isApiPath("/api/run")).toBe(true);
    expect(isApiPath("/apiary")).toBe(false);
    expect(isApiPath("/")).toBe(false);
    expect(isApiPath("/frame.html")).toBe(false);
  });
});

describe("unknown routes and methods", () => {
  it("answers an unknown /api path with 404 not-found", async () => {
    for (const path of ["/api", "/api/", "/api/nope", "/api/run/", "/api/RUN", "/api/run/extra"]) {
      await expectError(await send(path), "not-found");
    }
  });

  it("answers a known path with the wrong method with 405 and Allow", async () => {
    const getRun = await send("/api/run");
    await expectError(getRun, "method-not-allowed");
    expect(getRun.headers.get("Allow")).toBe("POST");
    const postGallery = await send("/api/gallery", { method: "POST" });
    expect(postGallery.headers.get("Allow")).toBe("GET");
    for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"]) {
      expect((await send("/api/generate", { method })).status, method).toBe(405);
    }
  });
});

describe("request validation (R25.1)", () => {
  it("refuses a POST body that is not JSON-typed, too large or malformed", async () => {
    await expectError(await send("/api/generate", { method: "POST", body: '{"runId":"r1","attempt":0}' }), "unsupported-media-type");
    await expectError(await postJson("/api/report", { creatureId: "c1", reason: "x".repeat(BODY_LIMITS.report) }), "payload-too-large");
    await expectError(await send("/api/generate", { method: "POST", body: "{", headers: { "Content-Type": "application/json" } }), "invalid-json");
  });

  it("names the invalid field and the rule", async () => {
    const error = await expectError(await postJson("/api/generate", { runId: "r1", attempt: 3 }), "invalid-request");
    expect(error.field).toBe("attempt");
    expect(error.reason).toBe("must be one of 0, 1, 2");
    const page = await expectError(await send("/api/gallery?page=0"), "invalid-request");
    expect(page.field).toBe("page");
  });

  it("answers /api/run with an unknown id with 400 unknown-id naming it, before any D1 use (R9.2)", async () => {
    const error = await expectError(await postJson("/api/run", { a: first.id, b: "geocities" }), "unknown-id");
    expect(error).toMatchObject({ field: "b", id: "geocities" });
  });

  it("answers /api/run with the same id twice with 400 same-id (R9.3)", async () => {
    const error = await expectError(await postJson("/api/run", { a: second.id, b: second.id }), "same-id");
    expect(error.message).toContain("two different cards");
  });

  it("reaches the not-implemented handler once a request is valid", async () => {
    await expectError(await send("/api/gallery?page=2"), "not-implemented");
    await expectError(await send("/api/graveyard"), "not-implemented");
    await expectError(await postJson("/api/report", { creatureId: "c1", reason: "other" }), "not-implemented");
  });

  it("routes /api/run, /api/media and /api/publish to their handlers (run, media and publish tests test them with a D1)", async () => {
    // The Node bindings throw on any use, so reaching D1 shows the request got past validation into the handler.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expectError(await postJson("/api/run", { a: first.id, b: second.id }, { "CF-Connecting-IP": "203.0.113.9" }), "internal-error");
    await expectError(await send(`/api/media?runId=r1&url=${encodeURIComponent("https://images.dog.ceo/a.jpg")}`), "internal-error");
    await expectError(await postJson("/api/publish", { runId: "r1", attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" }), "internal-error");
    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual(["[api] POST /api/run: Error", "[api] GET /api/media: Error", "[api] POST /api/publish: Error"]);
  });

  it("routes /api/generate to the Generator, which checks the model configuration first (generate.test.ts tests it with a D1)", async () => {
    // These bindings have no MODEL_ID, so the Generator answers before touching D1; a URL in the body is never read.
    const error = await expectError(await postJson("/api/generate", { runId: "r1", attempt: 0, url: "https://evil.test/" }), "model-not-configured");
    expect(error.reason).toBe("model-id");
  });
});

describe("handlers and the request context", () => {
  it("hands the handler only the validated value and a Visitor_Key from CF-Connecting-IP and IP_SALT", async () => {
    const seen: unknown[] = [];
    const echo = createApiRouter([
      defineRoute({
        method: "POST",
        path: "/api/echo",
        maxBodyBytes: 100,
        parseBody: (body) => ({ keys: Object.keys(body as object).length }),
        handle: async (input, context) => {
          seen.push(input);
          return jsonResponse({ visitorKey: await context.visitorKey(), again: await context.visitorKey(), queries: context.budget.queries });
        },
      }),
    ]);
    const response = await echo(
      new Request("https://lab.test/api/echo", {
        method: "POST",
        body: '{"a":1,"b":2}',
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
      }),
      nodeTestEnv(),
      nodeExecutionContext(),
    );
    const body = await response.json<{ visitorKey: string; again: string; queries: number }>();
    expect(seen).toEqual([{ keys: 2 }]);
    expect(body.visitorKey).toBe(await visitorKey("203.0.113.9", IP_SALT_FOR_NODE_TESTS));
    expect(body.again).toBe(body.visitorKey);
    expect(body.queries).toBe(0);
  });

  it("answers a missing client IP with invalid-request and a missing IP_SALT with internal-error", async () => {
    const route = defineRoute({
      method: "GET",
      path: "/api/who",
      parseQuery: () => null,
      handle: async (_input, context) => jsonResponse({ key: await context.visitorKey() }),
    });
    const who = createApiRouter([route]);
    const noIp = await who(new Request("https://lab.test/api/who"), nodeTestEnv(), nodeExecutionContext());
    expect((await expectError(noIp, "invalid-request")).field).toBe("CF-Connecting-IP");

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env: WorkerEnv = { ...nodeTestEnv(), IP_SALT: "" };
    const noSalt = await who(new Request("https://lab.test/api/who", { headers: { "CF-Connecting-IP": "203.0.113.9" } }), env, nodeExecutionContext());
    await expectError(noSalt, "internal-error");
  });
});

describe("errorToResponse (R29.2, R40.1)", () => {
  it("maps each typed error to its code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expectError(errorToResponse(new ApiError("quota-exceeded"), "t"), "quota-exceeded");
    await expectError(errorToResponse(new WriteGuardTripped(95_000), "t"), "write-limit-reached");
    await expectError(errorToResponse(new MissingClientIp(), "t"), "invalid-request");
    for (const error of [
      new BudgetExceeded("d1-query", 50),
      new BudgetExceeded("subrequest", 50),
      new RowTooLarge(2_000_001),
      new TooManyParams(101),
      new StatementKindError("x"),
      new MissingSecret("IP_SALT"),
      new Error("boom"),
      "a thrown string",
    ]) {
      await expectError(errorToResponse(error, "t"), "internal-error");
    }
  });

  it("never puts a secret or provider header in the response or the log", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    const leaky = new Error(`upstream said: Authorization: Bearer ${OPENROUTER_KEY_FOR_NODE_TESTS}; salt ${IP_SALT_FOR_NODE_TESTS}`);
    const failing = createApiRouter([
      defineRoute({ method: "GET", path: "/api/fail", parseQuery: () => null, handle: () => Promise.reject(leaky) }),
    ]);
    const response = await failing(new Request("https://lab.test/api/fail"), nodeTestEnv(), nodeExecutionContext());
    const text = await response.clone().text();
    await expectError(response, "internal-error");
    const headers = [...response.headers].map(([name, value]) => `${name}: ${value}`).join("\n");
    for (const secret of [OPENROUTER_KEY_FOR_NODE_TESTS, IP_SALT_FOR_NODE_TESTS, "Authorization", "Bearer"]) {
      expect(text).not.toContain(secret);
      expect(headers).not.toContain(secret);
      for (const line of logged) expect(line).not.toContain(secret);
    }
    expect(logged).toEqual(["[api] GET /api/fail: Error"]);
  });

  it("keeps secrets out of every validation error response", async () => {
    const responses = await Promise.all([
      send("/api/nope"),
      send("/api/run"),
      postJson("/api/run", { a: first.id, b: "nope" }),
      postJson("/api/run", { a: first.id, b: first.id }),
      postJson("/api/generate", { runId: "r1", attempt: 9 }),
      send("/api/media?runId=r1&url=nope"),
    ]);
    for (const response of responses) {
      const text = await response.text();
      expect(text).not.toContain(OPENROUTER_KEY_FOR_NODE_TESTS);
      expect(text).not.toContain(IP_SALT_FOR_NODE_TESTS);
    }
  });
});
