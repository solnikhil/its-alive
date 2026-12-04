// The credits (credits-footer.tsx; R38, R2.11), rendered into happy-dom
// against the real Catalog. The credits are closed by default: the HUD's
// one CREDITS button opens a dialog with every credit line.

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CATALOG } from "@its-alive/shared";
import { CC_BY_4_URL, CreditsButton } from "./credits-footer.tsx";

const dialog = (): HTMLDialogElement => screen.getByTestId<HTMLDialogElement>("dialog-credits");

/** Press the one CREDITS button and check it reports itself expanded and the dialog open. */
function openCredits(): HTMLElement {
  const toggle = screen.getByRole("button", { name: "Credits" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(dialog().hasAttribute("open")).toBe(true);
  return screen.getByTestId("credits-footer");
}

describe("CreditsButton", () => {
  it("is one button, closed by default, that opens every credit line and the lettering paragraph in a dialog", () => {
    render(<CreditsButton level="morgue" />);
    const toggle = screen.getByRole("button", { name: "Credits" });
    expect(toggle.getAttribute("aria-haspopup")).toBe("dialog");
    expect(dialog().hasAttribute("open")).toBe(false);

    const footer = openCredits();
    for (const entry of CATALOG) {
      expect(within(footer).getByRole("link", { name: entry.creditLine.text })).toBeDefined();
    }
    expect(within(dialog()).getByText(/Lettering: Creepster/)).toBeDefined();
  });

  it("links every Catalog_Entry's credit line to its Catalog URL", () => {
    render(<CreditsButton level="morgue" />);
    const footer = openCredits();
    for (const entry of CATALOG) {
      const link = within(footer).getByRole("link", { name: entry.creditLine.text });
      expect(link.getAttribute("href")).toBe(new URL(entry.creditLine.link ?? "").href);
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  it("shows a visible sunrise-sunset.org link and Open-Meteo's CC BY 4.0 credit with the licence link", () => {
    render(<CreditsButton level="morgue" />);
    openCredits();
    expect(screen.getByRole("link", { name: /sunrise-sunset\.org/ }).getAttribute("href")).toBe("https://sunrise-sunset.org/");
    expect(screen.getByRole("link", { name: /Open-Meteo\.com, licensed CC BY 4\.0/ }).getAttribute("href")).toBe("https://open-meteo.com/");
    expect(screen.getByRole("link", { name: "Licence: CC BY 4.0" }).getAttribute("href")).toBe(CC_BY_4_URL);
  });

  it("closes on Escape and returns focus to the button", () => {
    render(<CreditsButton level="morgue" />);
    const toggle = screen.getByRole("button", { name: "Credits" });
    toggle.focus();
    fireEvent.click(toggle);
    expect(dialog().hasAttribute("open")).toBe(true);
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(dialog().hasAttribute("open")).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
  });

  it("closes with its CLOSE button too", () => {
    render(<CreditsButton level="morgue" />);
    openCredits();
    fireEvent.click(within(dialog()).getByTestId("dialog-close"));
    expect(dialog().hasAttribute("open")).toBe(false);
  });

  it("closes again when the level changes", () => {
    const { rerender } = render(<CreditsButton level="morgue" />);
    fireEvent.click(screen.getByRole("button", { name: "Credits" }));
    expect(dialog().hasAttribute("open")).toBe(true);
    rerender(<CreditsButton level="table" />);
    expect(dialog().hasAttribute("open")).toBe(false);
    expect(screen.getByRole("button", { name: "Credits" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("draws what the run screen adds above the catalog", () => {
    render(
      <CreditsButton level="morgue">
        <p>ALIVE 01 · BURIED 02</p>
      </CreditsButton>,
    );
    openCredits();
    expect(within(dialog()).getByText("ALIVE 01 · BURIED 02")).toBeDefined();
  });
});
