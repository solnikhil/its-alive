// Setup for the `page-dom` Vitest project (vitest.config.ts): the Page's
// component tests, `*.test.tsx`, run in happy-dom with React Testing
// Library. Vitest's globals are off in this repository, so Testing
// Library's automatic cleanup does not register itself; this unmounts every
// rendered tree after each test, and resets the emulated reduced-motion
// preference that tests may change.

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { emulateReducedMotion } from "./reduced-motion.ts";

afterEach(() => {
  cleanup();
  emulateReducedMotion(false);
});
