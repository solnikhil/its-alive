// The component-test environment itself (vitest.config.ts `page-dom`):
// React 19 renders into happy-dom, user-event drives it, and the emulated
// reduced-motion preference reaches window.matchMedia.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { emulateReducedMotion } from "./reduced-motion.ts";

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => { setCount((value) => value + 1); }}>
      {`Pressed ${String(count)}`}
    </button>
  );
}

describe("the page-dom environment", () => {
  it("renders React into a DOM and delivers keyboard and pointer input", async () => {
    const user = userEvent.setup();
    render(<Counter />);
    const button = screen.getByRole("button", { name: "Pressed 0" });
    await user.click(button);
    await user.keyboard("{Enter}");
    expect(button.textContent).toBe("Pressed 2");
  });

  it("emulates prefers-reduced-motion through window.matchMedia", () => {
    expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(false);
    emulateReducedMotion(true);
    expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
    emulateReducedMotion(false);
    expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(false);
  });
});
