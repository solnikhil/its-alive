// The Locked_Frame runtime: the code in the frame document's one inline
// script (R15.1, R16, R17, R18.2; task 19.1).
//
// What it does
// ------------
// 1. Posts "ready" to its parent once (R17.1).
// 2. Accepts exactly one MessagePort: the first window message from its
//    parent window, from the parent's origin, that says "port" and carries
//    exactly one transferred port. It then stops listening to window
//    messages; all further traffic is over that Port (R17.4).
// 3. On each `exec`, starts one fresh Creature_Worker from a Blob of the
//    build-time Harness followed by the Creature_Code from `init`, nothing
//    else (R16.1, R16.2), and sends it the Harness run request.
// 4. Relays `alive.fetch`: forwards each Harness `fetch` over the Port and
//    passes the Page's matching `fetchResult` back to the worker. It never
//    holds a sample of its own, so every read goes through the Page's
//    Fetch_Log (R17.5, R17.6).
// 5. Terminates the worker when the Execution ends (R16.7), and the
//    FRAME_WATCHDOG_MS watchdog terminates it and reports a timeout fault if
//    the Execution has not ended 10 s after the worker started (R16.5).
// 6. Reports every Content-Security-Policy violation the frame observes as a
//    fault naming the violated directive and the blocked resource type
//    (R18.2). A violation during an Execution ends that Execution.
// 7. Draws `render` messages with the Renderer; a button activation goes to
//    the Page as an `action` message (R33.6).
//
// Every message from the Page is read with parsePageMessage and every
// message from a worker with parseHarnessMessage; anything malformed is
// reported, never acted on.
//
// The runtime talks to the browser only through FrameRuntimeHost, so tests
// drive it with Node's MessageChannel and a worker double, and the entry
// (frame-entry.ts) is the only file that touches `window`, `Worker`, `Blob`
// or `document`.

import { HARNESS_LIMITS } from "@its-alive/shared";
import type { CreatureFunction, FaultKind, SampleSlot } from "@its-alive/shared";
import type { FrameErrorReason, FrameToPageMessage, PageToFrameMessage } from "@its-alive/shared/frame-protocol";
import { FRAME_PORT_MESSAGE, FRAME_PROTOCOL_LIMITS, FRAME_READY_MESSAGE, clipMessage, parsePageMessage } from "@its-alive/shared/frame-protocol";
import type { ExecutionMode, FetchResponse, RunRequest } from "@its-alive/shared/harness-protocol";
import { HARNESS_DETERMINISM, parseHarnessMessage } from "@its-alive/shared/harness-protocol";

export { FRAME_READY_MESSAGE } from "@its-alive/shared/frame-protocol";

/**
 * The Execution watchdog (R16.5): the frame terminates a Creature_Worker
 * that has not finished this long after it started. It is the shared
 * HARNESS_LIMITS value, the one the Phase 0 runner and the Verdict_Engine
 * use. Never lengthen or disable it (sandbox-rules.md); the frame-policy
 * guard hook blocks such an edit.
 */
export const FRAME_WATCHDOG_MS: number = HARNESS_LIMITS.executionTimeoutMs;

// ---------------------------------------------------------------------------
// Host interface

/** A message-carrying port: the browser's MessagePort, or Node's in tests. */
export interface FramePort {
  postMessage(message: FrameToPageMessage): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  start(): void;
}

/** The fields of a window MessageEvent the runtime reads. */
export interface FrameWindowMessage {
  readonly source: unknown;
  readonly origin: string;
  readonly data: unknown;
  readonly ports: readonly FramePort[];
}

/** One Creature_Worker: the browser's Worker, wrapped so terminate() also releases its Blob URL. */
export interface CreatureWorker {
  postMessage(message: RunRequest | FetchResponse): void;
  terminate(): void;
}

/** What the worker reports to the runtime. */
export interface CreatureWorkerEvents {
  /** A message the Harness posted (unvalidated). */
  message(data: unknown): void;
  /** The worker's `error` event: an ErrorEvent's message when the script ran and failed outside the Harness (it did not compile), "" when the engine could not load the script at all. */
  error(message: string): void;
  /** A message from the worker could not be deserialised. */
  messageError(): void;
}

/** The fields of a SecurityPolicyViolationEvent the runtime reads. */
export interface PolicyViolation {
  readonly effectiveDirective: string;
  readonly violatedDirective: string;
  readonly blockedURI: string;
}

/** Draws blocks (renderer.ts). */
export interface FrameRenderer {
  render(blocks: readonly unknown[], images: Readonly<Record<string, string>>, onAction: (action: string) => void): void;
}

export interface FrameRuntimeHost {
  /** Posts a window message to the embedding Page. */
  postToParent(message: typeof FRAME_READY_MESSAGE): void;
  /** The parent window, compared by identity with each window message's source. */
  readonly parentWindow: unknown;
  /** The origin the parent's messages carry: the frame's own URL origin, since `frame-ancestors 'self'` admits only it. */
  readonly parentOrigin: string;
  /** Subscribes to window messages; returns the unsubscribe function. */
  listenWindow(listener: (event: FrameWindowMessage) => void): () => void;
  /**
   * Starts one Creature_Worker running exactly `source` (in the browser:
   * `new Worker(URL.createObjectURL(new Blob([source])))`). Throws when the
   * engine cannot start it.
   */
  startWorker(source: string, events: CreatureWorkerEvents): CreatureWorker;
  /** Subscribes to the frame's securitypolicyviolation events. */
  listenPolicyViolations(listener: (violation: PolicyViolation) => void): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  readonly renderer: FrameRenderer;
}

export interface FrameRuntime {
  /** The Harness source embedded at build time, byte-identical to the Harness the Node runner uses. */
  readonly harnessSource: string;
  /** The Blob text for one Creature_Worker: the Harness followed by the Creature_Code, nothing else (R16.1). */
  creatureWorkerSource(creatureCode: string): string;
  /** True once the one Port has been accepted. */
  connected(): boolean;
}

// ---------------------------------------------------------------------------
// Pure parts

/** True when a window message is the Page's one Port transfer (sent by the parent, from its origin, with exactly one port). */
export function isPortTransfer(event: FrameWindowMessage, parentWindow: unknown, parentOrigin: string): boolean {
  return (
    parentWindow !== null &&
    parentWindow !== undefined &&
    event.source === parentWindow &&
    event.origin === parentOrigin &&
    event.data === FRAME_PORT_MESSAGE &&
    event.ports.length === 1
  );
}

/** The resource a CSP directive governs, as a word for the fault message (R18.2). */
const DIRECTIVE_RESOURCES: Readonly<Record<string, string>> = {
  "connect-src": "network connection",
  "script-src": "script",
  "script-src-elem": "script",
  "script-src-attr": "inline event handler",
  "worker-src": "worker",
  "child-src": "worker or frame",
  "frame-src": "frame",
  "img-src": "image",
  "media-src": "media",
  "style-src": "stylesheet",
  "style-src-elem": "stylesheet",
  "style-src-attr": "inline style",
  "font-src": "font",
  "object-src": "plugin object",
  "base-uri": "base URL",
  "form-action": "form submission",
  "frame-ancestors": "embedding",
  "default-src": "resource",
  "manifest-src": "manifest",
};

/** The blocked resource, without the full URL: the CSP keyword ("inline", "eval") or the URL's scheme and host. */
function blockedOrigin(blockedURI: string): string {
  if (blockedURI === "") return "an unnamed resource";
  const scheme = /^([a-z][a-z0-9+.-]*):(\/\/([^/?#]*))?/i.exec(blockedURI);
  if (scheme === null) return blockedURI.slice(0, 40);
  const host = scheme[3];
  return host === undefined || host === "" ? `${scheme[1] ?? ""}:` : `${scheme[1] ?? ""}://${host}`;
}

/** The fault a CSP violation becomes: the violated directive and the blocked resource type (R18.2). */
export function describePolicyViolation(violation: PolicyViolation): { readonly directive: string; readonly resourceType: string; readonly message: string } {
  const directive = violation.effectiveDirective !== "" ? violation.effectiveDirective : violation.violatedDirective.split(" ")[0] ?? "";
  const resourceType = DIRECTIVE_RESOURCES[directive] ?? "resource";
  const message = clipMessage(
    `the Locked_Frame's policy blocked a ${resourceType} (${blockedOrigin(violation.blockedURI)}): directive ${directive === "" ? "(unnamed)" : directive}`,
  );
  return { directive, resourceType, message };
}

function runRequest(exec: Extract<PageToFrameMessage, { type: "exec" }>): RunRequest {
  const base = { type: "run", seed: HARNESS_DETERMINISM.seed, frozenNow: HARNESS_DETERMINISM.frozenNow } as const;
  switch (exec.mode) {
    case "setup":
      return { ...base, mode: "setup" };
    case "on":
      return { ...base, mode: "on", action: exec.action, state: exec.state };
    case "view":
      return { ...base, mode: "view", state: exec.state };
  }
}

// ---------------------------------------------------------------------------
// The runtime

interface Execution {
  readonly execId: number;
  readonly mode: ExecutionMode;
  readonly worker: CreatureWorker;
  readonly pendingFetches: Map<number, SampleSlot>;
  timer: unknown;
}

/**
 * Starts the runtime: posts "ready" to the parent exactly once (R17.1) and
 * waits for the one Port.
 */
export function startFrameRuntime(host: FrameRuntimeHost, harnessSource: string): FrameRuntime {
  if (harnessSource === "") throw new Error("the Locked_Frame was built without the Harness source");

  let port: FramePort | undefined;
  let creatureCode: string | undefined;
  let current: Execution | undefined;

  const send = (message: FrameToPageMessage): void => {
    port?.postMessage(message);
  };

  const frameError = (execId: number | null, reason: FrameErrorReason, message: string): void => {
    send({ type: "frameError", execId, reason, message: clipMessage(message) });
  };

  /** Ends the current Execution: stops the watchdog, terminates the worker (R16.7), then reports. */
  const finish = (message: FrameToPageMessage): void => {
    const execution = current;
    if (execution === undefined) return;
    current = undefined;
    host.clearTimer(execution.timer);
    try {
      execution.worker.terminate();
    } finally {
      send(message);
    }
  };

  const fault = (execution: Execution, kind: FaultKind, errorName: string, message: string, fn: CreatureFunction | null): void => {
    finish({
      type: "fault",
      execId: execution.execId,
      kind,
      errorName: errorName.slice(0, FRAME_PROTOCOL_LIMITS.maxErrorNameChars),
      message: clipMessage(message),
      fn,
    });
  };

  const onWorkerMessage = (execution: Execution, data: unknown): void => {
    if (current !== execution) return;
    const message = parseHarnessMessage(data);
    if (message === undefined) {
      finish({ type: "frameError", execId: execution.execId, reason: "harness-error", message: "the Harness sent a malformed message" });
      return;
    }
    switch (message.type) {
      case "fetch":
        if (execution.pendingFetches.has(message.requestId)) {
          finish({ type: "frameError", execId: execution.execId, reason: "harness-error", message: "the Harness repeated a fetch request id" });
          return;
        }
        execution.pendingFetches.set(message.requestId, message.slot);
        send({ type: "fetch", execId: execution.execId, requestId: message.requestId, slot: message.slot });
        return;
      case "result":
        if (message.mode !== execution.mode) {
          finish({ type: "frameError", execId: execution.execId, reason: "harness-error", message: `the Harness answered a ${execution.mode} Execution with a ${message.mode} result` });
          return;
        }
        finish({ type: "result", execId: execution.execId, mode: message.mode, blocks: message.blocks, state: message.state });
        return;
      case "fault":
        fault(execution, message.kind, message.errorName, message.message, message.fn);
        return;
      case "harnessError":
        finish({ type: "frameError", execId: execution.execId, reason: "harness-error", message: clipMessage(`the Harness failed: ${message.message}`) });
        return;
    }
  };

  const startExecution = (exec: Extract<PageToFrameMessage, { type: "exec" }>): void => {
    if (current !== undefined) {
      frameError(exec.execId, "busy", `Execution ${String(current.execId)} is still running`);
      return;
    }
    if (creatureCode === undefined) {
      frameError(exec.execId, "no-creature", "the frame has no Creature_Code yet; send init first");
      return;
    }
    // The worker's events can only arrive after startWorker returns, when the Execution exists.
    const self: { execution?: Execution } = {};
    let worker: CreatureWorker;
    try {
      // One fresh Creature_Worker per Execution, from the Harness followed by the Creature_Code (R16.1).
      worker = host.startWorker(harnessSource + creatureCode, {
        message: (data) => {
          if (self.execution !== undefined) onWorkerMessage(self.execution, data);
        },
        error: (text) => {
          const execution = self.execution;
          if (execution === undefined || current !== execution) return;
          // An ErrorEvent with a message: the script ran and failed outside the Harness (it did not compile).
          // A bare error event: the engine could not load the Blob script at all, which is not the creature's fault.
          if (text === "") finish({ type: "frameError", execId: execution.execId, reason: "worker-unavailable", message: "this browser could not load the Creature_Worker's script" });
          else fault(execution, "thrown", "", text, null);
        },
        messageError: () => {
          const execution = self.execution;
          if (execution !== undefined && current === execution) {
            finish({ type: "frameError", execId: execution.execId, reason: "harness-error", message: "a message from the Creature_Worker could not be read" });
          }
        },
      });
    } catch (error: unknown) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      frameError(exec.execId, "worker-unavailable", `this browser could not start the Creature_Worker: ${detail}`);
      return;
    }
    const started: Execution = { execId: exec.execId, mode: exec.mode, worker, pendingFetches: new Map(), timer: undefined };
    self.execution = started;
    current = started;
    // The watchdog (R16.5): terminate and report a timeout 10 s after the worker started.
    started.timer = host.setTimer(() => {
      if (current !== started) return;
      fault(started, "execution-timeout", "", `the ${started.mode} Execution did not finish within ${FRAME_WATCHDOG_MS.toLocaleString("en-US")} ms, so the Locked_Frame stopped it`, null);
    }, FRAME_WATCHDOG_MS);
    try {
      worker.postMessage(runRequest(exec));
    } catch (error: unknown) {
      finish({ type: "frameError", execId: exec.execId, reason: "worker-unavailable", message: clipMessage(`the Creature_Worker did not accept its run request: ${String(error)}`) });
    }
  };

  const onPortMessage = (data: unknown): void => {
    const message = parsePageMessage(data);
    if (message === undefined) {
      frameError(null, "protocol", "the frame received a malformed message from the Page");
      return;
    }
    switch (message.type) {
      case "init":
        if (current !== undefined) {
          frameError(null, "busy", `init arrived while Execution ${String(current.execId)} was running`);
          return;
        }
        creatureCode = message.creatureCode;
        return;
      case "exec":
        startExecution(message);
        return;
      case "fetchResult": {
        const execution = current;
        // A late answer for an Execution that already ended, or one never asked for, is dropped.
        if (execution?.execId !== message.execId) return;
        if (execution.pendingFetches.get(message.requestId) !== message.slot) return;
        execution.pendingFetches.delete(message.requestId);
        execution.worker.postMessage({ type: "fetchResult", requestId: message.requestId, slot: message.slot, sample: message.sample });
        return;
      }
      case "render":
        host.renderer.render(message.blocks, message.images, (action) => {
          send({ type: "action", action: action.slice(0, FRAME_PROTOCOL_LIMITS.maxActionChars) });
        });
        return;
    }
  };

  host.listenPolicyViolations((violation) => {
    const { message } = describePolicyViolation(violation);
    const execution = current;
    if (execution !== undefined) {
      fault(execution, "policy-violation", "SecurityPolicyViolation", message, null);
      return;
    }
    send({ type: "fault", execId: null, kind: "policy-violation", errorName: "SecurityPolicyViolation", message, fn: null });
  });

  const stopListening = host.listenWindow((event) => {
    if (port !== undefined || !isPortTransfer(event, host.parentWindow, host.parentOrigin)) return;
    const accepted = event.ports[0];
    if (accepted === undefined) return;
    port = accepted;
    // One Port, then no more window messages (R17.4).
    stopListening();
    accepted.addEventListener("message", (portEvent) => {
      onPortMessage(portEvent.data);
    });
    accepted.start();
  });

  const runtime: FrameRuntime = Object.freeze({
    harnessSource,
    creatureWorkerSource: (code: string) => harnessSource + code,
    connected: () => port !== undefined,
  });
  host.postToParent(FRAME_READY_MESSAGE);
  return runtime;
}
