// Test support: the Page's real frame host (run/frame-host.ts) joined to the
// real frame runtime (packages/frame/src/runtime.ts) with the real Harness in
// a vm Creature_Worker and the real Renderer over the minimal DOM, by Node's
// MessageChannel. It is the in-process ExecutionDriver the Verdict_Engine,
// replay, player and run-session tests drive: every Execution goes through
// the real handshake, Port protocol, Fetch_Log, watchdog and Harness; only
// the browser (the iframe, the Blob worker thread) is simulated.
//
// One ManualClock drives the frame's watchdog and the host's clock, so an
// Execution's elapsed time is 0 unless a test advances it. Synchronous
// infinite loops cannot be stopped in a vm context (vm-worker.ts); tests use
// creatures that wait forever and advance the clock instead.
//
// Never imported by shipped code.

import type { FramePort, FrameWindowMessage } from "@its-alive/frame";
import { HARNESS_SOURCE, createRenderer, startFrameRuntime } from "@its-alive/frame";
import { ManualClock } from "../../../frame/src/node-tests/frame-rig.ts";
import { MiniDocument, MiniElement } from "../../../frame/src/node-tests/mini-dom.ts";
import type { VmWorker } from "../../../frame/src/node-tests/vm-worker.ts";
import { vmWorkerFactory } from "../../../frame/src/node-tests/vm-worker.ts";
import type { FrameHost, FrameHostEnvironment, HostWindowMessage } from "../run/frame-host.ts";
import { createFrameHost } from "../run/frame-host.ts";

export { ManualClock };

export interface InProcessFrame {
  readonly host: FrameHost;
  readonly clock: ManualClock;
  /** The frame document's root, as the Renderer drew it. */
  readonly root: MiniElement;
  /** Every Creature_Worker started, in order. */
  readonly workers: readonly VmWorker[];
  /** Ends the host and closes every channel. */
  close(): void;
}

const PAGE_ORIGIN = "https://its-alive.test";

/**
 * Test-only perturbation of the frame: rewrites each message the frame
 * posts to a Creature_Worker (the Harness's `run` request carries the seed
 * and frozen instant, R16.6). `workerIndex` counts Creature_Workers from 0.
 * Used to show what check 6 and replay catch when a frame does not keep the
 * clock and randomness fixed between Executions; the checks themselves are
 * untouched.
 */
export type WorkerMessageRewrite = (message: unknown, workerIndex: number) => unknown;

export interface InProcessFrameOptions {
  readonly rewriteWorkerMessage?: WorkerMessageRewrite;
}

/** A connected frame host over the real frame runtime and Harness. */
export async function openInProcessFrame(options: InProcessFrameOptions = {}): Promise<InProcessFrame> {
  const frame = prepareInProcessFrame(options);
  const host = frame.createHost();
  frame.load();
  await host.connected;
  return {
    host,
    clock: frame.clock,
    root: frame.root,
    workers: frame.workers,
    close: () => {
      frame.close();
    },
  };
}

/**
 * An in-process frame that has not loaded yet: hosts are created first (as
 * the run screen does), and the frame runtime starts, posting its one
 * "ready" at once, only when `load` is called. Used to deliver "ready" as
 * early as a browser could.
 */
export interface UnloadedInProcessFrame {
  readonly clock: ManualClock;
  readonly root: MiniElement;
  readonly workers: readonly VmWorker[];
  /**
   * A real frame host over this frame. With `iframe`, the frame's window is
   * there only while `iframe()` returns an element, as an iframe's
   * contentWindow is.
   */
  createHost(iframe?: () => unknown): FrameHost;
  /** Starts the frame runtime: it posts "ready" now, to whatever listens now. */
  load(): void;
  /** Ends every host and closes every channel. */
  close(): void;
}

export function prepareInProcessFrame(options: InProcessFrameOptions = {}): UnloadedInProcessFrame {
  const clock = new ManualClock();
  const pageWindow = { name: "the Page window" };
  const frameWindow = { name: "the frame window" };
  const pageListeners = new Set<(event: HostWindowMessage) => void>();
  const frameListeners = new Set<(event: FrameWindowMessage) => void>();
  const channels: MessageChannel[] = [];
  const factory = vmWorkerFactory();
  const root = new MiniElement("main");
  let started = 0;

  const hosts: FrameHost[] = [];
  const envFor = (iframe?: () => unknown): FrameHostEnvironment => ({
    listenWindow(listener) {
      pageListeners.add(listener);
      return () => pageListeners.delete(listener);
    },
    frameWindow: () => (iframe === undefined || (iframe() ?? null) !== null ? frameWindow : null),
    createChannel() {
      const channel = new MessageChannel();
      channels.push(channel);
      return {
        port1: {
          postMessage: (message) => {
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
        },
        port2: channel.port2,
      };
    },
    transferPort(target, message, port) {
      if (target !== frameWindow) return;
      for (const listener of [...frameListeners]) listener({ source: pageWindow, origin: PAGE_ORIGIN, data: message, ports: [port as FramePort] });
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    now: () => clock.now,
  });

  const load = (): void => {
    startFrameRuntime(
      {
        postToParent: (message) => {
          for (const listener of [...pageListeners]) listener({ source: frameWindow, origin: "null", data: message });
        },
        parentWindow: pageWindow,
        parentOrigin: PAGE_ORIGIN,
        listenWindow(listener) {
          frameListeners.add(listener);
          return () => frameListeners.delete(listener);
        },
        startWorker: (source, events) => {
          const index = started++;
          const worker = factory.start(source, events);
          const rewrite = options.rewriteWorkerMessage;
          if (rewrite === undefined) return worker;
          return {
            postMessage: (message) => {
              worker.postMessage(rewrite(message, index) as typeof message);
            },
            terminate: () => {
              worker.terminate();
            },
          };
        },
        listenPolicyViolations: () => undefined,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        renderer: createRenderer(new MiniDocument(), root),
      },
      HARNESS_SOURCE,
    );
  };

  return {
    clock,
    root,
    workers: factory.workers,
    createHost(iframe) {
      const host = createFrameHost(envFor(iframe));
      hosts.push(host);
      return host;
    },
    load,
    close() {
      for (const host of hosts) host.dispose();
      for (const channel of channels) {
        channel.port1.close();
        channel.port2.close();
      }
    },
  };
}

/** Lets pending Port and worker deliveries happen. */
export async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}
