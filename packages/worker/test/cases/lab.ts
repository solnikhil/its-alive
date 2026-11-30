// The Worker as tests drive it: the real router and route table over a
// migrated D1, with recording upstream spies and a hand-moved clock.
//
// A `WorkerHarness` supplies the runtime-specific parts. The Node `worker`
// project passes one over test/node-d1.ts; the `worker-runtime` project
// passes one over the local D1 inside workerd. The case files in this
// directory run the same assertions under both (tasks 11.3, 12.3).

import type { ApiErrorBody, ApiErrorCode } from "@its-alive/shared";
import { expect } from "vitest";
import type { WorkerEnv } from "../../src/env.ts";
import type { GenerationDeadlines } from "../../src/generate.ts";
import { createApiRouter, type ApiRouter } from "../../src/router.ts";
import { createRoutes } from "../../src/routes.ts";
import type { BotCheck } from "../../src/run.ts";
import { FakeOpenRouter } from "../fake-openrouter.ts";
import { TestClock, UpstreamSpy } from "../upstream-spy.ts";

export interface WorkerHarness {
  /** Bindings whose DB has migrations/ applied and no rows. */
  env(): Promise<WorkerEnv>;
  executionContext(): ExecutionContext;
  /** Waits for the context's `waitUntil` work. */
  settle(context: ExecutionContext): Promise<void>;
}

/** The visitor's IP in every test request (TEST-NET-3, never a real client). */
export const CLIENT_IP = "203.0.113.77";

export interface LabOptions {
  /** The upstream deadline; short so timeout cases finish quickly. */
  readonly timeoutMs?: number;
  readonly botCheck?: BotCheck;
  /** Bindings to set over the harness's, e.g. a MODEL_ID and a test key for the Generator. */
  readonly env?: Partial<WorkerEnv>;
  /** Short generation deadlines, so deadline cases finish quickly. Default: the real ones. */
  readonly generationDeadlines?: GenerationDeadlines;
}

/** A request the router is handling: its response, and the context's waitUntil work. */
export interface Dispatched {
  readonly response: Response;
  /** Resolves when everything the handler passed to `waitUntil` has finished. */
  readonly settled: Promise<void>;
}

export class Lab {
  readonly env: WorkerEnv;
  readonly clock: TestClock;
  readonly upstream: UpstreamSpy;
  readonly images: UpstreamSpy;
  readonly openRouter: FakeOpenRouter;
  readonly router: ApiRouter;
  readonly #harness: WorkerHarness;

  constructor(harness: WorkerHarness, env: WorkerEnv, options: LabOptions) {
    this.#harness = harness;
    this.env = env;
    this.clock = new TestClock();
    this.upstream = new UpstreamSpy();
    this.images = new UpstreamSpy();
    this.openRouter = new FakeOpenRouter();
    this.router = createApiRouter(
      createRoutes({
        upstreamFetch: this.upstream.fetch,
        imageFetch: this.images.fetch,
        openRouterFetch: this.openRouter.fetch,
        clock: this.clock.now,
        sleep: this.clock.sleep,
        upstreamTimeoutMs: options.timeoutMs ?? 100,
        ...(options.botCheck === undefined ? {} : { botCheck: options.botCheck }),
        ...(options.generationDeadlines === undefined ? {} : { generationDeadlines: options.generationDeadlines }),
      }),
      { now: this.clock.now },
    );
  }

  get db(): D1Database {
    return this.env.DB;
  }

  /** Hands a request to the router and returns at once, without waiting for its waitUntil work. */
  async dispatch(path: string, init: RequestInit = {}): Promise<Dispatched> {
    const context = this.#harness.executionContext();
    const headers = new Headers(init.headers);
    if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", CLIENT_IP);
    const response = await this.router(new Request(`https://lab.test${path}`, { ...init, headers }), this.env, context);
    return { response, settled: this.#harness.settle(context) };
  }

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const { response, settled } = await this.dispatch(path, init);
    await settled;
    return response;
  }

  postRun(body: unknown, init: RequestInit = {}, query = ""): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Content-Type", "application/json");
    return this.send(`/api/run${query}`, { ...init, method: "POST", headers, body: JSON.stringify(body) });
  }

  /** POST /api/generate, returning as soon as the response starts (the stream and its stored copy may still be running). */
  startGenerate(body: unknown, init: RequestInit = {}): Promise<Dispatched> {
    const headers = new Headers(init.headers);
    headers.set("Content-Type", "application/json");
    return this.dispatch("/api/generate", { ...init, method: "POST", headers, body: JSON.stringify(body) });
  }

  getMedia(runId: string, url: string): Promise<Response> {
    return this.send(`/api/media?runId=${encodeURIComponent(runId)}&url=${encodeURIComponent(url)}`);
  }

  async count(table: string): Promise<number> {
    const row = await this.db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
    return row?.n ?? 0;
  }
}

export async function openLab(harness: WorkerHarness, options: LabOptions = {}): Promise<Lab> {
  const env = await harness.env();
  return new Lab(harness, options.env === undefined ? env : { ...env, ...options.env }, options);
}

/** The error body of `response`, checked against the code's status. */
export async function expectApiError(response: Response, code: ApiErrorCode): Promise<ApiErrorBody["error"]> {
  const body: ApiErrorBody = await response.json();
  expect(body.error.code).toBe(code);
  expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  return body.error;
}
