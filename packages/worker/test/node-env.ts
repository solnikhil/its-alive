// Bindings for router tests in the Node `worker` project, where no workerd
// runs. The paths these tests take (routing, method checks, validation,
// error mapping) must not touch D1 or the assets service, so those bindings
// are objects that throw on any use: a test that reached them fails loudly
// instead of passing on a stand-in. Everything that does use a binding is
// tested in the `worker-runtime` project against the real local D1.

import type { WorkerEnv } from "../src/env.ts";

/** An object that throws, naming the binding, whenever any property is read. */
export function unusedBinding(name: string): object {
  return new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`binding ${name} used (.${String(property)}) on a path that must not touch it`);
      },
    },
  );
}

export const IP_SALT_FOR_NODE_TESTS = "node-test-only-ip-salt";
/** A distinctive non-key value, so tests can assert it never leaks. Not key-shaped on purpose. */
export const OPENROUTER_KEY_FOR_NODE_TESTS = "node-test-only-openrouter-placeholder";

export function nodeTestEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    DB: unusedBinding("DB") as D1Database,
    ASSETS: unusedBinding("ASSETS") as Fetcher,
    MODEL_ID: "",
    OPENROUTER_API_KEY: OPENROUTER_KEY_FOR_NODE_TESTS,
    IP_SALT: IP_SALT_FOR_NODE_TESTS,
    ...overrides,
  };
}

/** An ExecutionContext whose waitUntil promises the test can await. */
export function nodeExecutionContext(): ExecutionContext & { readonly pending: Promise<unknown>[] } {
  const pending: Promise<unknown>[] = [];
  return {
    pending,
    waitUntil(promise: Promise<unknown>): void {
      pending.push(promise);
    },
    passThroughOnException(): void {
      // Nothing to pass through to in Node.
    },
    props: {},
  } as unknown as ExecutionContext & { readonly pending: Promise<unknown>[] };
}
