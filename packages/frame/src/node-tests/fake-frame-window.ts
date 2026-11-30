// Test support: runs the built Locked_Frame script (the bytes the frame
// document carries, whose hash the Frame_Policy pins) in a Node `vm` context
// that provides the browser globals the frame entry (frame-entry.ts) uses:
// `window`, `document`, `URL`, `Blob`, `Worker` and `ErrorEvent`.
//
// Nothing here stands in for frame logic. The globals are thin recording
// adapters: `Worker` runs the Blob's text in a vm Creature_Worker
// (vm-worker.ts, the real Harness followed by the creature code), `document`
// is the minimal DOM (mini-dom.ts), and window messages and timers are
// delivered by the test. So a test drives the real bundled runtime, Harness
// and Renderer, and sees exactly what the frame asks of the browser.

import vm from "node:vm";
import type { CreatureWorkerEvents } from "../runtime.ts";
import type { MiniElement } from "./mini-dom.ts";
import { MiniDocument } from "./mini-dom.ts";
import type { VmWorker } from "./vm-worker.ts";
import { vmWorkerFactory } from "./vm-worker.ts";

export const FAKE_FRAME_URL = "https://its-alive.test/frame";
export const FAKE_PAGE_ORIGIN = "https://its-alive.test";

export interface WindowEventShape {
  readonly source: unknown;
  readonly origin: string;
  readonly data: unknown;
  readonly ports: readonly unknown[];
}

export interface RecordedWorker {
  readonly url: string;
  readonly vm: VmWorker;
  terminated: boolean;
}

export interface FakeTimer {
  readonly ms: number;
  readonly callback: () => void;
  cleared: boolean;
}

export interface FakeFrameWindow {
  /** The parent window object the frame posts to. */
  readonly parent: object;
  /** Every `window.parent.postMessage` call, as [message, targetOrigin]. */
  readonly posted: unknown[][];
  /** Listener counts by event type, on window and on document. */
  readonly windowListeners: Map<string, number>;
  readonly documentListeners: Map<string, number>;
  /** Children appended to document.body. */
  readonly body: MiniElement[];
  readonly document: MiniDocument;
  /** Blobs built, with their parts and options. */
  readonly blobs: { parts: unknown[]; options: unknown }[];
  /** Object URLs created and revoked. */
  readonly objectUrls: { created: string[]; revoked: string[] };
  readonly workers: RecordedWorker[];
  readonly timers: FakeTimer[];
  /** Runs the frame script in the context. */
  run(script: string): void;
  /** Dispatches a window message to the frame's listeners. */
  windowMessage(event: Partial<WindowEventShape>): void;
  /** Dispatches a securitypolicyviolation event on the frame's document. */
  policyViolation(event: { effectiveDirective: string; violatedDirective: string; blockedURI: string }): void;
}

export function fakeFrameWindow(): FakeFrameWindow {
  const posted: unknown[][] = [];
  const windowHandlers = new Map<string, Set<(event: unknown) => void>>();
  const documentHandlers = new Map<string, Set<(event: unknown) => void>>();
  const windowListeners = new Map<string, number>();
  const documentListeners = new Map<string, number>();
  const body: MiniElement[] = [];
  const document = new MiniDocument();
  const blobs: { parts: unknown[]; options: unknown }[] = [];
  const blobByUrl = new Map<string, string>();
  const objectUrls = { created: [] as string[], revoked: [] as string[] };
  const workers: RecordedWorker[] = [];
  const timers: FakeTimer[] = [];
  const factory = vmWorkerFactory();

  const count = (counts: Map<string, number>, handlers: Map<string, Set<(event: unknown) => void>>): void => {
    for (const [type, set] of handlers) counts.set(type, set.size);
  };
  const listen = (handlers: Map<string, Set<(event: unknown) => void>>, counts: Map<string, number>) => ({
    add: (type: string, handler: (event: unknown) => void): void => {
      const set = handlers.get(type) ?? new Set();
      set.add(handler);
      handlers.set(type, set);
      count(counts, handlers);
    },
    remove: (type: string, handler: (event: unknown) => void): void => {
      handlers.get(type)?.delete(handler);
      count(counts, handlers);
    },
  });
  const onWindow = listen(windowHandlers, windowListeners);
  const onDocument = listen(documentHandlers, documentListeners);

  class FakeBlob {
    readonly text: string;
    constructor(parts: unknown[], options?: unknown) {
      blobs.push({ parts, options });
      this.text = parts.map(String).join("");
    }
  }

  class FakeUrl extends URL {
    static override createObjectURL(blob: unknown): string {
      const url = `blob:${FAKE_PAGE_ORIGIN}/${String(objectUrls.created.length)}`;
      objectUrls.created.push(url);
      const text = (blob as { text?: unknown }).text;
      if (typeof text !== "string") throw new TypeError("createObjectURL takes a Blob");
      blobByUrl.set(url, text);
      return url;
    }
    static override revokeObjectURL(url: string): void {
      objectUrls.revoked.push(url);
      blobByUrl.delete(url);
    }
  }

  class FakeEvent {
    readonly type: string;
    defaultPrevented = false;
    constructor(type: string) {
      this.type = type;
    }
    preventDefault(): void {
      this.defaultPrevented = true;
    }
  }

  class FakeErrorEvent extends FakeEvent {
    readonly message: string;
    constructor(message: string) {
      super("error");
      this.message = message;
    }
  }

  class FakeWorker {
    private readonly handlers = new Map<string, ((event: unknown) => void)[]>();
    private readonly record: RecordedWorker;
    constructor(url: string) {
      const source = blobByUrl.get(url);
      if (source === undefined) throw new TypeError(`no Blob behind ${url}`);
      const dispatch = (type: string, event: unknown): void => {
        for (const handler of this.handlers.get(type) ?? []) handler(event);
      };
      const events: CreatureWorkerEvents = {
        message: (data) => {
          // As with the Port, a worker message arrives in the frame's realm.
          dispatch("message", { data: contextParse(JSON.stringify(data)) });
        },
        error: (message) => {
          // A bare error event (the script could not load) is not an ErrorEvent.
          dispatch("error", message === "" ? new FakeEvent("error") : new FakeErrorEvent(message));
        },
        messageError: () => {
          dispatch("messageerror", {});
        },
      };
      this.record = { url, vm: factory.start(source, events), terminated: false };
      workers.push(this.record);
    }
    addEventListener(type: string, handler: (event: unknown) => void): void {
      const list = this.handlers.get(type) ?? [];
      list.push(handler);
      this.handlers.set(type, list);
    }
    postMessage(message: unknown): void {
      this.record.vm.postMessage(message as Parameters<VmWorker["postMessage"]>[0]);
    }
    terminate(): void {
      this.record.terminated = true;
      this.record.vm.terminate();
    }
  }

  const window = {
    parent: { postMessage: (...args: unknown[]) => posted.push(args) },
    location: { href: FAKE_FRAME_URL },
    addEventListener: onWindow.add,
    removeEventListener: onWindow.remove,
    setTimeout(callback: () => void, ms: number): number {
      timers.push({ ms, callback, cleared: false });
      return timers.length;
    },
    clearTimeout(handle: number): void {
      const timer = timers[handle - 1];
      if (timer !== undefined) timer.cleared = true;
    },
  };
  const frameDocument = {
    createElement: (tag: string) => document.createElement(tag as Parameters<MiniDocument["createElement"]>[0]),
    body: {
      append: (...nodes: MiniElement[]) => body.push(...nodes),
    },
    addEventListener: onDocument.add,
  };

  const context = vm.createContext({ window, document: frameDocument, URL: FakeUrl, Blob: FakeBlob, Worker: FakeWorker, ErrorEvent: FakeErrorEvent });
  const contextParse = vm.runInContext("JSON.parse", context) as (text: string) => unknown;

  /**
   * A browser deserialises a Port message into the receiving realm, so the
   * frame's validators see the frame's own Object.prototype. Node's
   * MessagePort deserialises into this test's realm, so each transferred
   * port is wrapped to re-create message data inside the context.
   */
  const intoContext = (port: unknown): unknown => {
    if (!(port instanceof MessagePort)) return port;
    return {
      postMessage: (message: unknown) => {
        port.postMessage(message);
      },
      addEventListener: (type: string, listener: (event: { data: unknown }) => void) => {
        port.addEventListener(type as "message", (event: MessageEvent) => {
          listener({ data: contextParse(JSON.stringify(event.data)) });
        });
      },
      start: () => {
        port.start();
      },
    };
  };

  return {
    parent: window.parent,
    posted,
    windowListeners,
    documentListeners,
    body,
    document,
    blobs,
    objectUrls,
    workers,
    timers,
    run(script) {
      vm.runInContext(script, context, { filename: "frame.html#script" });
    },
    windowMessage(event) {
      const full: WindowEventShape = { source: window.parent, origin: FAKE_PAGE_ORIGIN, data: "port", ports: [], ...event };
      const delivered: WindowEventShape = { ...full, ports: full.ports.map(intoContext) };
      for (const handler of [...(windowHandlers.get("message") ?? [])]) handler(delivered);
    },
    policyViolation(event) {
      for (const handler of [...(documentHandlers.get("securitypolicyviolation") ?? [])]) handler(event);
    },
  };
}
