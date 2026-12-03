// The credits footer (credits-footer.tsx; R38, R2.11), rendered into
// happy-dom against the real Catalog.

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CATALOG } from "@its-alive/shared";
import { CC_BY_4_URL, CreditsFooter } from "./credits-footer.tsx";

describe("CreditsFooter", () => {
  it("links every Catalog_Entry's credit line to its Catalog URL", () => {
    render(<CreditsFooter />);
    const footer = screen.getByTestId("credits-footer");
    for (const entry of CATALOG) {
      const link = within(footer).getByRole("link", { name: entry.creditLine.text });
      expect(link.getAttribute("href")).toBe(new URL(entry.creditLine.link ?? "").href);
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  it("shows a visible sunrise-sunset.org link and Open-Meteo's CC BY 4.0 credit with the licence link", () => {
    render(<CreditsFooter />);
    expect(screen.getByRole("link", { name: /sunrise-sunset\.org/ }).getAttribute("href")).toBe("https://sunrise-sunset.org/");
    expect(screen.getByRole("link", { name: /Open-Meteo\.com, licensed CC BY 4\.0/ }).getAttribute("href")).toBe("https://open-meteo.com/");
    expect(screen.getByRole("link", { name: "Licence: CC BY 4.0" }).getAttribute("href")).toBe(CC_BY_4_URL);
  });
});
