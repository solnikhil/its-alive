// The Page and frame channel in real engines (task 19.4; R17.1-R17.4): the
// Page transfers one Port only for a "ready" from the frame's own window
// with origin "null", ignores every other window message, and after the
// transfer neither side listens to window messages.

import { expect, test } from "@playwright/test";
import { HOST_PATH, call, fixture, lockedFrame, openLab, run } from "./support/lab.ts";
import { E2E_API_KEY } from "./host/api.ts";

test("in the production order the frame's one ready gets exactly one Port", async ({ page }) => {
  await openLab(page);
  expect(await call(page, "transfers")).toBe(1);
  expect(await call(page, "isConnected")).toBe(true);
  expect(await run(page, fixture("good"))).toMatchObject({ status: "ran" });
});

test("ready from the Page's own window (wrong source, wrong origin) and other words are ignored; the frame's ready is accepted once", async ({ page }) => {
  await page.goto(HOST_PATH);
  await page.waitForFunction((key) => key in window, E2E_API_KEY);
  // The frame loads and posts its ready before any host listens, so that ready goes unanswered.
  await call(page, "mountFrameOnly");
  await call(page, "attachHost");

  await call(page, "postReadyFromPage");
  const frame = lockedFrame(page);
  // From the frame's own window, origin "null", but not the word "ready".
  await frame.evaluate(() => {
    window.parent.postMessage({ type: "ready" }, "*");
    window.parent.postMessage("READY", "*");
    window.parent.postMessage("port", "*");
  });
  await page.waitForTimeout(500);
  expect(await call(page, "transfers")).toBe(0);
  expect(await call(page, "isConnected")).toBe(false);

  // The frame window's "ready" from origin "null" is the one accepted (R17.2).
  await frame.evaluate(() => {
    window.parent.postMessage("ready", "*");
  });
  await expect.poll(() => call(page, "transfers")).toBe(1);
  expect(await call(page, "isConnected")).toBe(true);

  // A second ready, from the frame or from the Page, is ignored (R17.3).
  await frame.evaluate(() => {
    window.parent.postMessage("ready", "*");
  });
  await call(page, "postReadyFromPage");
  await page.waitForTimeout(500);
  expect(await call(page, "transfers")).toBe(1);
  expect(await run(page, fixture("good"))).toMatchObject({ status: "ran", record: { fetchLog: ["A", "B"] } });
});

test("after the transfer the frame ignores a second Port, so a forged channel cannot run code (R17.4)", async ({ page }) => {
  await openLab(page);
  const forged = await call(page, "forgePortToFrame", fixture("good"), 1_500);
  expect(forged.replies).toEqual([]);
  // The real Port still works, and the forged init did not replace the creature.
  expect(await run(page, fixture("good"))).toMatchObject({ status: "ran", record: { fetchLog: ["A", "B"], faults: [] } });
});
