import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { browserFrameHostEnvironment, createFrameHost } from "./run/frame-host.ts";
import { browserMediaDependencies } from "./run/frame-host-media.ts";
import type { RunScreenEnvironment } from "./run/run-screen.tsx";
import { RunScreen } from "./run/run-screen.tsx";

// The Page (task 23.1): the minimal run screen around the Locked_Frame
// embed. Phase 3 replaces the selects and plain panels with the Deck and the
// Panels and adds the Gallery and Graveyard.
const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("IT'S ALIVE!: #root element is missing from index.html");
}

const environment: RunScreenEnvironment = {
  createHost: (iframe) => createFrameHost(browserFrameHostEnvironment(window, iframe)),
  fetch: (path, init) => window.fetch(path, init),
  media: browserMediaDependencies(window),
  clock: {
    now: () => window.performance.now(),
    setTimer: (callback, ms) => window.setTimeout(callback, ms),
    clearTimer: (handle) => {
      if (typeof handle === "number") window.clearTimeout(handle);
    },
  },
};

createRoot(rootElement).render(
  <StrictMode>
    <RunScreen environment={environment} />
  </StrictMode>,
);
