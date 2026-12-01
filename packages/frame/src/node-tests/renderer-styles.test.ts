// @vitest-environment happy-dom
//
// What the frame's stylesheet makes of the Renderer's drawing (task 27.1;
// R33.1, R33.4, R33.5, R33.7): the real Renderer draws into happy-dom's
// document with the real frame.css loaded, and happy-dom's style engine
// resolves the custom properties and the prefers-reduced-motion query. The
// same behaviour in Chromium, WebKit and Firefox is
// tests/e2e/renderer.spec.ts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BLOCK_KINDS, MOODS, type Mood } from "@its-alive/shared";
import { EFFECT_LEVELS, createRenderer } from "../renderer.ts";

const FRAME_CSS = readFileSync(join(import.meta.dirname, "../frame.css"), "utf8");
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const IMAGE_SRC = "https://images.metmuseum.org/CRDImages/ep/original/DT1567.jpg";

const ALL_KINDS = [
  { kind: "title", text: "Seismic Scribe" },
  { kind: "text", text: "A poem for every tremor." },
  { kind: "stat", label: "Magnitude", value: 4.2, unit: "M" },
  { kind: "meter", label: "Dread", value: 0.5 },
  { kind: "list", items: ["one", "two"] },
  { kind: "quote", text: "I met a traveller", by: "Shelley" },
  { kind: "image", src: IMAGE_SRC, alt: "A wave" },
  { kind: "button", label: "Aftershock", action: "aftershock" },
];

interface HappyDomWindow {
  readonly happyDOM: { readonly settings: { readonly device: { prefersReducedMotion: string } } };
}
const reduceMotion = (reduce: boolean): void => {
  (window as unknown as HappyDomWindow).happyDOM.settings.device.prefersReducedMotion = reduce ? "reduce" : "no-preference";
};

let root: HTMLElement;

beforeEach(() => {
  const style = document.createElement("style");
  style.textContent = FRAME_CSS;
  document.head.append(style);
  root = document.createElement("main");
  root.setAttribute("class", "creature");
  document.body.append(root);
});

afterEach(() => {
  reduceMotion(false);
  document.head.replaceChildren();
  document.body.replaceChildren();
});

function draw(blocks: readonly unknown[], mood: Mood = "cute"): HTMLElement[] {
  createRenderer(document, root).render(blocks, { [IMAGE_SRC]: PIXEL }, mood, () => undefined);
  return [...root.children] as HTMLElement[];
}

const style = (element: Element): CSSStyleDeclaration => window.getComputedStyle(element);
const animation = (element: Element): string => style(element).getPropertyValue("animation");

describe("the stylesheet loads nothing (R15.1, R15.3)", () => {
  it("has no url(), @import or @font-face, so the frame needs no network for its look", () => {
    expect(FRAME_CSS).not.toMatch(/url\(|@import|@font-face/i);
  });
});

describe("the three moods (R33.7)", () => {
  it("give the creature its own colour, type and motion for each mood", () => {
    const looks = MOODS.map((mood) => {
      const [title] = draw(ALL_KINDS, mood);
      if (title === undefined) throw new Error("a title is drawn");
      const computed = style(root);
      return { mood, colour: computed.color, background: computed.backgroundColor, accent: style(title).color, type: computed.fontFamily, titleType: style(title).fontFamily, motion: animation(root) };
    });
    for (const field of ["colour", "background", "accent", "type", "titleType", "motion"] as const) {
      expect(new Set(looks.map((look) => look[field])).size, field).toBe(MOODS.length);
    }
    expect(looks.map((look) => look.motion.split(" ")[0])).toEqual(["creature-bob", "creature-loom", "creature-wobble"]);
    expect(looks.find((look) => look.mood === "ominous")?.type).toMatch(/serif$/);
    expect(looks.find((look) => look.mood === "absurd")?.type).toMatch(/monospace$/);
  });
});

describe("the eight Block kinds (R33.1)", () => {
  it("draw each kind with its own form", () => {
    const drawn = draw(ALL_KINDS);
    expect(drawn.map((element) => element.getAttribute("data-kind"))).toEqual([...BLOCK_KINDS]);
    const forms = drawn.map((element) => {
      const computed = style(element);
      return [element.tagName, computed.display, computed.fontSize, computed.borderTopStyle, computed.backgroundColor, computed.fontStyle, computed.paddingLeft].join("|");
    });
    expect(new Set(forms).size).toBe(BLOCK_KINDS.length);
  });
});

describe("shake and glow (R33.4)", () => {
  it("animate in proportion to the value, at the drawn level / 10, and not at all for 0", () => {
    const values = [0, 0.1, 0.3, 0.5, 1];
    const drawn = draw(values.map((value) => ({ kind: "text", text: String(value), shake: value, glow: value })));
    drawn.forEach((element, index) => {
      const value = values[index] ?? 0;
      const computed = style(element);
      if (value === 0) {
        expect(animation(element)).toBe("");
        expect(computed.getPropertyValue("--shake")).toBe("");
        expect(computed.getPropertyValue("box-shadow")).toBe("");
        return;
      }
      const level = Math.round(value * EFFECT_LEVELS);
      expect(computed.getPropertyValue("--shake")).toBe(String(level / EFFECT_LEVELS));
      expect(computed.getPropertyValue("--glow")).toBe(String(level / EFFECT_LEVELS));
      expect(animation(element)).toContain("creature-shake 0.45s");
      expect(animation(element)).toContain("creature-glow 2.4s");
    });
  });

  it("has one rule per level, mapping level n to n / 10", () => {
    for (const effect of ["shake", "glow"]) {
      for (let level = 1; level <= EFFECT_LEVELS; level++) {
        expect(FRAME_CSS).toContain(`[data-${effect}-level="${String(level)}"] { --${effect}: ${String(level / EFFECT_LEVELS)}; }`);
      }
    }
  });

  it("scales the shake travel and the glow halo with the level in its keyframes", () => {
    expect(FRAME_CSS).toContain("translateX(calc(var(--shake) * -6px)) rotate(calc(var(--shake) * -2deg))");
    expect(FRAME_CSS).toContain("box-shadow: 0 0 calc(var(--glow) * 28px) calc(var(--glow) * 6px) var(--creature-glow)");
  });
});

describe("reduced motion (R33.5)", () => {
  it("stops every animation and draws shake and glow as static styling of the same proportion", () => {
    reduceMotion(true);
    const drawn = draw(
      [
        { kind: "title", text: "a", shake: 0.3 },
        { kind: "text", text: "b", glow: 0.8 },
        { kind: "button", label: "c", action: "c", shake: 1, glow: 1 },
      ],
      "absurd",
    );
    expect(animation(root)).toBe("none");
    for (const element of drawn) expect(animation(element)).toBe("none");
    const [title, text, button] = drawn;
    if (title === undefined || text === undefined || button === undefined) throw new Error("three blocks");
    expect(style(title).transform).toBe("rotate(calc(0.3 * -3deg))");
    expect(style(button).transform).toBe("rotate(calc(1 * -3deg))");
    expect(style(text).getPropertyValue("box-shadow")).toContain("calc(0.8 * 24px)");
    expect(style(text).transform).toBe("");
  });

  it("leaves those static styles off when motion is allowed, where the animations carry the effect", () => {
    const [title] = draw([{ kind: "title", text: "a", shake: 0.3 }], "absurd");
    if (title === undefined) throw new Error("a title");
    expect(style(title).transform).toBe("");
    expect(animation(title)).toBe("creature-shake 0.45s ease-in-out infinite");
    expect(animation(root)).toBe("creature-wobble 1.8s ease-in-out infinite alternate");
  });
});
