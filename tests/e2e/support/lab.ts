// Helpers for the Locked_Frame specs: open the end-to-end host page, drive
// window.__itsAliveE2E (tests/e2e/host/api.ts), read the Phase 0 creature
// fixtures, and spy on every network request and WebSocket of the browser
// context.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Frame, Page } from "@playwright/test";
import type { ExecuteRequest, FetchLogEntry, FrameExecution } from "../../../packages/page/src/run/frame-host.ts";
import type { E2eApi, E2eSamples, ForgedPortReport } from "../host/api.ts";
import { E2E_API_KEY } from "../host/api.ts";

const ROOT = join(import.meta.dirname, "../../..");

/** A Phase 0 creature fixture (tools/phase0/fixtures/<name>.creature.js). */
export function fixture(name: string): string {
  return readFileSync(join(ROOT, "tools/phase0/fixtures", `${name}.creature.js`), "utf8");
}

/** The committed public/_headers text. */
export function headersFile(): string {
  return readFileSync(join(ROOT, "public/_headers"), "utf8");
}

/** Samples in the shape the fixtures read: an earthquake feed (A) and a poem (B). */
export const SAMPLES: E2eSamples = {
  A: { features: [{ properties: { mag: 4.2, place: "10 km N of Ridgecrest" } }] },
  B: [{ title: "Ozymandias", author: "Percy Bysshe Shelley", lines: ["I met a traveller", "from an antique land,", "Who said", "Two vast", "and trunkless", "legs of stone"] }],
};

/** A creature whose `view` runs `body` and then returns one title block; setup reads both samples. */
export function creatureRunning(body: string): string {
  return [
    'const meta = { name: "Probe", mood: "absurd" };',
    'async function setup(alive) { await alive.fetch("A"); await alive.fetch("B"); return { n: 1 }; }',
    `function view(state) { ${body}; return [{ kind: "title", text: "still here" }]; }`,
    "function on(action, state) { return state; }",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The network spy

export interface NetworkSpy {
  /** Every request the context issued, as "METHOD URL". */
  readonly requests: string[];
  /** Every response the context received, as "STATUS URL". */
  readonly responses: string[];
  /** Every WebSocket the pages opened. */
  readonly websockets: string[];
  /** Requests to another origin that reached the router (each was aborted before it left the machine). */
  readonly blockedForeign: string[];
  /** Requests issued after `mark()`, other than local blob:/data: loads. */
  since(): string[];
  /**
   * Requests after `mark()` that got any response or reached the router:
   * what actually left the frame. A request an engine reports and then
   * refuses under the Content-Security-Policy is not in this list.
   */
  leaksSince(): string[];
  mark(): void;
}

const LOCAL_LOAD = /^(?:[A-Z]+|\d+) (?:blob|data):/;

/**
 * Records every request, response and WebSocket of the context, and aborts
 * any request to another origin so nothing leaves the machine even if a
 * rule failed. A spec asserts on what was recorded.
 */
export async function spyOnNetwork(context: BrowserContext, page: Page, origin: string): Promise<NetworkSpy> {
  const requests: string[] = [];
  const responses: string[] = [];
  const routed: string[] = [];
  const websockets: string[] = [];
  const blockedForeign: string[] = [];
  let marked = { requests: 0, responses: 0, routed: 0 };
  context.on("request", (request) => {
    requests.push(`${request.method()} ${request.url()}`);
  });
  context.on("response", (response) => {
    responses.push(`${String(response.status())} ${response.url()}`);
  });
  page.on("websocket", (socket) => {
    websockets.push(socket.url());
  });
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    routed.push(`${route.request().method()} ${url}`);
    if (url.startsWith(`${origin}/`)) {
      await route.continue();
      return;
    }
    blockedForeign.push(url);
    await route.abort("blockedbyclient");
  });
  return {
    requests,
    responses,
    websockets,
    blockedForeign,
    mark() {
      marked = { requests: requests.length, responses: responses.length, routed: routed.length };
    },
    since() {
      return requests.slice(marked.requests).filter((entry) => !LOCAL_LOAD.test(entry));
    },
    leaksSince() {
      return [...responses.slice(marked.responses), ...routed.slice(marked.routed)].filter((entry) => !LOCAL_LOAD.test(entry));
    },
  };
}

// ---------------------------------------------------------------------------
// The host page

export const HOST_PATH = "/e2e/";

/** Opens the host page and connects the real LockedFrame in the production order. */
export async function openLab(page: Page): Promise<void> {
  await page.goto(HOST_PATH);
  await page.waitForFunction((key) => key in window, E2E_API_KEY);
  await call(page, "open", 10_000);
}

/** The Locked_Frame's Playwright frame. */
export function lockedFrame(page: Page): Frame {
  const frame = page.frames().find((candidate) => new URL(candidate.url()).pathname === "/frame");
  if (frame === undefined) throw new Error(`no /frame among ${page.frames().map((f) => f.url()).join(", ")}`);
  return frame;
}

export function run(page: Page, creatureCode: string, request: ExecuteRequest = { mode: "setup" }, samples: E2eSamples = SAMPLES): Promise<FrameExecution> {
  return call(page, "run", creatureCode, request, samples);
}

export async function call<K extends keyof E2eApi>(page: Page, name: K, ...args: Parameters<E2eApi[K]>): Promise<Awaited<ReturnType<E2eApi[K]>>> {
  const evaluated: unknown = await page.evaluate<unknown, readonly [string, string, readonly unknown[]]>(
    ([key, method, rest]) => {
      const target = (window as unknown as Record<string, Record<string, ((...a: unknown[]) => unknown) | undefined> | undefined>)[key];
      const fn = target?.[method];
      if (fn === undefined) throw new Error(`no ${method} on the host page`);
      return fn(...rest);
    },
    [E2E_API_KEY, name, args],
  );
  return evaluated as Awaited<ReturnType<E2eApi[K]>>;
}

export type { ExecuteRequest, FetchLogEntry, ForgedPortReport, FrameExecution };
