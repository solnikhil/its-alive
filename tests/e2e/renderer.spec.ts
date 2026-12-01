// The Renderer in real engines (task 27.2 with 27.1; tasks 19.4 and 19.2
// before them; R33.1-R33.7): the real Locked_Frame under the real
// Frame_Policy, driven through the real frame host on the end-to-end host
// page. In Chromium, WebKit and Firefox (playwright.config.ts):
//
// - all eight Block kinds are drawn, each with its own form, in each of the
//   three moods, and the moods differ in colour, type and motion;
// - every piece of Block text stays text (textContent only): hostile markup
//   in every text field creates no element;
// - images come only from the data: URLs the Page supplied, never from a
//   Block's src, and the frame requests nothing;
// - shake and glow animate in proportion to the value, 0 meaning none, and
//   under emulated prefers-reduced-motion nothing animates and both are drawn
//   as static styling of the same proportion;
// - a button's action reaches the Page over the Port.

import { expect, test, type Frame, type Page } from "@playwright/test";
import { MOODS, type Mood } from "@its-alive/shared";
import { RENDERER_TAGS } from "../../packages/frame/src/renderer.ts";
import { call, lockedFrame, openLab } from "./support/lab.ts";

const HOSTILE = '<img src=x onerror="parent.postMessage(1, \'*\')"><script>alert(1)</script>';
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const IMAGE_SRC = "https://images.metmuseum.org/CRDImages/ep/original/DT1567.jpg";

const ALL_KINDS = [
  { kind: "title", text: "Seismic Scribe" },
  { kind: "text", text: HOSTILE },
  { kind: "stat", label: "Magnitude", value: 4.2, unit: "M" },
  { kind: "meter", label: "Dread", value: 0.5 },
  { kind: "list", items: ["one", HOSTILE] },
  { kind: "quote", text: "I met a traveller", by: "Shelley" },
  { kind: "image", src: IMAGE_SRC, alt: "A wave" },
  { kind: "button", label: "Aftershock", action: "aftershock" },
];

/** Every text field of every kind carries markup. */
const HOSTILE_EVERYWHERE = [
  { kind: "title", text: HOSTILE },
  { kind: "text", text: HOSTILE },
  { kind: "stat", label: HOSTILE, value: HOSTILE, unit: HOSTILE },
  { kind: "meter", label: HOSTILE, value: 0.25 },
  { kind: "list", items: [HOSTILE, HOSTILE] },
  { kind: "quote", text: HOSTILE, by: HOSTILE },
  { kind: "image", src: IMAGE_SRC, alt: HOSTILE },
  { kind: "button", label: HOSTILE, action: "x" },
];

async function draw(page: Page, blocks: readonly unknown[], mood: Mood, images: Readonly<Record<string, string>> = { [IMAGE_SRC]: PIXEL }): Promise<Frame> {
  await call(page, "render", blocks, images, mood);
  const frame = lockedFrame(page);
  await expect.poll(() => frame.evaluate(([count, expected]) => document.querySelectorAll("main.creature > *").length === count && document.querySelector("main.creature")?.getAttribute("data-mood") === expected, [blocks.length, mood] as const)).toBe(true);
  return frame;
}

test("draws the eight Block kinds with text as text and the image from the supplied data: URL", async ({ page }) => {
  await openLab(page);
  const frame = await draw(page, ALL_KINDS, "ominous");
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

test("writes every Block text field with textContent only: markup in any field creates no element (R33.2)", async ({ page }) => {
  await openLab(page);
  const frame = await draw(page, HOSTILE_EVERYWHERE, "absurd", {});
  const found = await frame.evaluate((hostile) => {
    const main = document.querySelector("main.creature");
    const elements = [...(main?.querySelectorAll("*") ?? [])];
    // Leaves: every element with no element children holds only text nodes.
    const leaves = elements.filter((element) => element.children.length === 0);
    return {
      tags: [...new Set(elements.map((element) => element.tagName.toLowerCase()))].sort(),
      images: main?.querySelectorAll("img").length ?? -1,
      scripts: main?.querySelectorAll("script").length ?? -1,
      onerror: elements.filter((element) => element.hasAttribute("onerror")).length,
      hostileLeaves: leaves.filter((leaf) => leaf.textContent === hostile).length,
      nonTextChildren: leaves.flatMap((leaf) => [...leaf.childNodes]).filter((node) => node.nodeType !== Node.TEXT_NODE).length,
    };
  }, HOSTILE);
  for (const tag of found.tags) expect(RENDERER_TAGS as readonly string[]).toContain(tag);
  expect(found).toMatchObject({ images: 0, scripts: 0, onerror: 0, nonTextChildren: 0 });
  // title, text, stat label/value/unit, meter label, two list items, quote text and by, image alt (shown as text), button label.
  expect(found.hostileLeaves).toBe(12);
});

test("draws an image only from the Page-supplied data: URL; without one it shows the alt text and requests nothing (R33.3)", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await openLab(page);
  const before = requests.length;
  const frame = await draw(page, [{ kind: "image", src: IMAGE_SRC, alt: "missing picture" }, { kind: "image", src: PIXEL, alt: "a data: URL in the Block itself" }], "cute", {});
  expect(await frame.evaluate(() => [...document.querySelectorAll('[data-kind="image"]')].map((figure) => figure.textContent))).toEqual(["missing picture", "a data: URL in the Block itself"]);
  expect(await frame.evaluate(() => document.querySelectorAll("main img").length)).toBe(0);

  // A supplied URL that is not a data:image URL never reaches the Renderer: the frame refuses the whole message.
  await call(page, "render", [{ kind: "image", src: IMAGE_SRC, alt: "refused" }], { [IMAGE_SRC]: IMAGE_SRC }, "cute");
  await page.waitForTimeout(500);
  expect(await frame.evaluate(() => [document.querySelectorAll("main img").length, document.querySelector('[data-kind="image"]')?.textContent])).toEqual([0, "missing picture"]);

  await draw(page, [{ kind: "image", src: IMAGE_SRC, alt: "drawn" }], "cute", { [IMAGE_SRC]: PIXEL });
  const sources = await frame.evaluate(() => [...document.querySelectorAll("img")].map((img) => img.currentSrc || img.getAttribute("src")));
  expect(sources).toEqual([PIXEL]);
  expect(requests.slice(before)).toEqual([]);
});

/** The computed look of the creature root and its title in the current mood. */
async function look(frame: Frame): Promise<{ colour: string; background: string; type: string; titleType: string; accent: string; motion: string }> {
  return frame.evaluate(() => {
    const root = document.querySelector("main.creature");
    const title = document.querySelector('[data-kind="title"]');
    if (root === null || title === null) throw new Error("nothing drawn");
    const r = getComputedStyle(root);
    const t = getComputedStyle(title);
    return { colour: r.color, background: r.backgroundColor, type: r.fontFamily, titleType: t.fontFamily, accent: t.color, motion: r.animationName };
  });
}

test("draws the three moods with distinct colour, type and motion, all eight kinds in each (R33.1, R33.7)", async ({ page }) => {
  await openLab(page);
  const looks: Record<string, Awaited<ReturnType<typeof look>>> = {};
  for (const mood of MOODS) {
    const frame = await draw(page, ALL_KINDS, mood);
    looks[mood] = await look(frame);
    const forms = await frame.evaluate(() =>
      [...document.querySelectorAll("main.creature > *")].map((element) => {
        const s = getComputedStyle(element);
        return [element.tagName, s.display, s.fontSize, s.borderTopStyle, s.backgroundColor, s.fontStyle, s.paddingLeft].join("|");
      }),
    );
    expect(new Set(forms).size, `eight distinct forms in ${mood}`).toBe(8);
  }
  for (const field of ["colour", "background", "type", "titleType", "accent", "motion"] as const) {
    expect(new Set(MOODS.map((mood) => looks[mood]?.[field])).size, field).toBe(3);
  }
  expect(MOODS.map((mood) => looks[mood]?.motion)).toEqual(["creature-bob", "creature-loom", "creature-wobble"]);
});

const EFFECT_BLOCKS = [
  { kind: "text", text: "none", shake: 0, glow: 0 },
  { kind: "text", text: "a little", shake: 0.2, glow: 0.2 },
  { kind: "text", text: "more", shake: 0.6, glow: 0.6 },
  { kind: "text", text: "all", shake: 1, glow: 1 },
];

interface Effect {
  readonly animation: string;
  readonly shake: string;
  readonly glow: string;
  /** Rotation of the computed transform, in degrees; 0 for none. */
  readonly tilt: number;
  /** The first box-shadow's blur radius in px; 0 for none. */
  readonly halo: number;
}

async function effects(frame: Frame): Promise<Effect[]> {
  return frame.evaluate(() =>
    [...document.querySelectorAll("main.creature > *")].map((element) => {
      const s = getComputedStyle(element);
      const matrix = s.transform === "none" ? null : new DOMMatrixReadOnly(s.transform);
      const blur = /(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px/.exec(s.boxShadow);
      return {
        animation: s.animationName,
        shake: s.getPropertyValue("--shake").trim(),
        glow: s.getPropertyValue("--glow").trim(),
        tilt: matrix === null ? 0 : (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI,
        halo: blur === null ? 0 : Number(blur[3]),
      };
    }),
  );
}

test("animates shake and glow in proportion to the value, with 0 meaning none (R33.4)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openLab(page);
  const drawn = await effects(await draw(page, EFFECT_BLOCKS, "cute"));
  expect(drawn[0]).toMatchObject({ animation: "none", shake: "", glow: "" });
  expect(drawn.slice(1).map((effect) => [effect.animation, effect.shake, effect.glow])).toEqual([
    ["creature-shake, creature-glow", "0.2", "0.2"],
    ["creature-shake, creature-glow", "0.6", "0.6"],
    ["creature-shake, creature-glow", "1", "1"],
  ]);
});

test("under reduced motion nothing animates and shake and glow are static styling of the same proportion (R33.5)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLab(page);
  const frame = await draw(page, EFFECT_BLOCKS, "absurd");
  expect(await frame.evaluate(() => [...document.querySelectorAll("main.creature, main.creature *")].map((element) => getComputedStyle(element).animationName).filter((name) => name !== "none"))).toEqual([]);
  const drawn = await effects(frame);
  expect(drawn[0]).toMatchObject({ tilt: 0, halo: 0 });
  // A static tilt of -3 deg and a static halo of 24 px, each times the value.
  const values = [0.2, 0.6, 1];
  drawn.slice(1).forEach((effect, index) => {
    const value = values[index] ?? 0;
    expect(effect.tilt).toBeCloseTo(-3 * value, 1);
    expect(effect.halo).toBeCloseTo(24 * value, 0);
  });
  // The motion the same page shows without the preference, so the check above is not vacuous.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(() => frame.evaluate(() => getComputedStyle(document.querySelector("main.creature") ?? document.body).animationName)).toBe("creature-wobble");
});
