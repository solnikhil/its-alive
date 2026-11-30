// Test support: a minimal DOM for driving the Renderer in Node (no DOM
// library is installable offline in this repository's sandbox). It
// implements the RendererDocument/RendererElement surface with real
// behaviour: an element tree, attributes, text nodes, textContent as the DOM
// defines it (setting it replaces the children with one text node; reading
// it concatenates the descendants' text), click listeners, and a serialiser
// that escapes text and attribute values as an HTML serialiser does.
//
// Every markup-writing API (innerHTML, outerHTML, insertAdjacentHTML) throws
// when used, so a Renderer test fails if the Renderer ever reaches for one.
// The Playwright renderer spec checks the same in real engines.

import type { RendererDocument, RendererElement, RendererTag } from "../renderer.ts";

class MiniText {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

const ATTRIBUTE_NAME = /^[a-z][a-z0-9-]*$/;

function escapeText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttribute(text: string): string {
  return escapeText(text).replaceAll('"', "&quot;");
}

export class MiniElement implements RendererElement<MiniElement> {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  children: (MiniElement | MiniText)[] = [];
  private readonly clickListeners: (() => void)[] = [];

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get textContent(): string {
    return this.children.map((child) => (child instanceof MiniText ? child.text : child.textContent)).join("");
  }

  set textContent(value: string | null) {
    this.children = value === null || value === "" ? [] : [new MiniText(value)];
  }

  setAttribute(name: string, value: string): void {
    if (!ATTRIBUTE_NAME.test(name)) throw new Error(`invalid attribute name ${JSON.stringify(name)}`);
    if (typeof value !== "string") throw new TypeError(`attribute ${name} must be a string`);
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: MiniElement[]): void {
    for (const node of nodes) {
      if (!(node instanceof MiniElement)) throw new TypeError("append takes elements only in this test DOM");
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: MiniElement[]): void {
    this.children = [];
    this.append(...nodes);
  }

  addEventListener(type: string, listener: () => void): void {
    if (type !== "click") throw new Error(`unexpected listener type ${type}`);
    this.clickListeners.push(listener);
  }

  click(): void {
    for (const listener of this.clickListeners) listener();
  }

  /** Child elements (not text). */
  elements(): MiniElement[] {
    return this.children.filter((child): child is MiniElement => child instanceof MiniElement);
  }

  /** Every descendant element, depth first. */
  descendants(): MiniElement[] {
    return this.elements().flatMap((child) => [child, ...child.descendants()]);
  }

  serialize(): string {
    const attributes = [...this.attributes].map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join("");
    const inner = this.children.map((child) => (child instanceof MiniText ? escapeText(child.text) : child.serialize())).join("");
    return this.tagName === "img" ? `<img${attributes}>` : `<${this.tagName}${attributes}>${inner}</${this.tagName}>`;
  }

  get innerHTML(): never {
    throw new Error("the Renderer must not read innerHTML");
  }
  set innerHTML(_value: string) {
    throw new Error("the Renderer must not write innerHTML");
  }
  get outerHTML(): never {
    throw new Error("the Renderer must not read outerHTML");
  }
  set outerHTML(_value: string) {
    throw new Error("the Renderer must not write outerHTML");
  }
  insertAdjacentHTML(): never {
    throw new Error("the Renderer must not use insertAdjacentHTML");
  }
}

export class MiniDocument implements RendererDocument<MiniElement> {
  readonly created: string[] = [];

  createElement(tagName: RendererTag): MiniElement {
    this.created.push(tagName);
    return new MiniElement(tagName);
  }
}
