import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./lab.css";
import { browserFrameHostEnvironment, createFrameHost } from "./run/frame-host.ts";
import { browserMediaDependencies } from "./run/frame-host-media.ts";
import { browserScoreStorage } from "./game/game.ts";
import { browserAudioHost } from "./arcade/sound.ts";
import type { RunScreenEnvironment } from "./run/run-screen.tsx";
import { RunScreen } from "./run/run-screen.tsx";

// The Page (task 23.1, Phase 3 from task 25): the run screen as the Monster
// Lab Arcade (title, three levels and a result), around the Locked_Frame
// embed. Later Phase 3 tasks add the Gallery and the Graveyard.
const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("IT'S ALIVE!: #root element is missing from index.html");
}

const environment: RunScreenEnvironment = {
  createHost: (iframe) => createFrameHost(browserFrameHostEnvironment(window, iframe)),
  fetch: (path, init) => window.fetch(path, init),
  media: browserMediaDependencies(window),
  scores: browserScoreStorage(),
  // Sound starts off; the HUD's speaker turns it on (arcade/sound.ts).
  sound: { host: browserAudioHost(window), storage: browserScoreStorage() },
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
