// Setup for the `page-dom` Vitest project (vitest.config.ts): the Page's
// component tests, `*.test.tsx`, run in happy-dom with React Testing
// Library. Vitest's globals are off in this repository, so Testing
// Library's automatic cleanup does not register itself; this unmounts every
// rendered tree after each test and resets what tests may emulate (the
// reduced-motion preference and the viewport width).

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { DEFAULT_VIEWPORT, emulateReducedMotion, emulateViewportWidth } from "./emulation.ts";

afterEach(() => {
  cleanup();
  emulateReducedMotion(false);
  emulateViewportWidth(DEFAULT_VIEWPORT.width);
});
