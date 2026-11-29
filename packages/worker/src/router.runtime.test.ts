// The Worker entry and router inside workerd with the real local D1 and
// assets binding (worker-runtime project, task 10.5): unknown routes, the
// assets fall-through, validation errors, the 95,000 write guard on
// /api/run, Visitor_Key storage and the scheduled handler (R25.1, R27.5,
// R28.6, R29.2).

import { API_ERRORS, CATALOG, type ApiErrorBody } from "@its-alive/shared";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { TEST_IP_SALT } from "../test/test-salt.ts";
import { clearTables, columnsContaining, setWritesToday, writesOn } from "../test/d1.ts";
import { sql, utcDay } from "./db.ts";
import { jsonResponse } from "./http.ts";
import worker from "./index.ts";
import { createApiRouter, defineRoute } from "./router.ts";
import { createRoutes } from "./routes.ts";
import { visitorKey } from "./visitor-key.ts";
import { catalogAnswer, UpstreamSpy } from "../test/upstream-spy.ts";

const [first, second] = CATALOG;
if (first === undefined || second === undefined) throw new Error("the Catalog needs two entries");

beforeEach(async () => {
  await clearTables(env.DB);
});

// The docs' pattern for a request as the Worker receives it, with `cf` typed.
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

async function send(path: string, init: RequestInit<IncomingRequestCfProperties> = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new IncomingRequest(`https://lab.test${path}`, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

function postJson(path: string, body: unknown): Promise<Response> {
  return send(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" } });
}

async function errorOf(response: Response): Promise<ApiErrorBody["error"]> {
  const body = await response.json<ApiErrorBody>();
  expect(response.status).toBe(API_ERRORS[body.error.code].status);
  return body.error;
}

describe("routing", () => {
  it("forwards non-API paths to the ASSETS binding", async () => {
    const response = await send("/");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("worker-runtime test asset");
  });

  it("answers unknown API paths with 404 not-found JSON", async () => {
    for (const path of ["/api", "/api/nope", "/api/run/", "/api/gallery/1"]) {
      const response = await send(path);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
      expect((await errorOf(response)).code).toBe("not-found");
    }
  });

  it("answers the wrong method with 405 and Allow", async () => {
    const response = await send("/api/publish");
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });
});

describe("validation errors", () => {
  it("names an unknown Catalog id, and writes nothing (R9.2)", async () => {
    const error = await errorOf(await postJson("/api/run", { a: "geocities", b: first.id }));
    expect(error).toMatchObject({ code: "unknown-id", id: "geocities", field: "a" });
    expect(await writesOn(env.DB, utcDay(Date.now()))).toBeNull();
  });

  it("refuses the same card twice (R9.3)", async () => {
    expect((await errorOf(await postJson("/api/run", { a: first.id, b: first.id }))).code).toBe("same-id");
  });

  it("refuses malformed bodies and fields", async () => {
    expect((await errorOf(await send("/api/run", { method: "POST", body: "{", headers: { "Content-Type": "application/json" } }))).code).toBe("invalid-json");
    expect((await errorOf(await send("/api/run", { method: "POST", body: "{}" }))).code).toBe("unsupported-media-type");
    expect(await errorOf(await postJson("/api/generate", { runId: "r1", attempt: 5 }))).toMatchObject({ code: "invalid-request", field: "attempt" });
    expect(await errorOf(await send("/api/graveyard?page=-1"))).toMatchObject({ code: "invalid-request", field: "page" });
  });

  it("never returns the IP_SALT test value in any error", async () => {
    for (const response of [await send("/api/nope"), await postJson("/api/run", { a: "x", b: "y" }), await postJson("/api/report", {})]) {
      expect(await response.text()).not.toContain(TEST_IP_SALT);
    }
  });
});

describe("/api/run write guard (R27.5)", () => {
  it("reaches the handler at 94,999 rows written today", async () => {
    await setWritesToday(env.DB, 94_999);
    // The real /api/run handler, with its upstreams answered by the spy.
    const upstream = new UpstreamSpy(catalogAnswer(CATALOG));
    const router = createApiRouter(createRoutes({ upstreamFetch: upstream.fetch, upstreamTimeoutMs: 1000 }));
    const ctx = createExecutionContext();
    const response = await router(
      new IncomingRequest("https://lab.test/api/run", {
        method: "POST",
        body: JSON.stringify({ a: first.id, b: second.id }),
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    expect(upstream.urls.sort()).toEqual([first.url, second.url].sort());
  });

  it("stops new Runs with 503 write-limit-reached at 95,000, before any upstream request", async () => {
    await setWritesToday(env.DB, 95_000);
    const upstream = new UpstreamSpy(catalogAnswer(CATALOG));
    const router = createApiRouter(createRoutes({ upstreamFetch: upstream.fetch }));
    const ctx = createExecutionContext();
    const response = await router(
      new IncomingRequest("https://lab.test/api/run", {
        method: "POST",
        body: JSON.stringify({ a: first.id, b: second.id }),
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(503);
    expect((await errorOf(response)).code).toBe("write-limit-reached");
    expect(upstream.calls).toEqual([]);
  });

  it("stops the production route table at 95,000 too", async () => {
    await setWritesToday(env.DB, 95_000);
    const response = await postJson("/api/run", { a: first.id, b: second.id });
    expect(response.status).toBe(503);
    expect((await errorOf(response)).code).toBe("write-limit-reached");
  });

  it("checks the guard only for routes that create Runs", async () => {
    await setWritesToday(env.DB, 99_000);
    expect((await errorOf(await postJson("/api/report", { creatureId: "c1", reason: "broken" }))).code).toBe("not-implemented");
  });
});

describe("Visitor_Key storage (R28.6, OD-9)", () => {
  const RAW_IP = "198.51.100.77";

  it("stores HMAC-SHA256(IP, IP_SALT) and never the raw IP in any table", async () => {
    // A route that stores the request's Visitor_Key the way run, quota and
    // report handlers do, through the router context and Db.
    const store = createApiRouter([
      defineRoute({
        method: "POST",
        path: "/api/store-visitor",
        maxBodyBytes: 100,
        parseBody: () => null,
        handle: async (_input, context) => {
          const key = await context.visitorKey();
          await context.db.write(
            sql(
              "INSERT INTO runs (run_id, a_id, b_id, created_at, state, visitor_key) VALUES (?1, ?2, ?3, ?4, 'open', ?5)",
              "run-1",
              first.id,
              second.id,
              context.now,
              key,
            ),
            sql("INSERT INTO quota_day (utc_day, scope, count) VALUES (?1, ?2, 1)", utcDay(context.now), key),
            sql("INSERT INTO reports (creature_id, visitor_key, reason, created_at) VALUES ('c1', ?1, 'other', ?2)", key, context.now),
          );
          return jsonResponse({ ok: true });
        },
      }),
    ]);
    const ctx = createExecutionContext();
    const response = await store(
      new Request("https://lab.test/api/store-visitor", {
        method: "POST",
        body: "{}",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": RAW_IP },
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);

    const expected = await visitorKey(RAW_IP, TEST_IP_SALT);
    const run = await env.DB.prepare("SELECT visitor_key FROM runs WHERE run_id = 'run-1'").first<{ visitor_key: string }>();
    expect(run?.visitor_key).toBe(expected);
    expect(run?.visitor_key).toMatch(/^[0-9a-f]{64}$/);
    expect(await columnsContaining(env.DB, RAW_IP)).toEqual([]);
    expect(await columnsContaining(env.DB, "198.51.100")).toEqual([]);
    expect(await columnsContaining(env.DB, expected)).toEqual([
      { table: "quota_day", column: "scope" },
      { table: "reports", column: "visitor_key" },
      { table: "runs", column: "visitor_key" },
    ]);
  });
});

describe("scheduled handler", () => {
  it("runs the abandoned-run sweep without error", async () => {
    const ctx = createExecutionContext();
    worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime: Date.now() }), env, ctx);
    await waitOnExecutionContext(ctx);
  });
});
