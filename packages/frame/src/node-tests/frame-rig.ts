// Test support: the real frame runtime wired to Node's MessageChannel, the
// vm Creature_Worker (vm-worker.ts), the real Renderer over the minimal DOM
// (mini-dom.ts) and a manual clock for the watchdog. The test plays the
// Page: it holds the other end of the Port and the parent window token.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FrameToPageMessage } from "@its-alive/shared/frame-protocol";
import { parseFrameMessage, FRAME_PORT_MESSAGE } from "@its-alive/shared/frame-protocol";
import { HARNESS_SOURCE } from "../harness.ts";
import { createRenderer } from "../renderer.ts";
import type { CreatureWorker, CreatureWorkerEvents, FrameRuntime, FrameWindowMessage, PolicyViolation } from "../runtime.ts";
import { startFrameRuntime } from "../runtime.ts";
import { MiniDocument, MiniElement } from "./mini-dom.ts";
import type { VmWorker } from "./vm-worker.ts";
import { vmWorkerFactory } from "./vm-worker.ts";

const FIXTURES = join(import.meta.dirname, "../../../../tools/phase0/fixtures");

/** A Phase 0 creature fixture's code. */
export function fixture(name: string): string {
  return readFileSync(join(FIXTURES, `${name}.creature.js`), "utf8");
}

/** Samples in the shape the fixtures read: an earthquake feed (A) and a poem (B). */
export const SAMPLES = {
  A: { features: [{ properties: { mag: 4.2, place: "10 km N of Ridgecrest" } }] },
  B: [{ title: "Ozymandias", author: "Percy Bysshe Shelley", lines: ["I met a traveller", "from an antique land,", "Who said", "Two vast", "and trunkless", "legs of stone"] }],
} as const;

/** A manual clock: timers fire only when the test advances time. */
export class ManualClock {
  now = 0;
  private next = 1;
  private readonly timers = new Map<number, { at: number; ms: number; callback: () => void }>();

  setTimer = (callback: () => void, ms: number): number => {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, ms, callback });
    return id;
  };

  clearTimer = (handle: unknown): void => {
    if (typeof handle === "number") this.timers.delete(handle);
  };

  /** Lengths of the timers still pending. */
  pending(): number[] {
    return [...this.timers.values()].map((timer) => timer.ms);
  }

  advance(ms: number): void {
    this.now += ms;
    for (const [id, timer] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at > this.now) continue;
      this.timers.delete(id);
      timer.callback();
    }
  }
}

export interface FrameRig {
  readonly runtime: FrameRuntime;
  readonly parent: object;
  readonly origin: string;
  readonly clock: ManualClock;
  readonly workers: readonly VmWorker[];
  readonly windowListeners: () => number;
  readonly sentToParent: readonly string[];
  readonly root: MiniElement;
  /** Delivers a window message to the frame. */
  windowMessage(event: Partial<FrameWindowMessage>): void;
  /** Transfers a fresh Port the way the Page does; returns the Page's end. */
  connect(): PagePort;
  violation(violation: PolicyViolation): void;
  /** Makes the next startWorker call throw. */
  failNextWorker(error: Error): void;
  /** Starts the next worker as a stand-in that only records, for tests that script the worker's side. */
  scriptNextWorker(): Promise<ScriptedWorker>;
  close(): void;
}

export interface ScriptedWorker {
  readonly source: string;
  readonly received: unknown[];
  readonly events: CreatureWorkerEvents;
  terminated(): boolean;
}

/** The Page's end of the Port, collecting validated frame messages. */
export class PagePort {
  readonly port: MessagePort;
  readonly messages: FrameToPageMessage[] = [];
  readonly malformed: unknown[] = [];
  private waiters: (() => void)[] = [];

  constructor(port: MessagePort) {
    this.port = port;
    port.addEventListener("message", (event: MessageEvent) => {
      const message = parseFrameMessage(event.data);
      if (message === undefined) this.malformed.push(event.data);
      else this.messages.push(message);
      const waiters = this.waiters;
      this.waiters = [];
      for (const wake of waiters) wake();
    });
    port.start();
  }

  send(message: unknown): void {
    this.port.postMessage(message);
  }

  /** Resolves with the `count`th message (from the start) that matches, waiting up to 3 s of real time for it. */
  async waitFor<T extends FrameToPageMessage>(predicate: (message: FrameToPageMessage) => message is T, count = 1): Promise<T> {
    const deadline = Date.now() + 3_000;
    for (;;) {
      const found = this.messages.filter(predicate);
      const match = found[count - 1];
      if (match !== undefined) return match;
      if (Date.now() > deadline) throw new Error(`no matching frame message arrived; received ${JSON.stringify(this.messages)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Lets pending port and worker deliveries happen. */
  static async settle(rounds = 20): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
  }
}

export function is<K extends FrameToPageMessage["type"]>(type: K): (message: FrameToPageMessage) => message is Extract<FrameToPageMessage, { type: K }> {
  return (message): message is Extract<FrameToPageMessage, { type: K }> => message.type === type;
}

export function startRig(harnessSource: string = HARNESS_SOURCE): FrameRig {
  const parent = { name: "the Page window" };
  const origin = "https://its-alive.test";
  const clock = new ManualClock();
  const factory = vmWorkerFactory();
  const listeners = new Set<(event: FrameWindowMessage) => void>();
  const violationListeners: ((violation: PolicyViolation) => void)[] = [];
  const sentToParent: string[] = [];
  const channels: MessageChannel[] = [];
  const document = new MiniDocument();
  const root = new MiniElement("main");
  let failNext: Error | undefined;
  let scriptNext: ((worker: ScriptedWorker) => void) | undefined;

  const runtime = startFrameRuntime(
    {
      postToParent: (message) => sentToParent.push(message),
      parentWindow: parent,
      parentOrigin: origin,
      listenWindow(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      startWorker(source, events): CreatureWorker {
        if (failNext !== undefined) {
          const error = failNext;
          failNext = undefined;
          throw error;
        }
        if (scriptNext !== undefined) {
          const resolve = scriptNext;
          scriptNext = undefined;
          let terminated = false;
          const received: unknown[] = [];
          const scripted: ScriptedWorker = { source, received, events, terminated: () => terminated };
          resolve(scripted);
          return {
            postMessage: (message) => received.push(structuredClone(message)),
            terminate: () => {
              terminated = true;
            },
          };
        }
        return factory.start(source, events);
      },
      listenPolicyViolations: (listener) => violationListeners.push(listener),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      renderer: createRenderer(document, root),
    },
    harnessSource,
  );

  const windowMessage = (event: Partial<FrameWindowMessage>): void => {
    const full: FrameWindowMessage = { source: parent, origin, data: FRAME_PORT_MESSAGE, ports: [], ...event };
    for (const listener of [...listeners]) listener(full);
  };

  return {
    runtime,
    parent,
    origin,
    clock,
    workers: factory.workers,
    windowListeners: () => listeners.size,
    sentToParent,
    root,
    windowMessage,
    connect() {
      const channel = new MessageChannel();
      channels.push(channel);
      windowMessage({ ports: [channel.port2] });
      return new PagePort(channel.port1);
    },
    violation: (violation) => {
      for (const listener of violationListeners) listener(violation);
    },
    failNextWorker: (error) => {
      failNext = error;
    },
    scriptNextWorker: () =>
      new Promise<ScriptedWorker>((resolve) => {
        scriptNext = resolve;
      }),
    close() {
      for (const channel of channels) {
        channel.port1.close();
        channel.port2.close();
      }
    },
  };
}
