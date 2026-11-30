// Bundle entry for the Locked_Frame's inline script (scripts/build-frame.ts).
//
// __ITS_ALIVE_HARNESS_SOURCE__ is replaced at build time by the Harness
// source as a string literal: the exact HARNESS_SOURCE string Node builds
// from packages/frame/src/harness.ts, which is the string the Harness tests
// evaluate and the Phase 0 runner uses. The frame never serialises the
// Harness itself, so the bundler's output cannot change what runs in a
// Creature_Worker.
//
// This is the only frame file that touches `window`, `document`, `Worker`,
// `Blob` and `URL`: it adapts them to FrameRuntimeHost (runtime.ts).

import type { CreatureWorker, FrameRuntimeHost } from "./runtime.ts";
import { startFrameRuntime } from "./runtime.ts";
import { createRenderer } from "./renderer.ts";

declare const __ITS_ALIVE_HARNESS_SOURCE__: string;

const root = document.createElement("main");
root.setAttribute("class", "creature");
document.body.append(root);

const host: FrameRuntimeHost = {
  postToParent(message) {
    // The frame's origin is opaque ("null") and its parent is the Page; the
    // message is a fixed word with no data, and the Page checks the source
    // window and the "null" origin before it answers (R17.2).
    window.parent.postMessage(message, "*");
  },
  parentWindow: window.parent === window ? null : window.parent,
  // `frame-ancestors 'self'` admits only a parent on the frame's own URL
  // origin, so the Page's messages carry that origin.
  parentOrigin: new URL(window.location.href).origin,
  listenWindow(listener) {
    const handler = (event: MessageEvent): void => {
      listener({ source: event.source, origin: event.origin, data: event.data, ports: event.ports });
    };
    window.addEventListener("message", handler);
    return () => {
      window.removeEventListener("message", handler);
    };
  },
  startWorker(source, events): CreatureWorker {
    // R16.1: new Worker(URL.createObjectURL(new Blob([harnessSource + creatureCode]))).
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    let worker: Worker;
    try {
      worker = new Worker(url);
    } catch (error: unknown) {
      URL.revokeObjectURL(url);
      throw error;
    }
    worker.addEventListener("message", (event: MessageEvent) => {
      events.message(event.data);
    });
    worker.addEventListener("error", (event: Event) => {
      event.preventDefault();
      events.error(event instanceof ErrorEvent && typeof event.message === "string" ? event.message : "");
    });
    worker.addEventListener("messageerror", () => {
      events.messageError();
    });
    return {
      postMessage(message) {
        worker.postMessage(message);
      },
      terminate() {
        worker.terminate();
        URL.revokeObjectURL(url);
      },
    };
  },
  listenPolicyViolations(listener) {
    document.addEventListener("securitypolicyviolation", (event: SecurityPolicyViolationEvent) => {
      listener({ effectiveDirective: event.effectiveDirective, violatedDirective: event.violatedDirective, blockedURI: event.blockedURI });
    });
  },
  setTimer: (callback, ms) => window.setTimeout(callback, ms),
  clearTimer(handle) {
    if (typeof handle === "number") window.clearTimeout(handle);
  },
  renderer: createRenderer(document, root),
};

startFrameRuntime(host, __ITS_ALIVE_HARNESS_SOURCE__);
