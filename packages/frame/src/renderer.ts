// The Renderer (tasks 19.2 and 27.1; R33). It draws the eight Block kinds,
// each as its own element shape, which frame.css gives its own look (R33.1):
//
//   title   <h1>                 text
//   text    <p>                  text
//   stat    <div> of three <span>  label, value, unit
//   meter   <div> with <span> and <meter min=0 max=1>
//   list    <ul> of <li>         items
//   quote   <blockquote> with <p> and <cite>  text, by
//   image   <figure> with <img>  only the Page-supplied data: URL, alt text
//   button  <button type=button> label; activation sends the action to the Page
//
// Mood and motion (task 27.1; R33.4, R33.5, R33.7):
// - Each render carries the creature's mood (cute, ominous or absurd), set
//   on the root as data-mood; frame.css gives each mood its own colours,
//   type and motion.
// - A Block's shake or glow in (0, 1] is drawn at one of EFFECT_LEVELS
//   steps, data-shake-level / data-glow-level = round(value x 10), at least
//   1, which frame.css maps to an amplitude in proportion; 0 (or a missing
//   or invalid value) draws no effect. The raw value stays in data-shake /
//   data-glow. Under prefers-reduced-motion frame.css draws the same levels
//   as static styling: a fixed tilt and a fixed halo, no movement.
// - The stylesheet is the frame's one inline stylesheet, hashed into the
//   Frame_Policy; the Renderer never writes a style attribute, so per-Block
//   intensity travels only as these attribute values.
//
// Rules (sandbox-rules.md "Renderer and page-owned UI"):
// - Every piece of Block text is written with `textContent`. The Renderer
//   never uses innerHTML, outerHTML, insertAdjacentHTML, document.write or
//   markup built from strings; the only attributes it sets are fixed names
//   with values it chose or checked (class, data-*, type, min, max, value,
//   src from IMAGE_DATA_URL_PREFIX, alt).
// - An image Block's `src` is a key into the images the Page supplied; the
//   <img> gets that data: URL, never the Block's own src. With no supplied
//   image the Block is drawn as its alt text.
// - It reads only own data properties, so a getter in a Block never runs,
//   and it skips anything it cannot read. The Page draws only blocks its
//   Block_Checker accepted; this is the second line.
//
// The Renderer depends only on the small DOM surface below, which a real
// Document provides; tests drive it with a minimal DOM implementation.

import { BLOCK_LIMITS, isBlockKind } from "@its-alive/shared";
import { isImageDataUrl } from "@its-alive/shared/frame-protocol";
import type { FrameRenderer } from "./runtime.ts";

/** The element surface the Renderer uses. `E` is the element type itself, so a real HTMLElement (whose append takes any Node) fits. */
export interface RendererElement<E> {
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  append(...nodes: E[]): void;
  replaceChildren(...nodes: E[]): void;
  addEventListener(type: "click", listener: () => void): void;
}

export interface RendererDocument<E> {
  createElement(tagName: RendererTag): E;
}

/** The only elements the Renderer creates. */
export const RENDERER_TAGS = ["div", "h1", "p", "span", "meter", "ul", "li", "blockquote", "cite", "figure", "img", "button"] as const;
export type RendererTag = (typeof RENDERER_TAGS)[number];

/** Own data property, or undefined; never runs a getter. */
function own(record: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

/** Shown text: a string as is, a finite number in its shortest form, anything else as nothing. */
function shown(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/** The number of steps shake and glow intensity are drawn at. */
export const EFFECT_LEVELS = 10;

/** The drawn step for a shake or glow value: 0 for none, else round(value x EFFECT_LEVELS), at least 1. */
export function effectLevel(value: number | undefined): number {
  if (value === undefined || !(value > 0)) return 0;
  return Math.max(1, Math.min(EFFECT_LEVELS, Math.round(value * EFFECT_LEVELS)));
}

function unit(value: unknown): number | undefined {
  return typeof value === "number" && value >= BLOCK_LIMITS.unitMin && value <= BLOCK_LIMITS.unitMax ? value : undefined;
}

export function createRenderer<E extends RendererElement<E>>(document: RendererDocument<E>, root: E): FrameRenderer {
  const element = (tag: RendererTag, className: string, text?: string): E => {
    const node = document.createElement(tag);
    node.setAttribute("class", className);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const drawBlock = (block: object, images: Readonly<Record<string, string>>, onAction: (action: string) => void): E | undefined => {
    const kind = own(block, "kind");
    if (!isBlockKind(kind)) return undefined;
    let node: E;
    switch (kind) {
      case "title":
        node = element("h1", "block block-title", shown(own(block, "text")));
        break;
      case "text":
        node = element("p", "block block-text", shown(own(block, "text")));
        break;
      case "stat": {
        node = element("div", "block block-stat");
        node.append(element("span", "stat-label", shown(own(block, "label"))), element("span", "stat-value", shown(own(block, "value"))));
        const unitText = shown(own(block, "unit"));
        if (unitText !== "") node.append(element("span", "stat-unit", unitText));
        break;
      }
      case "meter": {
        node = element("div", "block block-meter");
        const value = unit(own(block, "value")) ?? 0;
        const meter = element("meter", "meter-bar");
        meter.setAttribute("min", "0");
        meter.setAttribute("max", "1");
        meter.setAttribute("value", String(value));
        node.append(element("span", "meter-label", shown(own(block, "label"))), meter, element("span", "meter-value", `${String(Math.round(value * 100))}%`));
        break;
      }
      case "list": {
        node = element("ul", "block block-list");
        const items = own(block, "items");
        if (Array.isArray(items)) {
          const count = Math.min(items.length, BLOCK_LIMITS.maxListItems);
          for (let i = 0; i < count; i++) node.append(element("li", "list-item", shown(own(items, String(i)))));
        }
        break;
      }
      case "quote": {
        node = element("blockquote", "block block-quote");
        node.append(element("p", "quote-text", shown(own(block, "text"))));
        const by = shown(own(block, "by"));
        if (by !== "") node.append(element("cite", "quote-by", by));
        break;
      }
      case "image": {
        node = element("figure", "block block-image");
        const src = own(block, "src");
        const alt = shown(own(block, "alt"));
        const supplied = typeof src === "string" && Object.hasOwn(images, src) ? images[src] : undefined;
        if (isImageDataUrl(supplied)) {
          const img = element("img", "image");
          img.setAttribute("alt", alt);
          img.setAttribute("src", supplied);
          node.append(img);
        } else {
          // No Page-supplied image: the alt text stands in, and nothing is requested.
          node.append(element("span", "image-missing", alt));
        }
        break;
      }
      case "button": {
        node = element("button", "block block-button", shown(own(block, "label")));
        node.setAttribute("type", "button");
        const action = own(block, "action");
        if (typeof action === "string") {
          node.addEventListener("click", () => {
            onAction(action);
          });
        }
        break;
      }
    }
    node.setAttribute("data-kind", kind);
    for (const effect of ["shake", "glow"] as const) {
      const value = unit(own(block, effect));
      const level = effectLevel(value);
      if (value !== undefined && level > 0) {
        node.setAttribute(`data-${effect}`, String(value));
        node.setAttribute(`data-${effect}-level`, String(level));
      }
    }
    return node;
  };

  return {
    render(blocks, images, mood, onAction) {
      const drawn: E[] = [];
      const count = Math.min(blocks.length, BLOCK_LIMITS.maxBlocks);
      for (let i = 0; i < count; i++) {
        const block = blocks[i];
        if (typeof block !== "object" || block === null) continue;
        const node = drawBlock(block, images, onAction);
        if (node !== undefined) drawn.push(node);
      }
      root.setAttribute("data-mood", mood);
      root.replaceChildren(...drawn);
    },
  };
}
