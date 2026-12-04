// The credits footer (credits-footer.tsx; R38, R2.11), rendered into
// happy-dom against the real Catalog. The credits are closed by default:
// one small CREDITS button opens every credit line.

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CATALOG } from "@its-alive/shared";
import { CC_BY_4_URL, CreditsFooter } from "./credits-footer.tsx";

/** Press the one CREDITS button and check it reports itself expanded. */
function openCredits(): HTMLElement {
  const toggle = screen.getByRole("button", { name: "Credits" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  return screen.getByTestId("credits-footer");
}

describe("CreditsFooter", () => {
  it("is closed by default and opens every credit line and the lettering paragraph from its one button", () => {
    render(<CreditsFooter level="morgue" />);
    const footer = screen.getByTestId("credits-footer");
    expect(within(footer).queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryByText(/Lettering: Creepster/)).toBeNull();

    const toggle = screen.getByRole("button", { name: "Credits" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    for (const entry of CATALOG) {
      expect(within(footer).getByRole("link", { name: entry.creditLine.text })).toBeDefined();
    }
    expect(screen.getByText(/Lettering: Creepster/)).toBeDefined();
  });

  it("links every Catalog_Entry's credit line to its Catalog URL", () => {
    render(<CreditsFooter level="morgue" />);
    const footer = openCredits();
    for (const entry of CATALOG) {
      const link = within(footer).getByRole("link", { name: entry.creditLine.text });
      expect(link.getAttribute("href")).toBe(new URL(entry.creditLine.link ?? "").href);
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  it("shows a visible sunrise-sunset.org link and Open-Meteo's CC BY 4.0 credit with the licence link", () => {
    render(<CreditsFooter level="morgue" />);
    openCredits();
    expect(screen.getByRole("link", { name: /sunrise-sunset\.org/ }).getAttribute("href")).toBe("https://sunrise-sunset.org/");
    expect(screen.getByRole("link", { name: /Open-Meteo\.com, licensed CC BY 4\.0/ }).getAttribute("href")).toBe("https://open-meteo.com/");
    expect(screen.getByRole("link", { name: "Licence: CC BY 4.0" }).getAttribute("href")).toBe(CC_BY_4_URL);
  });

  it("closes on Escape and returns focus to the button", () => {
    render(<CreditsFooter level="morgue" />);
    const toggle = screen.getByRole("button", { name: "Credits" });
    fireEvent.click(toggle);
    expect(screen.getAllByRole("link").length).toBeGreaterThan(0);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
  });

  it("closes again when the level changes", () => {
    const { rerender } = render(<CreditsFooter level="morgue" />);
    fireEvent.click(screen.getByRole("button", { name: "Credits" }));
    expect(screen.getAllByRole("link").length).toBeGreaterThan(0);
    rerender(<CreditsFooter level="table" />);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Credits" }).getAttribute("aria-expanded")).toBe("false");
  });
});
