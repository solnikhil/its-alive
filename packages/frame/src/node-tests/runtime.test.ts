// The minimal frame runtime (task 13.1, R17.1); task 19.1 extends it.

import { describe, expect, it } from "vitest";
import { HARNESS_LIMITS } from "@its-alive/shared";
import { HARNESS_SOURCE } from "../harness.ts";
import { FRAME_READY_MESSAGE, FRAME_WATCHDOG_MS, startFrameRuntime } from "../runtime.ts";

describe("startFrameRuntime", () => {
  it("posts ready to the parent exactly once", () => {
    const posted: string[] = [];
    startFrameRuntime({ postToParent: (message) => posted.push(message) }, HARNESS_SOURCE);
    expect(posted).toEqual([FRAME_READY_MESSAGE]);
    expect(FRAME_READY_MESSAGE).toBe("ready");
  });

  it("builds Creature_Worker source as the Harness followed by the creature code, nothing else (R16.1)", () => {
    const runtime = startFrameRuntime({ postToParent: () => undefined }, HARNESS_SOURCE);
    expect(runtime.harnessSource).toBe(HARNESS_SOURCE);
    expect(runtime.creatureWorkerSource("function view() {}")).toBe(`${HARNESS_SOURCE}function view() {}`);
    expect(Object.isFrozen(runtime)).toBe(true);
  });

  it("refuses to start without the Harness, before posting anything", () => {
    const posted: string[] = [];
    expect(() => startFrameRuntime({ postToParent: (message) => posted.push(message) }, "")).toThrow(/without the Harness/);
    expect(posted).toEqual([]);
  });

  it("uses the shared 10 s watchdog (R16.5)", () => {
    expect(FRAME_WATCHDOG_MS).toBe(HARNESS_LIMITS.executionTimeoutMs);
    expect(FRAME_WATCHDOG_MS).toBe(10_000);
  });
});
