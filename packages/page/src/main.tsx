import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LockedFrame } from "./run/frame-host.ts";

// Placeholder Page shell (task 14.2): the title and the Locked_Frame embed.
// The lab UI (Deck, Panels, Renderer host, Gallery, Graveyard) replaces it in
// Phases 2 and 3.
const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("IT'S ALIVE!: #root element is missing from index.html");
}

createRoot(rootElement).render(
  <StrictMode>
    <h1>IT'S ALIVE!</h1>
    <LockedFrame title="The lab's locked frame" />
  </StrictMode>,
);
