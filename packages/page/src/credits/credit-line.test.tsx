// Credit_Line display (task 29.1, in part; R2.11, R38.2, R38.3), rendered
// into happy-dom against the real Catalog's credit lines.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CATALOG, getCatalogEntry } from "@its-alive/shared";
import { CreditText, creditHref } from "./credit-line.tsx";

describe("CreditText", () => {
  it("shows Open-Meteo's CC BY 4.0 credit and the sunrise-sunset.org credit as visible links", () => {
    for (const id of ["open-meteo", "sunrise-sunset"] as const) {
      const credit = getCatalogEntry(id)?.creditLine;
      if (credit === undefined) throw new Error(id);
      render(<CreditText credit={credit} />);
    }
    const meteo = screen.getByRole("link", { name: /Open-Meteo\.com, licensed CC BY 4\.0/ });
    expect(meteo.getAttribute("href")).toBe("https://open-meteo.com/");
    const sun = screen.getByRole("link", { name: /sunrise-sunset\.org/ });
    expect(sun.getAttribute("href")).toBe("https://sunrise-sunset.org/");
    for (const link of [meteo, sun]) {
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("target")).toBe("_blank");
    }
  });

  it("links every Catalog credit that has a link, to the Catalog's own URL", () => {
    const linked = CATALOG.filter((entry) => entry.creditLine.link !== undefined);
    expect(linked.map((entry) => entry.id)).toEqual(expect.arrayContaining(["open-meteo", "sunrise-sunset"]));
    for (const entry of linked) expect(creditHref(entry.creditLine)).toBe(new URL(entry.creditLine.link ?? "").href);
  });

  it("shows a credit without a link, or with a link that is not http(s), as plain text", () => {
    render(<CreditText credit={{ text: "Poems: PoetryDB." }} />);
    render(<CreditText credit={{ text: "Sneaky", link: "javascript:alert(1)" }} />);
    render(<CreditText credit={{ text: "Broken", link: "not a url" }} />);
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.getAllByTestId("input-credit").map((node) => node.textContent)).toEqual([" Poems: PoetryDB.", " Sneaky", " Broken"]);
  });

  it("keeps markup in the credit text as text", () => {
    render(<CreditText credit={{ text: '<img src=x onerror="alert(1)">', link: "https://example.org/" }} />);
    const link = screen.getByRole("link");
    expect(link.textContent).toBe('<img src=x onerror="alert(1)">');
    expect(link.querySelector("img")).toBeNull();
  });
});
