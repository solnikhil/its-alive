// The basic Renderer in real engines (task 19.4 with 19.2; R33.2, R33.3,
// R33.6): Block text stays text, images come only from the Page-supplied
// data: URL, and a button's action reaches the Page over the Port.

import { expect, test } from "@playwright/test";
import { call, lockedFrame, openLab } from "./support/lab.ts";

const HOSTILE = '<img src=x onerror="parent.postMessage(1, \'*\')"><script>alert(1)</script>';
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const IMAGE_SRC = "https://images.metmuseum.org/CRDImages/ep/original/DT1567.jpg";

test("draws the eight Block kinds with text as text and the image from the supplied data: URL", async ({ page }) => {
  await openLab(page);
  await call(
    page,
    "render",
    [
      { kind: "title", text: "Seismic Scribe" },
      { kind: "text", text: HOSTILE },
      { kind: "stat", label: "Magnitude", value: 4.2, unit: "M" },
      { kind: "meter", label: "Dread", value: 0.5 },
      { kind: "list", items: ["one", HOSTILE] },
      { kind: "quote", text: "I met a traveller", by: "Shelley" },
      { kind: "image", src: IMAGE_SRC, alt: "A wave" },
      { kind: "button", label: "Aftershock", action: "aftershock" },
    ],
    { [IMAGE_SRC]: PIXEL },
    "ominous",
  );
  const frame = lockedFrame(page);
  await expect.poll(() => frame.evaluate(() => document.querySelectorAll("main.creature > *").length)).toBe(8);
  const drawn = await frame.evaluate(() => ({
    kinds: [...document.querySelectorAll("main.creature > *")].map((element) => element.getAttribute("data-kind")),
    text: document.querySelector('[data-kind="text"]')?.textContent,
    scripts: document.querySelectorAll("main script").length,
    images: [...document.querySelectorAll("main img")].map((img) => [img.getAttribute("src"), img.getAttribute("alt")]),
  }));
  expect(drawn).toEqual({
    kinds: ["title", "text", "stat", "meter", "list", "quote", "image", "button"],
    text: HOSTILE,
    scripts: 0,
    images: [[PIXEL, "A wave"]],
  });

  await frame.click('[data-kind="button"]');
  await expect.poll(() => call(page, "actions")).toEqual(["aftershock"]);
});

test("an image Block without a supplied data: URL shows its alt text and requests nothing", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await openLab(page);
  const before = requests.length;
  await call(page, "render", [{ kind: "image", src: IMAGE_SRC, alt: "missing picture" }], {}, "cute");
  const frame = lockedFrame(page);
  await expect.poll(() => frame.evaluate(() => document.querySelector('[data-kind="image"]')?.textContent)).toBe("missing picture");
  expect(await frame.evaluate(() => document.querySelectorAll("main img").length)).toBe(0);
  expect(requests.slice(before)).toEqual([]);
});
