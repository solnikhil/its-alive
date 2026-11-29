// Bundle entry for the Locked_Frame's inline script (scripts/build-frame.ts).
//
// __ITS_ALIVE_HARNESS_SOURCE__ is replaced at build time by the Harness
// source as a string literal: the exact HARNESS_SOURCE string Node builds
// from packages/frame/src/harness.ts, which is the string the Harness tests
// evaluate and the Phase 0 runner uses. The frame never serialises the
// Harness itself, so the bundler's output cannot change what runs in a
// Creature_Worker.
//
// This is the only frame file that touches `window`.

import { startFrameRuntime } from "./runtime.ts";

declare const __ITS_ALIVE_HARNESS_SOURCE__: string;

startFrameRuntime(
  {
    postToParent(message) {
      // The frame's origin is opaque ("null") and its parent is the Page; the
      // message is a fixed word with no data, and the Page checks the source
      // window and the "null" origin before it answers (R17.2).
      window.parent.postMessage(message, "*");
    },
  },
  __ITS_ALIVE_HARNESS_SOURCE__,
);
