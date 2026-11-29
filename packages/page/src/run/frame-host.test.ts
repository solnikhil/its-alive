// The placeholder Page shell's Locked_Frame embed (task 14.2, R15.2): React
// renders exactly sandbox="allow-scripts", referrerpolicy="no-referrer" and
// src="/frame" (plus the accessible title), and nothing else.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LockedFrame } from "./frame-host.ts";

describe("LockedFrame", () => {
  it("renders the exact Locked_Frame embed", () => {
    expect(renderToStaticMarkup(createElement(LockedFrame, { title: "The lab's locked frame" }))).toBe(
      '<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" src="/frame" title="The lab&#x27;s locked frame"></iframe>',
    );
  });
});
