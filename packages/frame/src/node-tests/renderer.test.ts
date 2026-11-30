// The basic Renderer (task 19.2; R33.2, R33.3, R33.6), driven through the
// minimal DOM in mini-dom.ts, whose markup APIs throw if used.

import { describe, expect, it } from "vitest";
import { BLOCK_KINDS } from "@its-alive/shared";
import { RENDERER_TAGS, createRenderer } from "../renderer.ts";
import { MiniDocument, MiniElement } from "./mini-dom.ts";

const IMAGE_SRC = "https://images.metmuseum.org/CRDImages/ep/original/DT1567.jpg";
const DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script>&amp;';

const ALL_KINDS = [
  { kind: "title", text: "Seismic Scribe", shake: 0.5 },
  { kind: "text", text: HOSTILE, glow: 1 },
  { kind: "stat", label: "Magnitude", value: 4.25, unit: "M" },
  { kind: "meter", label: "Dread", value: 0.42 },
  { kind: "list", items: ["one", HOSTILE, "three"] },
  { kind: "quote", text: "I met a traveller", by: "Shelley" },
  { kind: "image", src: IMAGE_SRC, alt: "A painting of a wave" },
  { kind: "button", label: "Aftershock", action: "aftershock" },
];

function setup(): { document: MiniDocument; root: MiniElement; actions: string[]; render: (blocks: readonly unknown[], images?: Record<string, string>) => void } {
  const document = new MiniDocument();
  const root = new MiniElement("main");
  const renderer = createRenderer(document, root);
  const actions: string[] = [];
  return {
    document,
    root,
    actions,
    render: (blocks, images = {}) => {
      renderer.render(blocks, images, (action) => actions.push(action));
    },
  };
}

describe("createRenderer", () => {
  it("draws all eight Block kinds, each with its own element shape", () => {
    const { root, render } = setup();
    render(ALL_KINDS, { [IMAGE_SRC]: DATA_URL });
    const blocks = root.elements();
    expect(blocks.map((block) => block.getAttribute("data-kind"))).toEqual([...BLOCK_KINDS]);
    expect(blocks.map((block) => block.tagName)).toEqual(["h1", "p", "div", "div", "ul", "blockquote", "figure", "button"]);
    expect(blocks[2]?.elements().map((e) => [e.getAttribute("class"), e.textContent])).toEqual([
      ["stat-label", "Magnitude"],
      ["stat-value", "4.25"],
      ["stat-unit", "M"],
    ]);
    const meter = blocks[3]?.elements()[1];
    expect(meter?.tagName).toBe("meter");
    expect([meter?.getAttribute("min"), meter?.getAttribute("max"), meter?.getAttribute("value")]).toEqual(["0", "1", "0.42"]);
    expect(blocks[3]?.textContent).toBe("Dread42%");
    expect(blocks[4]?.elements().map((e) => e.tagName)).toEqual(["li", "li", "li"]);
    expect(blocks[5]?.elements().map((e) => e.tagName)).toEqual(["p", "cite"]);
    expect(blocks[7]?.getAttribute("type")).toBe("button");
  });

  it("writes Block text as text only: hostile markup stays characters and creates no element (R33.2)", () => {
    const { document, root, render } = setup();
    render(ALL_KINDS, { [IMAGE_SRC]: DATA_URL });
    const text = root.elements()[1];
    expect(text?.textContent).toBe(HOSTILE);
    expect(text?.elements()).toEqual([]);
    expect(root.elements()[4]?.elements()[1]?.textContent).toBe(HOSTILE);
    expect(root.serialize()).toContain("&lt;img src=x onerror=\"alert(1)\"&gt;&lt;script&gt;alert(2)&lt;/script&gt;&amp;amp;");
    // Only the one supplied image becomes an <img>; no element the Renderer did not choose exists.
    expect(root.descendants().filter((e) => e.tagName === "img")).toHaveLength(1);
    for (const tag of document.created) expect(RENDERER_TAGS).toContain(tag);
    expect(document.created).not.toContain("script");
  });

  it("draws an image only from the Page-supplied data: URL, with the Block's alt text (R33.3)", () => {
    const { root, render } = setup();
    render([{ kind: "image", src: IMAGE_SRC, alt: "A wave" }], { [IMAGE_SRC]: DATA_URL });
    const img = root.elements()[0]?.elements()[0];
    expect(img?.tagName).toBe("img");
    expect(img?.getAttribute("src")).toBe(DATA_URL);
    expect(img?.getAttribute("alt")).toBe("A wave");
  });

  it("never puts the Block's own src on an <img>; without a supplied image it shows the alt text", () => {
    const { root, render } = setup();
    render(
      [
        { kind: "image", src: IMAGE_SRC, alt: "missing" },
        { kind: "image", src: "data:image/png;base64,AAAA", alt: "self-supplied data URL" },
        { kind: "image", src: "toString", alt: "prototype key" },
      ],
      {},
    );
    expect(root.descendants().filter((e) => e.tagName === "img")).toEqual([]);
    expect(root.elements().map((e) => e.textContent)).toEqual(["missing", "self-supplied data URL", "prototype key"]);
  });

  it("ignores a supplied image that is not a data:image URL", () => {
    const { root, render } = setup();
    render([{ kind: "image", src: IMAGE_SRC, alt: "x" }], { [IMAGE_SRC]: IMAGE_SRC });
    expect(root.descendants().filter((e) => e.tagName === "img")).toEqual([]);
  });

  it("sends a button's action when it is activated (R33.6)", () => {
    const { root, actions, render } = setup();
    render([
      { kind: "button", label: "Next", action: "next" },
      { kind: "button", label: "Aftershock", action: "aftershock" },
    ]);
    root.elements()[1]?.click();
    root.elements()[0]?.click();
    expect(actions).toEqual(["aftershock", "next"]);
  });

  it("replaces the previous drawing on each render", () => {
    const { root, render } = setup();
    render(ALL_KINDS, { [IMAGE_SRC]: DATA_URL });
    render([{ kind: "title", text: "Second" }]);
    expect(root.elements().map((e) => e.textContent)).toEqual(["Second"]);
    render([]);
    expect(root.elements()).toEqual([]);
  });

  it("marks shake and glow in [0, 1] and above 0 as data attributes, and ignores other values", () => {
    const { root, render } = setup();
    render([
      { kind: "title", text: "a", shake: 0.25, glow: 0 },
      { kind: "text", text: "b", shake: 2, glow: -1 },
      { kind: "text", text: "c", glow: 1 },
    ]);
    expect(root.elements().map((e) => [e.getAttribute("data-shake"), e.getAttribute("data-glow")])).toEqual([
      ["0.25", null],
      [null, null],
      [null, "1"],
    ]);
  });

  it("skips what it cannot read and shows non-text values as nothing, without throwing", () => {
    const { root, render } = setup();
    let getterRan = false;
    const trap = Object.defineProperty({ kind: "text" }, "text", {
      enumerable: true,
      get() {
        getterRan = true;
        return "from a getter";
      },
    });
    render([
      null,
      { kind: "script", text: "x" },
      trap,
      { kind: "stat", label: { toString: () => "obj" }, value: Number.NaN },
      { kind: "list", items: "not a list" },
      { kind: "list", items: ["1", "2", "3", "4", "5", "6", "7"] },
      { kind: "meter", label: "m", value: 7 },
      { kind: "button", label: "no action" },
    ]);
    expect(getterRan).toBe(false);
    const drawn = root.elements();
    expect(drawn.map((e) => e.getAttribute("data-kind"))).toEqual(["text", "stat", "list", "list", "meter", "button"]);
    expect(drawn[0]?.textContent).toBe("");
    expect(drawn[1]?.textContent).toBe("");
    expect(drawn[2]?.elements()).toEqual([]);
    expect(drawn[3]?.elements()).toHaveLength(6);
    expect(drawn[4]?.elements()[1]?.getAttribute("value")).toBe("0");
  });

  it("draws at most eight blocks", () => {
    const { root, render } = setup();
    render(Array.from({ length: 12 }, (_, i) => ({ kind: "text", text: String(i) })));
    expect(root.elements()).toHaveLength(8);
  });
});
