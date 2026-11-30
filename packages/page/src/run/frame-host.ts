// The Page's frame host (R12.5, R15.2, R15.6, R17; tasks 14.2 and 19.3).
//
// The embed
// ---------
// The embed is exactly `<iframe sandbox="allow-scripts"
// referrerpolicy="no-referrer" src="/frame">`. The attribute values are
// written as literals, not through constants, so scripts/check-csp-hashes.ts
// (run by `npm run build`) can read them from the source and fail the build
// on any extra sandbox token or permission-granting attribute (R15.7), and
// the frame-policy guard hook can block such an edit before it is written.
// Never add a sandbox token or another attribute that grants a permission
// (sandbox-rules.md). `ref` grants nothing; it hands the element to the host.
//
// The host
// --------
// createFrameHost waits for the frame's one "ready" window message and
// accepts it only when its source is the iframe's own contentWindow and its
// origin is "null" (isFrameReady, R17.2). It then transfers exactly one
// MessagePort and stops listening to window messages, so a second "ready",
// a message from another window or origin, and anything after the transfer
// are ignored (R17.3, R17.4). From then on everything travels over the Port
// as data (@its-alive/shared/frame-protocol), and every frame message is
// validated with parseFrameMessage.
//
// The host is what the Verdict_Engine drives:
//
//   init(creatureCode)       the Creature_Code of the current Attempt
//   execute(request, samples) one Execution (setup, on or view); resolves
//                            with a FrameExecution shaped like the Phase 0
//                            runner's SandboxExecution: "ran" with the
//                            ExecutionRecord (Fetch_Log, faults, elapsed
//                            time, view) and the state, or "frame-error"
//                            when the frame, not the creature, could not run
//                            it
//   render(blocks, images)   draw Block_Checker-approved blocks with the
//                            data: URLs from frame-host-media.ts
//   onAction(listener)       a rendered button was activated (R33.6)
//   fetchLog                 the Page's own Fetch_Log
//
// When the creature calls alive.fetch, the frame forwards a `fetch`; the host
// records it in the Fetch_Log first and only then answers with the matching
// Trimmed_Sample from the samples the caller passed for that Execution
// (R17.5). The frame holds no sample of its own (R17.6). The host trusts no
// verdict or claim from the frame: the record it builds holds only what the
// host saw (sandbox-rules.md).
//
// The frame's 10 s watchdog ends a hanging Execution (R16.5). The host keeps
// a backstop of its own, FRAME_HOST_DEADLINE_MS, for a frame that stops
// answering altogether; it never replaces or lengthens the frame's watchdog.

import { createElement, type ReactElement, type Ref } from "react";
import type { CreatureFunction, ExecutionFault, ExecutionRecord, JsonValue, SampleSlot } from "@its-alive/shared";
import { HARNESS_LIMITS } from "@its-alive/shared";
import type { ExecMessage, FrameErrorReason, FrameFaultMessage, FrameToPageMessage, PageToFrameMessage } from "@its-alive/shared/frame-protocol";
import { FRAME_MESSAGE_ORIGIN, FRAME_PORT_MESSAGE, FRAME_READY_MESSAGE, parseFrameMessage } from "@its-alive/shared/frame-protocol";
import { FRAME_PATH } from "@its-alive/frame/policy";

// ---------------------------------------------------------------------------
// The embed

export interface LockedFrameProps {
  /** Accessible name of the frame. */
  readonly title: string;
  /** Receives the iframe element, for createFrameHost. */
  readonly frameRef?: Ref<HTMLIFrameElement>;
}

/** The Locked_Frame embed. The document at FRAME_PATH is identical for every creature (R15.1). */
export function LockedFrame({ title, frameRef }: LockedFrameProps): ReactElement {
  return createElement("iframe", {
    sandbox: "allow-scripts",
    referrerPolicy: "no-referrer",
    src: FRAME_PATH,
    title,
    ref: frameRef,
  });
}

// ---------------------------------------------------------------------------
// The handshake predicate

/** The fields of a window MessageEvent the host reads. */
export interface HostWindowMessage {
  readonly source: unknown;
  readonly origin: string;
  readonly data: unknown;
}

/**
 * True only for the frame's "ready": sent by the iframe's own window
 * (compared by identity) from the opaque origin "null" (R17.2). Everything
 * else is ignored (R17.3).
 */
export function isFrameReady(event: HostWindowMessage, frameWindow: unknown): boolean {
  return frameWindow !== null && frameWindow !== undefined && event.source === frameWindow && event.origin === FRAME_MESSAGE_ORIGIN && event.data === FRAME_READY_MESSAGE;
}

// ---------------------------------------------------------------------------
// The Fetch_Log

/** One alive.fetch request the frame forwarded, recorded before it was answered (R17.5). */
export interface FetchLogEntry {
  /** Position in the log, from 0. */
  readonly seq: number;
  readonly execId: number;
  readonly mode: ExecMessage["mode"];
  readonly requestId: number;
  readonly slot: SampleSlot;
}

/** The Page's own record of every sample read. Append-only. */
export class FetchLog {
  private readonly log: FetchLogEntry[] = [];

  /** Records one request and returns its entry. Call before answering it. */
  record(execId: number, mode: ExecMessage["mode"], requestId: number, slot: SampleSlot): FetchLogEntry {
    const entry: FetchLogEntry = Object.freeze({ seq: this.log.length, execId, mode, requestId, slot });
    this.log.push(entry);
    return entry;
  }

  /** Every entry, in the order the requests arrived. */
  entries(): readonly FetchLogEntry[] {
    return [...this.log];
  }

  /** The slots one Execution asked for, in order: the ExecutionRecord's fetchLog. */
  slotsFor(execId: number): SampleSlot[] {
    return this.log.filter((entry) => entry.execId === execId).map((entry) => entry.slot);
  }
}

// ---------------------------------------------------------------------------
// Executions

/** One Execution to run: setup, or on with an action and state, or view with state. */
export type ExecuteRequest =
  | { readonly mode: "setup" }
  | { readonly mode: "on"; readonly action: string; readonly state: JsonValue }
  | { readonly mode: "view"; readonly state: JsonValue };

/** The Trimmed_Samples one Execution may read, keyed by slot. */
export type ExecutionSamples = Readonly<Record<SampleSlot, JsonValue>>;

/** Why the frame could not run an Execution; "unresponsive" is the host's own backstop. */
export type FrameHostErrorReason = FrameErrorReason | "unresponsive";

/**
 * The outcome of one Execution, shaped like the Phase 0 runner's
 * SandboxExecution so the Verdict_Engine reads both the same way.
 */
export type FrameExecution =
  | {
      readonly status: "ran";
      readonly execId: number;
      readonly record: ExecutionRecord;
      /** The state view was called with, for a result; null after a fault. Feed it to the next on Execution. */
      readonly state: JsonValue | null;
    }
  | {
      readonly status: "frame-error";
      readonly execId: number;
      /** Never the creature's fault, and never a pass. */
      readonly reason: FrameHostErrorReason;
      readonly message: string;
      readonly fetchLog: readonly SampleSlot[];
      readonly elapsedMs: number;
    };

/**
 * The host's backstop for a frame that stops answering: the frame's own
 * watchdog (HARNESS_LIMITS.executionTimeoutMs) plus time for its timeout
 * fault to arrive. It never stops a Creature_Worker; the frame's watchdog
 * does that.
 */
export const FRAME_HOST_DEADLINE_MS: number = HARNESS_LIMITS.executionTimeoutMs + 2_000;

// ---------------------------------------------------------------------------
// The host

/** A message port: the browser's MessagePort, or Node's in tests. */
export interface HostPort {
  postMessage(message: PageToFrameMessage): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  start(): void;
  close(): void;
}

export interface FrameHostEnvironment {
  /** Subscribes to the Page window's messages; returns the unsubscribe function. */
  listenWindow(listener: (event: HostWindowMessage) => void): () => void;
  /** The iframe's contentWindow now, or null before it exists. */
  frameWindow(): unknown;
  /** A new MessageChannel. */
  createChannel(): { readonly port1: HostPort; readonly port2: unknown };
  /** Posts the one "port" message to the frame window, transferring `port`. */
  transferPort(frameWindow: unknown, message: typeof FRAME_PORT_MESSAGE, port: unknown): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Milliseconds from a monotonic clock. */
  now(): number;
}

export interface FrameHost {
  /** Resolves once the Port has been transferred. */
  readonly connected: Promise<void>;
  isConnected(): boolean;
  /** Sends the Creature_Code of the current Attempt. */
  init(creatureCode: string): void;
  /** Runs one Execution. Only one runs at a time; a second call before the first ends rejects. */
  execute(request: ExecuteRequest, samples: ExecutionSamples): Promise<FrameExecution>;
  /** Draws blocks; `images` maps an image Block's src to its scaled data: URL. */
  render(blocks: readonly unknown[], images: Readonly<Record<string, string>>): void;
  /** Subscribes to button activations; returns the unsubscribe function. */
  onAction(listener: (action: string) => void): () => void;
  /** Subscribes to faults the frame reports while no Execution runs (a CSP violation, R18.2). */
  onIdleFault(listener: (fault: ExecutionFault) => void): () => void;
  readonly fetchLog: FetchLog;
  /** Stops listening and closes the Port; a running Execution ends as frame-error "unresponsive". */
  dispose(): void;
}

interface Running {
  readonly execId: number;
  readonly mode: ExecMessage["mode"];
  readonly samples: ExecutionSamples;
  readonly startedAt: number;
  readonly resolve: (outcome: FrameExecution) => void;
  timer: unknown;
}

function faultOf(message: FrameFaultMessage): ExecutionFault {
  const fn: CreatureFunction | null = message.fn;
  return { kind: message.kind, message: message.message, fn };
}

export function createFrameHost(env: FrameHostEnvironment): FrameHost {
  const fetchLog = new FetchLog();
  const actionListeners = new Set<(action: string) => void>();
  const idleFaultListeners = new Set<(fault: ExecutionFault) => void>();
  let port: HostPort | undefined;
  let disposed = false;
  let nextExecId = 0;
  let running: Running | undefined;
  let markConnected: () => void = () => undefined;
  const connected = new Promise<void>((resolve) => {
    markConnected = resolve;
  });

  const settle = (execution: Running, outcome: FrameExecution): void => {
    if (running !== execution) return;
    running = undefined;
    env.clearTimer(execution.timer);
    execution.resolve(outcome);
  };

  const frameError = (execution: Running, reason: FrameHostErrorReason, message: string): void => {
    settle(execution, {
      status: "frame-error",
      execId: execution.execId,
      reason,
      message,
      fetchLog: fetchLog.slotsFor(execution.execId),
      elapsedMs: env.now() - execution.startedAt,
    });
  };

  const onFrameMessage = (message: FrameToPageMessage): void => {
    switch (message.type) {
      case "fetch": {
        const execution = running;
        if (execution?.execId !== message.execId) return;
        // Logged first, answered second (R17.5).
        fetchLog.record(execution.execId, execution.mode, message.requestId, message.slot);
        port?.postMessage({ type: "fetchResult", execId: execution.execId, requestId: message.requestId, slot: message.slot, sample: execution.samples[message.slot] });
        return;
      }
      case "result": {
        const execution = running;
        if (execution?.execId !== message.execId) return;
        if (message.mode !== execution.mode) {
          frameError(execution, "harness-error", `the frame answered a ${execution.mode} Execution with a ${message.mode} result`);
          return;
        }
        settle(execution, {
          status: "ran",
          execId: execution.execId,
          record: { fetchLog: fetchLog.slotsFor(execution.execId), faults: [], elapsedMs: env.now() - execution.startedAt, view: { value: message.blocks } },
          state: message.state,
        });
        return;
      }
      case "fault": {
        if (message.execId === null) {
          for (const listener of [...idleFaultListeners]) listener(faultOf(message));
          return;
        }
        const execution = running;
        if (execution?.execId !== message.execId) return;
        settle(execution, {
          status: "ran",
          execId: execution.execId,
          record: { fetchLog: fetchLog.slotsFor(execution.execId), faults: [faultOf(message)], elapsedMs: env.now() - execution.startedAt, view: null },
          state: null,
        });
        return;
      }
      case "frameError": {
        const execution = running;
        if (execution?.execId !== message.execId) return;
        frameError(execution, message.reason, message.message);
        return;
      }
      case "action":
        for (const listener of [...actionListeners]) listener(message.action);
        return;
    }
  };

  const stopListening = env.listenWindow((event) => {
    if (port !== undefined || disposed || !isFrameReady(event, env.frameWindow())) return;
    // The one accepted "ready": transfer one Port, then ignore every window message (R17.2-R17.4).
    stopListening();
    const channel = env.createChannel();
    port = channel.port1;
    port.addEventListener("message", (portEvent) => {
      const message = parseFrameMessage(portEvent.data);
      if (message !== undefined) onFrameMessage(message);
    });
    port.start();
    env.transferPort(env.frameWindow(), FRAME_PORT_MESSAGE, channel.port2);
    markConnected();
  });

  const send = (message: PageToFrameMessage): void => {
    if (port === undefined) throw new Error("the Locked_Frame is not connected yet; wait for `connected`");
    port.postMessage(message);
  };

  return {
    connected,
    isConnected: () => port !== undefined && !disposed,
    fetchLog,
    init(creatureCode) {
      if (running !== undefined) throw new Error(`Execution ${String(running.execId)} is still running`);
      send({ type: "init", creatureCode });
    },
    execute(request, samples) {
      if (disposed) return Promise.reject(new Error("the frame host was disposed"));
      if (port === undefined) return Promise.reject(new Error("the Locked_Frame is not connected yet; wait for `connected`"));
      if (running !== undefined) return Promise.reject(new Error(`Execution ${String(running.execId)} is still running`));
      const execId = nextExecId++;
      const exec: ExecMessage = request.mode === "setup" ? { type: "exec", execId, mode: "setup" } : { type: "exec", execId, ...request };
      return new Promise<FrameExecution>((resolve) => {
        const execution: Running = { execId, mode: request.mode, samples, startedAt: env.now(), resolve, timer: undefined };
        running = execution;
        execution.timer = env.setTimer(() => {
          frameError(execution, "unresponsive", `the Locked_Frame did not end the ${request.mode} Execution within ${FRAME_HOST_DEADLINE_MS.toLocaleString("en-US")} ms`);
        }, FRAME_HOST_DEADLINE_MS);
        send(exec);
      });
    },
    render(blocks, images) {
      send({ type: "render", blocks, images });
    },
    onAction(listener) {
      actionListeners.add(listener);
      return () => actionListeners.delete(listener);
    },
    onIdleFault(listener) {
      idleFaultListeners.add(listener);
      return () => idleFaultListeners.delete(listener);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopListening();
      if (running !== undefined) frameError(running, "unresponsive", "the frame host was disposed during the Execution");
      port?.close();
    },
  };
}

// ---------------------------------------------------------------------------
// The browser environment

/**
 * The host environment for a real Page: the Page window's messages, the
 * iframe's contentWindow, MessageChannel, and one postMessage to the frame
 * with target origin "*" (the frame's origin is opaque, so no other target
 * matches) that transfers the Port.
 */
export function browserFrameHostEnvironment(pageWindow: Window, iframe: () => HTMLIFrameElement | null): FrameHostEnvironment {
  return {
    listenWindow(listener) {
      const handler = (event: MessageEvent): void => {
        listener({ source: event.source, origin: event.origin, data: event.data });
      };
      pageWindow.addEventListener("message", handler);
      return () => {
        pageWindow.removeEventListener("message", handler);
      };
    },
    frameWindow: () => iframe()?.contentWindow ?? null,
    createChannel() {
      const channel = new MessageChannel();
      return { port1: channel.port1, port2: channel.port2 };
    },
    transferPort(frameWindow, message, transferred) {
      (frameWindow as Window).postMessage(message, "*", [transferred as MessagePort]);
    },
    setTimer: (callback, ms) => pageWindow.setTimeout(callback, ms),
    clearTimer(handle) {
      if (typeof handle === "number") pageWindow.clearTimeout(handle);
    },
    now: () => pageWindow.performance.now(),
  };
}
