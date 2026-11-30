// The frame runtime's start and handshake (tasks 13.1 and 19.1; R16.1,
// R17.1, R17.4). Executions are in runtime-execution.test.ts.

import { afterEach, describe, expect, it } from "vitest";
import { HARNESS_LIMITS } from "@its-alive/shared";
import { FRAME_PORT_MESSAGE } from "@its-alive/shared/frame-protocol";
import { HARNESS_SOURCE } from "../harness.ts";
import type { FramePort, FrameRuntimeHost } from "../runtime.ts";
import { FRAME_READY_MESSAGE, FRAME_WATCHDOG_MS, describePolicyViolation, isPortTransfer, startFrameRuntime } from "../runtime.ts";
import type { FrameRig } from "./frame-rig.ts";
import { PagePort, is, startRig } from "./frame-rig.ts";

const inertHost = (posted: string[] = []): FrameRuntimeHost => ({
  postToParent: (message) => posted.push(message),
  parentWindow: {},
  parentOrigin: "https://its-alive.test",
  listenWindow: () => () => undefined,
  startWorker: () => {
    throw new Error("no worker in this test");
  },
  listenPolicyViolations: () => undefined,
  setTimer: () => 0,
  clearTimer: () => undefined,
  renderer: { render: () => undefined },
});

let rig: FrameRig | undefined;
afterEach(() => {
  rig?.close();
  rig = undefined;
});

describe("startFrameRuntime", () => {
  it("posts ready to the parent exactly once (R17.1)", () => {
    const posted: string[] = [];
    startFrameRuntime(inertHost(posted), HARNESS_SOURCE);
    expect(posted).toEqual([FRAME_READY_MESSAGE]);
    expect(FRAME_READY_MESSAGE).toBe("ready");
  });

  it("builds Creature_Worker source as the Harness followed by the creature code, nothing else (R16.1)", () => {
    const runtime = startFrameRuntime(inertHost(), HARNESS_SOURCE);
    expect(runtime.harnessSource).toBe(HARNESS_SOURCE);
    expect(runtime.creatureWorkerSource("function view() {}")).toBe(`${HARNESS_SOURCE}function view() {}`);
    expect(Object.isFrozen(runtime)).toBe(true);
  });

  it("refuses to start without the Harness, before posting anything", () => {
    const posted: string[] = [];
    expect(() => startFrameRuntime(inertHost(posted), "")).toThrow(/without the Harness/);
    expect(posted).toEqual([]);
  });

  it("uses the shared 10 s watchdog (R16.5)", () => {
    expect(FRAME_WATCHDOG_MS).toBe(HARNESS_LIMITS.executionTimeoutMs);
    expect(FRAME_WATCHDOG_MS).toBe(10_000);
  });
});

describe("isPortTransfer", () => {
  const parent = {};
  const origin = "https://its-alive.test";
  const port = {} as FramePort;
  const good = { source: parent, origin, data: FRAME_PORT_MESSAGE, ports: [port] };

  it("accepts the parent's port message from the parent's origin with exactly one port", () => {
    expect(isPortTransfer(good, parent, origin)).toBe(true);
  });

  it("rejects any other source, origin, data or number of ports", () => {
    expect(isPortTransfer({ ...good, source: {} }, parent, origin)).toBe(false);
    expect(isPortTransfer({ ...good, source: null }, null, origin)).toBe(false);
    expect(isPortTransfer({ ...good, origin: "null" }, parent, origin)).toBe(false);
    expect(isPortTransfer({ ...good, origin: "https://evil.example" }, parent, origin)).toBe(false);
    expect(isPortTransfer({ ...good, data: "ready" }, parent, origin)).toBe(false);
    expect(isPortTransfer({ ...good, data: { type: "port" } }, parent, origin)).toBe(false);
    expect(isPortTransfer({ ...good, ports: [] }, parent, origin)).toBe(false);
    expect(isPortTransfer({ ...good, ports: [port, port] }, parent, origin)).toBe(false);
  });
});

describe("the one Port (R17.4)", () => {
  it("ignores window messages that are not the parent's one-port transfer", async () => {
    rig = startRig();
    const stray = new MessageChannel();
    rig.windowMessage({ source: {}, ports: [stray.port2] });
    rig.windowMessage({ origin: "null", ports: [stray.port2] });
    rig.windowMessage({ data: "hello", ports: [stray.port2] });
    rig.windowMessage({ ports: [] });
    expect(rig.runtime.connected()).toBe(false);
    expect(rig.windowListeners()).toBe(1);
    stray.port1.close();
    stray.port2.close();
    await PagePort.settle();
  });

  it("accepts the first transfer, stops listening to window messages, and answers only on that Port", async () => {
    rig = startRig();
    const page = rig.connect();
    expect(rig.runtime.connected()).toBe(true);
    expect(rig.windowListeners()).toBe(0);

    // A second transfer is never seen: the window listener is gone.
    const second = rig.connect();
    second.send({ type: "exec", execId: 0, mode: "setup" });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    const error = await page.waitFor(is("frameError"));
    expect(error).toMatchObject({ execId: 0, reason: "no-creature" });
    await PagePort.settle();
    expect(second.messages).toEqual([]);
    expect(rig.sentToParent).toEqual(["ready"]);
  });

  it("reports a malformed Page message as a protocol error and acts on nothing", async () => {
    rig = startRig();
    const page = rig.connect();
    page.send({ type: "eval", code: "alert(1)" });
    page.send("init");
    expect(await page.waitFor(is("frameError"), 2)).toMatchObject({ execId: null, reason: "protocol" });
    expect(rig.workers).toEqual([]);
  });
});

describe("describePolicyViolation (R18.2)", () => {
  it("names the violated directive and the blocked resource type, without the full URL", () => {
    expect(describePolicyViolation({ effectiveDirective: "connect-src", violatedDirective: "connect-src", blockedURI: "https://poetrydb.org/random?x=secret" })).toEqual({
      directive: "connect-src",
      resourceType: "network connection",
      message: "the Locked_Frame's policy blocked a network connection (https://poetrydb.org): directive connect-src",
    });
    expect(describePolicyViolation({ effectiveDirective: "img-src", violatedDirective: "img-src data:", blockedURI: "https://images.dog.ceo/a.jpg" }).resourceType).toBe("image");
    expect(describePolicyViolation({ effectiveDirective: "script-src", violatedDirective: "script-src", blockedURI: "eval" }).message).toBe(
      "the Locked_Frame's policy blocked a script (eval): directive script-src",
    );
    expect(describePolicyViolation({ effectiveDirective: "worker-src", violatedDirective: "worker-src", blockedURI: "blob" }).resourceType).toBe("worker");
    expect(describePolicyViolation({ effectiveDirective: "", violatedDirective: "style-src-attr 'none'", blockedURI: "inline" })).toMatchObject({
      directive: "style-src-attr",
      resourceType: "inline style",
    });
    expect(describePolicyViolation({ effectiveDirective: "made-up", violatedDirective: "", blockedURI: "" }).message).toBe(
      "the Locked_Frame's policy blocked a resource (an unnamed resource): directive made-up",
    );
  });

  it("keeps the message within 2,000 characters", () => {
    const long = describePolicyViolation({ effectiveDirective: "x".repeat(3_000), violatedDirective: "", blockedURI: "" });
    expect(long.message.length).toBeLessThanOrEqual(2_000);
  });
});
