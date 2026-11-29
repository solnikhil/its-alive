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
import { createApiRouter, type ApiRouter } from "../../src/router.ts";
import { createRoutes } from "../../src/routes.ts";
import type { BotCheck } from "../../src/run.ts";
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
}

export class Lab {
  readonly env: WorkerEnv;
  readonly clock: TestClock;
  readonly upstream: UpstreamSpy;
  readonly images: UpstreamSpy;
  readonly router: ApiRouter;
  readonly #harness: WorkerHarness;

  constructor(harness: WorkerHarness, env: WorkerEnv, options: LabOptions) {
    this.#harness = harness;
    this.env = env;
    this.clock = new TestClock();
    this.upstream = new UpstreamSpy();
    this.images = new UpstreamSpy();
    this.router = createApiRouter(
      createRoutes({
        upstreamFetch: this.upstream.fetch,
        imageFetch: this.images.fetch,
        clock: this.clock.now,
        sleep: this.clock.sleep,
        upstreamTimeoutMs: options.timeoutMs ?? 100,
        ...(options.botCheck === undefined ? {} : { botCheck: options.botCheck }),
      }),
      { now: this.clock.now },
    );
  }

  get db(): D1Database {
    return this.env.DB;
  }

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const context = this.#harness.executionContext();
    const headers = new Headers(init.headers);
    if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", CLIENT_IP);
    const response = await this.router(new Request(`https://lab.test${path}`, { ...init, headers }), this.env, context);
    await this.#harness.settle(context);
    return response;
  }

  postRun(body: unknown, init: RequestInit = {}, query = ""): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Content-Type", "application/json");
    return this.send(`/api/run${query}`, { ...init, method: "POST", headers, body: JSON.stringify(body) });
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
  return new Lab(harness, await harness.env(), options);
}

/** The error body of `response`, checked against the code's status. */
export async function expectApiError(response: Response, code: ApiErrorCode): Promise<ApiErrorBody["error"]> {
  const body: ApiErrorBody = await response.json();
  expect(body.error.code).toBe(code);
  expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  return body.error;
}
