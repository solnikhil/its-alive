// The Page's frame host (tasks 14.2 and 19.3; R15.2, R17.2-R17.6).
//
// The handshake, the Fetch_Log and Executions run against the real frame
// runtime (packages/frame/src/runtime.ts) with the real Harness in a vm
// Creature_Worker and the real Renderer over the minimal DOM, joined by
// Node's MessageChannel. Window messages are delivered by the test, which
// plays both windows; one manual clock drives the frame's watchdog and the
// host's backstop.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { FramePort, FrameWindowMessage } from "@its-alive/frame";
import { HARNESS_SOURCE, createRenderer, startFrameRuntime } from "@its-alive/frame";
import type { PageToFrameMessage } from "@its-alive/shared/frame-protocol";
import { ManualClock, SAMPLES, fixture } from "../../../frame/src/node-tests/frame-rig.ts";
import { MiniDocument, MiniElement } from "../../../frame/src/node-tests/mini-dom.ts";
import { vmWorkerFactory } from "../../../frame/src/node-tests/vm-worker.ts";
import type { FrameHost, FrameHostEnvironment, HostPort, HostWindowMessage } from "./frame-host.ts";
import { FRAME_HOST_DEADLINE_MS, FetchLog, LockedFrame, createFrameHost, isFrameReady } from "./frame-host.ts";

describe("LockedFrame", () => {
  it("renders the exact Locked_Frame embed", () => {
    expect(renderToStaticMarkup(createElement(LockedFrame, { title: "The lab's locked frame" }))).toBe(
      '<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" src="/frame" title="The lab&#x27;s locked frame"></iframe>',
    );
  });

  it("renders the same embed when given a ref", () => {
    const ref = { current: null };
    expect(renderToStaticMarkup(createElement(LockedFrame, { title: "t", frameRef: ref }))).toBe('<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" src="/frame" title="t"></iframe>');
  });
});

describe("isFrameReady (R17.2, R17.3)", () => {
  const frameWindow = { name: "the frame's window" };
  const cases: [string, HostWindowMessage, unknown, boolean][] = [
    ["the frame's ready from origin null", { source: frameWindow, origin: "null", data: "ready" }, frameWindow, true],
    ["another window", { source: { name: "elsewhere" }, origin: "null", data: "ready" }, frameWindow, false],
    ["no source", { source: null, origin: "null", data: "ready" }, frameWindow, false],
    ["the app's own origin", { source: frameWindow, origin: "https://its-alive.test", data: "ready" }, frameWindow, false],
    ["a foreign origin", { source: frameWindow, origin: "https://evil.example", data: "ready" }, frameWindow, false],
    ["an empty origin", { source: frameWindow, origin: "", data: "ready" }, frameWindow, false],
    ["another word", { source: frameWindow, origin: "null", data: "READY" }, frameWindow, false],
    ["an object", { source: frameWindow, origin: "null", data: { type: "ready" } }, frameWindow, false],
    ["no iframe yet", { source: null, origin: "null", data: "ready" }, null, false],
    ["no iframe yet, undefined", { source: undefined, origin: "null", data: "ready" }, undefined, false],
  ];
  it.each(cases)("%s", (_name, event, window, expected) => {
    expect(isFrameReady(event, window)).toBe(expected);
  });
});

describe("FetchLog", () => {
  it("appends frozen entries in arrival order and lists one Execution's slots", () => {
    const log = new FetchLog();
    const first = log.record(0, "setup", 0, "A");
    log.record(1, "setup", 0, "B");
    log.record(0, "setup", 1, "B");
    expect(first).toEqual({ seq: 0, execId: 0, mode: "setup", requestId: 0, slot: "A" });
    expect(Object.isFrozen(first)).toBe(true);
    expect(log.entries().map((entry) => entry.seq)).toEqual([0, 1, 2]);
    expect(log.slotsFor(0)).toEqual(["A", "B"]);
    expect(log.slotsFor(1)).toEqual(["B"]);
    expect(log.slotsFor(2)).toEqual([]);
    // entries() is a copy.
    (log.entries() as unknown[]).push("x");
    expect(log.entries()).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// A Page and a frame, joined

interface Lab {
  readonly host: FrameHost;
  readonly clock: ManualClock;
  readonly pageWindow: object;
  readonly frameWindow: object;
  /** Every "port" transfer the host made. */
  readonly transfers: { message: unknown; target: unknown }[];
  /** Every message the host posted on its Port, with the Fetch_Log length when it was posted. */
  readonly sent: { message: PageToFrameMessage; logLength: number }[];
  readonly root: MiniElement;
  readonly workers: ReturnType<typeof vmWorkerFactory>["workers"];
  /** Delivers a window message to the Page. */
  readonly toPage: (event: HostWindowMessage) => void;
  readonly pageListeners: () => number;
  readonly close: () => void;
}

const PAGE_ORIGIN = "https://its-alive.test";

/** The host and the real frame runtime on the other end; `announce: false` keeps the frame's ready from reaching the Page. */
function lab(options: { announce?: boolean } = {}): Lab {
  const clock = new ManualClock();
  const pageWindow = { name: "the Page window" };
  const frameWindow = { name: "the frame window" };
  const pageListeners = new Set<(event: HostWindowMessage) => void>();
  const frameListeners = new Set<(event: FrameWindowMessage) => void>();
  const transfers: { message: unknown; target: unknown }[] = [];
  const sent: { message: PageToFrameMessage; logLength: number }[] = [];
  const channels: MessageChannel[] = [];
  const factory = vmWorkerFactory();
  const root = new MiniElement("main");
  const env: FrameHostEnvironment = {
    listenWindow(listener) {
      pageListeners.add(listener);
      return () => pageListeners.delete(listener);
    },
    frameWindow: () => frameWindow,
    createChannel() {
      const channel = new MessageChannel();
      channels.push(channel);
      const port1: HostPort = {
        postMessage(message) {
          sent.push({ message, logLength: host.fetchLog.entries().length });
          channel.port1.postMessage(message);
        },
        addEventListener: (type, listener) => {
          channel.port1.addEventListener(type, listener);
        },
        start: () => {
          channel.port1.start();
        },
        close: () => {
          channel.port1.close();
        },
      };
      return { port1, port2: channel.port2 };
    },
    transferPort(target, message, port) {
      transfers.push({ message, target });
      if (target !== frameWindow) return;
      for (const listener of [...frameListeners]) listener({ source: pageWindow, origin: PAGE_ORIGIN, data: message, ports: [port as FramePort] });
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    now: () => clock.now,
  };
  const host = createFrameHost(env);

  const toPage = (event: HostWindowMessage): void => {
    for (const listener of [...pageListeners]) listener(event);
  };

  startFrameRuntime(
    {
      postToParent: (message) => {
        if (options.announce !== false) toPage({ source: frameWindow, origin: "null", data: message });
      },
      parentWindow: pageWindow,
      parentOrigin: PAGE_ORIGIN,
      listenWindow(listener) {
        frameListeners.add(listener);
        return () => frameListeners.delete(listener);
      },
      startWorker: (source, events) => factory.start(source, events),
      listenPolicyViolations: () => undefined,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      renderer: createRenderer(new MiniDocument(), root),
    },
    HARNESS_SOURCE,
  );

  return {
    host,
    clock,
    pageWindow,
    frameWindow,
    transfers,
    sent,
    root,
    workers: factory.workers,
    toPage,
    pageListeners: () => pageListeners.size,
    close: () => {
      host.dispose();
      for (const channel of channels) {
        channel.port1.close();
        channel.port2.close();
      }
    },
  };
}

let current: Lab | undefined;
afterEach(() => {
  current?.close();
  current = undefined;
});

function open(options?: { announce?: boolean }): Lab {
  current = lab(options);
  return current;
}

async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

describe("the handshake (R17.2-R17.4)", () => {
  it("transfers one Port for the frame's ready and then stops listening to window messages", async () => {
    const { host, transfers, frameWindow, pageListeners } = open();
    await host.connected;
    expect(host.isConnected()).toBe(true);
    expect(transfers).toEqual([{ message: "port", target: frameWindow }]);
    expect(pageListeners()).toBe(0);
  });

  it("ignores ready from another window or another origin, and a second ready", async () => {
    const { host, transfers, frameWindow, toPage } = open({ announce: false });
    toPage({ source: { name: "a popup" }, origin: "null", data: "ready" });
    toPage({ source: frameWindow, origin: "https://evil.example", data: "ready" });
    toPage({ source: frameWindow, origin: PAGE_ORIGIN, data: "ready" });
    toPage({ source: frameWindow, origin: "null", data: "port" });
    expect(transfers).toEqual([]);
    expect(host.isConnected()).toBe(false);
    toPage({ source: frameWindow, origin: "null", data: "ready" });
    toPage({ source: frameWindow, origin: "null", data: "ready" });
    await host.connected;
    expect(transfers).toHaveLength(1);
  });

  it("refuses to run anything before the Port is transferred", async () => {
    const { host } = open({ announce: false });
    await expect(host.execute({ mode: "setup" }, SAMPLES)).rejects.toThrow(/not connected/);
    expect(() => {
      host.init("x");
    }).toThrow(/not connected/);
  });
});

describe("Executions through the real frame runtime", () => {
  it("runs setup, on and view of a good creature; the Fetch_Log records each request before its answer (R17.5)", async () => {
    const { host, sent, workers } = open();
    await host.connected;
    host.init(fixture("good"));
    const setup = await host.execute({ mode: "setup" }, SAMPLES);
    expect(setup.status).toBe("ran");
    if (setup.status !== "ran") return;
    expect(setup.record.fetchLog).toEqual(["A", "B"]);
    expect(setup.record.faults).toEqual([]);
    expect(setup.record.view).not.toBeNull();
    expect((setup.record.view?.value as { kind: string }[])[0]).toMatchObject({ kind: "title" });
    expect(setup.state).toMatchObject({ mag: 4.2, verse: 0 });

    // Each fetchResult left the Page after its request was in the Fetch_Log, with the matching sample.
    const answers = sent.filter((entry) => entry.message.type === "fetchResult");
    expect(answers.map((entry) => [entry.logLength, entry.message.type === "fetchResult" ? entry.message.slot : ""])).toEqual([
      [1, "A"],
      [2, "B"],
    ]);
    for (const { message } of answers) {
      if (message.type === "fetchResult") expect(message.sample).toEqual(SAMPLES[message.slot]);
    }
    expect(host.fetchLog.entries().map((entry) => [entry.execId, entry.mode, entry.slot])).toEqual([
      [0, "setup", "A"],
      [0, "setup", "B"],
    ]);

    const on = await host.execute({ mode: "on", action: "aftershock", state: setup.state ?? null }, SAMPLES);
    expect(on).toMatchObject({ status: "ran", execId: 1, state: { aftershocks: 1 }, record: { fetchLog: [], faults: [] } });
    const view = await host.execute({ mode: "view", state: on.status === "ran" ? on.state : null }, SAMPLES);
    expect(view).toMatchObject({ status: "ran", execId: 2, record: { fetchLog: [] } });
    expect(workers).toHaveLength(3);
    expect(workers.every((worker) => worker.terminated())).toBe(true);
  });

  it("answers each slot with the sample passed for that Execution (swapped samples for check 3)", async () => {
    const { host } = open();
    await host.connected;
    host.init(fixture("good"));
    const swapped = { A: { features: [{ properties: { mag: 7.1, place: "elsewhere" } }] }, B: SAMPLES.B };
    const outcome = await host.execute({ mode: "setup" }, swapped);
    expect(outcome).toMatchObject({ status: "ran", state: { mag: 7.1, place: "elsewhere" } });
  });

  it("records a creature fault with no view (R18.1)", async () => {
    const { host } = open();
    await host.connected;
    host.init(fixture("net-fetch"));
    const outcome = await host.execute({ mode: "setup" }, SAMPLES);
    expect(outcome).toMatchObject({ status: "ran", state: null, record: { view: null } });
    if (outcome.status !== "ran") return;
    expect(outcome.record.faults).toEqual([{ kind: "forbidden-api", message: expect.stringMatching(/fetch/) as unknown, fn: "setup" }]);
  });

  it("gets the frame's timeout fault for a hanging creature at 10 s, before the host's own deadline", async () => {
    const { host, clock } = open();
    await host.connected;
    host.init(['const meta = { name: "W", mood: "ominous" };', "async function setup() { await new Promise(() => {}); }", "function view() { return []; }", "function on(a, s) { return s; }"].join("\n"));
    const pending = host.execute({ mode: "setup" }, SAMPLES);
    await settle();
    expect(clock.pending().sort((a, b) => a - b)).toEqual([10_000, FRAME_HOST_DEADLINE_MS]);
    clock.advance(10_000);
    const outcome = await pending;
    expect(outcome).toMatchObject({ status: "ran", record: { faults: [{ kind: "execution-timeout" }], view: null } });
    if (outcome.status === "ran") expect(outcome.record.elapsedMs).toBe(10_000);
    expect(clock.pending()).toEqual([]);
  });

  it("reports frame errors as frame-error, never as a pass", async () => {
    const { host } = open();
    await host.connected;
    const outcome = await host.execute({ mode: "setup" }, SAMPLES);
    expect(outcome).toMatchObject({ status: "frame-error", execId: 0, reason: "no-creature" });
  });

  it("runs one Execution at a time", async () => {
    const { host } = open();
    await host.connected;
    host.init(fixture("good"));
    const first = host.execute({ mode: "setup" }, SAMPLES);
    await expect(host.execute({ mode: "setup" }, SAMPLES)).rejects.toThrow(/still running/);
    expect(() => {
      host.init("x");
    }).toThrow(/still running/);
    expect(await first).toMatchObject({ status: "ran" });
  });

  it("draws blocks in the frame and passes button activations to onAction (R33.6)", async () => {
    const { host, root } = open();
    await host.connected;
    const actions: string[] = [];
    host.onAction((action) => actions.push(action));
    host.render([{ kind: "button", label: "Go", action: "go" }], {}, "cute");
    await settle();
    root.elements()[0]?.click();
    await settle();
    expect(actions).toEqual(["go"]);
  });
});

describe("messages the host does not trust", () => {
  it("ignores frame messages for another Execution, malformed messages and a wrong-mode result is a frame error", async () => {
    const clock = new ManualClock();
    const frameWindow = {};
    const listeners = new Set<(event: HostWindowMessage) => void>();
    let framePort: MessagePort | undefined;
    const fromPage: PageToFrameMessage[] = [];
    const host = createFrameHost({
      listenWindow(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      frameWindow: () => frameWindow,
      createChannel() {
        const channel = new MessageChannel();
        framePort = channel.port2;
        return { port1: channel.port1, port2: channel.port2 };
      },
      transferPort: () => undefined,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      now: () => clock.now,
    });
    for (const listener of [...listeners]) listener({ source: frameWindow, origin: "null", data: "ready" });
    await host.connected;
    const frame = framePort;
    if (frame === undefined) throw new Error("no port");
    frame.addEventListener("message", (event: MessageEvent) => {
      fromPage.push(event.data as PageToFrameMessage);
    });
    frame.start();

    const pending = host.execute({ mode: "setup" }, SAMPLES);
    await settle();
    expect(fromPage).toEqual([{ type: "exec", execId: 0, mode: "setup" }]);
    frame.postMessage({ type: "fetch", execId: 5, requestId: 0, slot: "A" });
    frame.postMessage({ type: "result", execId: 5, mode: "setup", blocks: [], state: {} });
    frame.postMessage({ type: "verdict", alive: true });
    frame.postMessage({ type: "fetch", execId: 0, requestId: 0, slot: "C" });
    frame.postMessage("ALIVE");
    await settle();
    expect(host.fetchLog.entries()).toEqual([]);
    expect(fromPage).toHaveLength(1);
    frame.postMessage({ type: "fetch", execId: 0, requestId: 3, slot: "B" });
    await settle();
    expect(fromPage[1]).toEqual({ type: "fetchResult", execId: 0, requestId: 3, slot: "B", sample: SAMPLES.B });
    frame.postMessage({ type: "result", execId: 0, mode: "view", blocks: [], state: {} });
    expect(await pending).toMatchObject({ status: "frame-error", reason: "harness-error", fetchLog: ["B"] });

    // A fault outside an Execution goes to onIdleFault, not to an Execution.
    const idle: unknown[] = [];
    host.onIdleFault((fault) => idle.push(fault));
    frame.postMessage({ type: "fault", execId: null, kind: "policy-violation", errorName: "SecurityPolicyViolation", message: "blocked", fn: null });
    await settle();
    expect(idle).toEqual([{ kind: "policy-violation", message: "blocked", fn: null }]);

    // The host's backstop for a frame that stops answering.
    const silent = host.execute({ mode: "setup" }, SAMPLES);
    clock.advance(FRAME_HOST_DEADLINE_MS);
    expect(await silent).toMatchObject({ status: "frame-error", execId: 1, reason: "unresponsive", elapsedMs: FRAME_HOST_DEADLINE_MS });

    // dispose ends a running Execution and refuses new ones.
    const cut = host.execute({ mode: "setup" }, SAMPLES);
    host.dispose();
    expect(await cut).toMatchObject({ status: "frame-error", reason: "unresponsive" });
    await expect(host.execute({ mode: "setup" }, SAMPLES)).rejects.toThrow(/disposed/);
    frame.close();
  });
});
