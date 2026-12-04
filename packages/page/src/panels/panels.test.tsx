// The Panels (task 26.3; R32.1-R32.5), rendered into happy-dom. Each test
// feeds the component the snapshots the run session produces (session.ts
// builds them; session.test.ts drives the session itself). The layout test
// loads the real panels.css, so happy-dom's style engine evaluates its
// 1,024 px media query at the emulated window width.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { getCatalogEntry, type CatalogEntryId } from "@its-alive/shared";
import type { InputView, PanelsView } from "../run/session.ts";
import { emulateViewportWidth } from "../testing/emulation.ts";
import { InputSources, PANELS_SIDE_BY_SIDE_MIN_WIDTH_PX, PANEL_SECTIONS, Panels, describeSource, writePanelText } from "./panels.tsx";

const PANELS_CSS = readFileSync(join(import.meta.dirname, "panels.css"), "utf8");
const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script><b>bold</b>&amp;';

const EMPTY: PanelsView = { requirements: "", design: "", code: "", active: null, label: null };

const text = (section: string): string | null => screen.getByTestId(`panel-${section}-text`).textContent;

afterEach(() => {
  for (const style of document.head.querySelectorAll("style[data-test-styles]")) style.remove();
});

describe("textContent-only insertion (R32.3)", () => {
  it("keeps model text that contains HTML as text: no element is created from it", () => {
    const { rerender } = render(<Panels panels={EMPTY} />);
    rerender(<Panels panels={{ ...EMPTY, requirements: HOSTILE, design: `${HOSTILE}\n${HOSTILE}`, code: "const meta = {};</pre><script>x</script>", active: "code" }} />);
    expect(text("requirements")).toBe(HOSTILE);
    expect(text("design")).toBe(`${HOSTILE}\n${HOSTILE}`);
    expect(text("code")).toBe("const meta = {};</pre><script>x</script>");
    for (const section of PANEL_SECTIONS) expect(screen.getByTestId(`panel-${section}-text`).children).toHaveLength(0);
    expect(document.querySelectorAll("img, script, b")).toHaveLength(0);
  });

  it("never touches innerHTML while text streams in", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    if (descriptor?.set === undefined) throw new Error("happy-dom defines innerHTML on Element.prototype");
    const writes: string[] = [];
    Object.defineProperty(Element.prototype, "innerHTML", {
      ...descriptor,
      set(this: Element, value: string) {
        writes.push(value);
        descriptor.set?.call(this, value);
      },
    });
    try {
      const { rerender } = render(<Panels panels={EMPTY} />);
      let streamed = "";
      for (const chunk of ["<h1>", "REQ", "</h1>", HOSTILE]) {
        streamed += chunk;
        rerender(<Panels panels={{ ...EMPTY, requirements: streamed, active: "requirements" }} />);
        expect(text("requirements")).toBe(streamed);
      }
    } finally {
      Object.defineProperty(Element.prototype, "innerHTML", descriptor);
    }
    expect(writes).toEqual([]);
  });

  it("writePanelText sets textContent and leaves an unchanged panel alone", () => {
    let sets = 0;
    let value: string | null = "same";
    const element = {
      get textContent(): string | null {
        return value;
      },
      set textContent(next: string | null) {
        sets += 1;
        value = next;
      },
      set innerHTML(_next: string) {
        throw new Error("panels must not use innerHTML");
      },
    };
    writePanelText(element, "same");
    expect(sets).toBe(0);
    writePanelText(element, HOSTILE);
    expect([sets, value]).toEqual([1, HOSTILE]);
  });
});

describe("the active panel (R32.2)", () => {
  it("marks only the panel receiving text, and none when the stream is done", () => {
    const { rerender } = render(<Panels panels={{ ...EMPTY, requirements: "R", active: "requirements" }} />);
    const state = (): string[] => PANEL_SECTIONS.map((section) => screen.getByTestId(`panel-${section}`).getAttribute("data-active") ?? "");
    expect(state()).toEqual(["true", "false", "false"]);
    expect(screen.getByTestId("panel-requirements").getAttribute("aria-busy")).toBe("true");
    expect(within(screen.getByTestId("panel-requirements")).getByText("receiving")).toBeTruthy();
    expect(screen.getAllByText("receiving")).toHaveLength(1);

    rerender(<Panels panels={{ ...EMPTY, requirements: "R", design: "D", active: "design" }} />);
    expect(state()).toEqual(["false", "true", "false"]);
    rerender(<Panels panels={{ ...EMPTY, requirements: "R", design: "D", code: "C", active: null }} />);
    expect(state()).toEqual(["false", "false", "false"]);
    expect(screen.queryAllByText("receiving")).toEqual([]);
  });

  it("titles each panel by its section", () => {
    render(<Panels panels={EMPTY} />);
    for (const [section, title] of [
      ["requirements", "REQUIREMENTS"],
      ["design", "DESIGN"],
      ["code", "CODE"],
    ] as const) {
      expect(within(screen.getByTestId(`panel-${section}`)).getByRole("heading", { name: title })).toBeTruthy();
    }
  });
});

describe("repair relabel (R32.4)", () => {
  it("labels the panels with the repair number and failed check and replaces Attempt 0's text with the repair's", () => {
    // The snapshots the session produces: Attempt 0 streamed, then the repair
    // Attempt starts (label set, panels emptied), then its text streams.
    const attempt0: PanelsView = { requirements: "R0", design: "D0", code: "C0", active: null, label: null };
    const { rerender } = render(<Panels panels={attempt0} />);
    expect(screen.queryByTestId("panels-label")).toBeNull();

    rerender(<Panels panels={{ ...EMPTY, label: "Repair 1: button does something" }} />);
    expect(screen.getByTestId("panels-label").textContent).toBe("Repair 1: button does something");
    expect(PANEL_SECTIONS.map(text)).toEqual(["", "", ""]);

    rerender(<Panels panels={{ requirements: "R1", design: "D1", code: "C1 <b>", active: "code", label: "Repair 1: button does something" }} />);
    expect(PANEL_SECTIONS.map(text)).toEqual(["R1", "D1", "C1 <b>"]);

    rerender(<Panels panels={{ ...EMPTY, label: "Repair 2: format" }} />);
    expect(screen.getByTestId("panels-label").textContent).toBe("Repair 2: format");
    expect(PANEL_SECTIONS.map(text)).toEqual(["", "", ""]);

    // The run screen draws the label on the operating table's Attempt row instead.
    rerender(<Panels panels={{ ...EMPTY, label: "Repair 2: format" }} showLabel={false} />);
    expect(screen.queryByTestId("panels-label")).toBeNull();
  });
});

describe("the layout (R32.1)", () => {
  const loadStyles = (): void => {
    const style = document.createElement("style");
    style.setAttribute("data-test-styles", "panels");
    style.textContent = PANELS_CSS;
    document.head.append(style);
  };
  const columns = (): string => window.getComputedStyle(screen.getByTestId("panels").querySelector(".panels__grid") ?? document.body).getPropertyValue("grid-template-columns");

  it("puts the three panels side by side from 1,024 px and stacks them below", () => {
    expect(PANELS_SIDE_BY_SIDE_MIN_WIDTH_PX).toBe(1024);
    expect(PANELS_CSS).toContain(`@media (min-width: ${String(PANELS_SIDE_BY_SIDE_MIN_WIDTH_PX)}px)`);
    loadStyles();
    emulateViewportWidth(PANELS_SIDE_BY_SIDE_MIN_WIDTH_PX);
    const { unmount } = render(<Panels panels={EMPTY} />);
    expect(columns()).toBe("repeat(3, minmax(0, 1fr))");
    unmount();

    emulateViewportWidth(PANELS_SIDE_BY_SIDE_MIN_WIDTH_PX - 1);
    render(<Panels panels={EMPTY} />);
    expect(columns()).toBe("minmax(0, 1fr)");
  });
});

function input(slot: "A" | "B", entryId: CatalogEntryId, source: InputView["source"], errorText: string | null = null): InputView {
  const entry = getCatalogEntry(entryId);
  if (entry === undefined) throw new Error(entryId);
  return { slot, entryId, name: entry.name, source, at: "2026-12-01T10:00:00.000Z", errorText, creditLine: entry.creditLine };
}

describe("input sources (R32.5)", () => {
  const pair = { a: "usgs-earthquakes", b: "quotable" } as const;

  it("says both inputs are fetching while /api/run is out, then shows each source as it arrives", () => {
    const { rerender } = render(<InputSources pair={pair} inputs={[]} />);
    const items = (): HTMLElement[] => within(screen.getByTestId("inputs")).getAllByRole("listitem");
    expect(items().map((item) => [item.getAttribute("data-slot"), item.getAttribute("data-source"), item.textContent])).toEqual([
      ["A", "pending", "A: USGS Earthquakes fetching…"],
      ["B", "pending", "B: Quotable fetching…"],
    ]);

    const a = input("A", "usgs-earthquakes", "fossil", "HTTP 503");
    const b = input("B", "quotable", "failed", "SSL certificate problem: certificate has expired");
    rerender(<InputSources pair={pair} inputs={[a, b]} />);
    expect(items().map((item) => item.getAttribute("data-source"))).toEqual(["fossil", "failed"]);
    expect(items()[0]?.textContent).toBe(`A: USGS Earthquakes ${describeSource(a)} ${a.creditLine.text}`);
    // The full timestamp stays on the <time> element.
    expect(items()[0]?.querySelector("time")?.getAttribute("datetime")).toBe(a.at);
    expect(items()[0]?.querySelector("time")?.getAttribute("title")).toBe(a.at);
    expect(items()[1]?.textContent).toContain("dead: SSL certificate problem: certificate has expired");
  });

  it("describes live, fossil and failed sources in the lab's words", () => {
    expect(describeSource(input("A", "usgs-earthquakes", "live"))).toBe("live, fetched 10:00 UTC");
    expect(describeSource(input("A", "usgs-earthquakes", "fossil"))).toBe("fossil, saved 1 Dec 2026, 10:00 UTC");
    expect(describeSource(input("A", "usgs-earthquakes", "fossil", "timed out after 4 s"))).toBe("fossil, saved 1 Dec 2026, 10:00 UTC (the live API failed: timed out after 4 s)");
    expect(describeSource(input("B", "spacex", "failed", "no response"))).toBe("dead: no response");
  });

  it("draws nothing before a Run", () => {
    render(<InputSources pair={null} inputs={[]} />);
    expect(screen.queryByTestId("inputs")).toBeNull();
  });
});

describe("credit lines in the inputs list (R38.2, R38.3)", () => {
  it("links sunrise-sunset.org and Open-Meteo's CC BY 4.0 credit visibly", () => {
    const a = input("A", "open-meteo", "live");
    const b = input("B", "sunrise-sunset", "fossil");
    render(<InputSources pair={{ a: "open-meteo", b: "sunrise-sunset" }} inputs={[a, b]} />);
    const meteo = screen.getByRole("link", { name: "Weather data by Open-Meteo.com, licensed CC BY 4.0." });
    expect(meteo.getAttribute("href")).toBe("https://open-meteo.com/");
    const sun = screen.getByRole("link", { name: "Sunrise and sunset times by sunrise-sunset.org." });
    expect(sun.getAttribute("href")).toBe("https://sunrise-sunset.org/");
    for (const link of [meteo, sun]) {
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("target")).toBe("_blank");
    }
  });
});
