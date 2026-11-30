// The served Locked_Frame (task 19.4; R15.1-R15.4, R15.6): the real assets
// service sends /frame with the Frame_Policy verbatim, holding the hashes of
// the document it actually serves, as the only Content-Security-Policy; the
// Page embeds it with exactly sandbox="allow-scripts" and
// referrerpolicy="no-referrer".

import { expect, test } from "@playwright/test";
import { readFrameDocument } from "../../packages/frame/src/frame-document.ts";
import { FRAME_PATH, cspSha256, framePolicyFor } from "../../packages/frame/src/frame-policy.ts";
import { readFrameDelivery } from "../../scripts/lib/frame-delivery.ts";
import { call, headersFile, openLab } from "./support/lab.ts";

test("the frame is served with the Frame_Policy verbatim, hashing the served document", async ({ request }) => {
  const response = await request.get(FRAME_PATH, { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^text\/html/);
  const body = await response.text();
  const parts = readFrameDocument(body);
  const expected = framePolicyFor(await cspSha256(parts.script), await cspSha256(parts.style));

  const policies = response.headersArray().filter((header) => header.name.toLowerCase() === "content-security-policy");
  expect(policies.map((header) => header.value)).toEqual([expected]);
  // The same policy the committed _headers holds (R15.3 via _headers).
  const committed = readFrameDelivery(headersFile());
  expect(committed.reading?.scriptHash).toBe(await cspSha256(parts.script));
  expect(committed.reading?.styleHash).toBe(await cspSha256(parts.style));

  const headers = response.headers();
  expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
  expect(headers["cross-origin-embedder-policy"]).toBe("require-corp");
  expect(headers["cross-origin-resource-policy"]).toBe("same-origin");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("no-referrer");
});

test("/frame.html redirects to /frame, so the frame has one URL", async ({ request }) => {
  const response = await request.get("/frame.html", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toBe(FRAME_PATH);
});

test("the Page embeds the frame with exactly sandbox=allow-scripts and referrerpolicy=no-referrer", async ({ page }) => {
  await openLab(page);
  const attributes = await call(page, "iframeAttributes");
  expect(attributes).toEqual({ sandbox: "allow-scripts", referrerpolicy: "no-referrer", src: FRAME_PATH, title: "The lab's locked frame" });
});

test("the host page itself runs under the app CSP, not the Frame_Policy", async ({ request }) => {
  const response = await request.get("/e2e/");
  const policies = response.headersArray().filter((header) => header.name.toLowerCase() === "content-security-policy");
  expect(policies).toHaveLength(1);
  expect(policies[0]?.value).toContain("frame-src 'self'");
  expect(policies[0]?.value).toContain("frame-ancestors 'none'");
});
