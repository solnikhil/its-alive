import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Mount point only. The lab UI (Deck, Panels, Renderer host, Gallery,
// Graveyard) is added by the Phase 3 tasks.
const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("IT'S ALIVE!: #root element is missing from index.html");
}

createRoot(rootElement).render(
  <StrictMode>
    <h1>IT'S ALIVE!</h1>
  </StrictMode>,
);
