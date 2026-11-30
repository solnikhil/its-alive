// Test support: a Creature_Worker stand-in that runs the real Blob text (the
// real HARNESS_SOURCE followed by the creature code) in a fresh Node `vm`
// context shaped like a browser dedicated worker's global: `postMessage`,
// `addEventListener("message")` and `setTimeout`, which the Harness captures
// and then stubs. So tests run the real frame runtime against the real
// Harness; only the thread is simulated.
//
// Messages cross like structured clone: into the context through the
// context's own JSON.parse (same-realm plain objects), out with
// structuredClone, each on a later macrotask. After terminate() nothing is
// delivered in either direction, as with Worker.terminate(). A vm context is
// a test host only: it cannot stop synchronous code, so tests that need the
// watchdog use creatures that wait forever instead of looping forever (the
// Playwright suite runs a looping creature in real browsers).

import vm from "node:vm";
import type { CreatureWorker, CreatureWorkerEvents } from "../runtime.ts";

export interface VmWorker extends CreatureWorker {
  /** The exact source the worker was started with. */
  readonly source: string;
  /** Every message the runtime posted to the worker, in order. */
  readonly received: readonly unknown[];
  terminated(): boolean;
}

export interface VmWorkerFactory {
  start(source: string, events: CreatureWorkerEvents): VmWorker;
  readonly workers: readonly VmWorker[];
}

export function vmWorkerFactory(): VmWorkerFactory {
  const workers: VmWorker[] = [];
  return {
    workers,
    start(source, events) {
      const worker = startVmWorker(source, events);
      workers.push(worker);
      return worker;
    },
  };
}

function startVmWorker(source: string, events: CreatureWorkerEvents): VmWorker {
  let terminated = false;
  const received: unknown[] = [];
  const listeners: ((event: { data: unknown }) => void)[] = [];
  const context = vm.createContext({});
  const global = vm.runInContext("globalThis", context) as Record<string, unknown>;
  const contextParse = vm.runInContext("JSON.parse", context) as (text: string) => unknown;

  global.postMessage = (message: unknown) => {
    if (terminated) return;
    const copy = structuredClone(message);
    setImmediate(() => {
      if (!terminated) events.message(copy);
    });
  };
  global.addEventListener = (type: string, listener: (event: { data: unknown }) => void) => {
    if (type === "message") listeners.push(listener);
  };
  global.setTimeout = (callback: () => void, ms: number) =>
    setTimeout(() => {
      if (!terminated) callback();
    }, ms);

  try {
    vm.runInContext(source, context, { filename: "creature-worker.js" });
  } catch (error: unknown) {
    // The error comes from the context's realm, so it is not an instance of this realm's Error.
    const { name, message } = (typeof error === "object" && error !== null ? error : {}) as { name?: unknown; message?: unknown };
    const text = `${String(name)}: ${String(message)}`;
    setImmediate(() => {
      if (!terminated) events.error(text);
    });
  }

  return {
    source,
    received,
    terminated: () => terminated,
    postMessage(message) {
      if (terminated) return;
      received.push(message);
      const inner = contextParse(JSON.stringify(message));
      setImmediate(() => {
        if (terminated) return;
        for (const listener of listeners) listener({ data: inner });
      });
    },
    terminate() {
      terminated = true;
    },
  };
}
