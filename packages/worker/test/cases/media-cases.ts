// GET /api/media through the real router (task 12.3), shared by
// src/media.test.ts (Node, node:sqlite D1) and src/media.runtime.test.ts
// (workerd, local D1). Runs are created through /api/run with the
// Fossils as upstream answers, so their stored samples hold the real image
// URLs of Met Museum and Dog CEO.

import { getCatalogEntry, UPSTREAM_USER_AGENT, type CatalogEntry, type RunResponse } from "@its-alive/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_IMAGE_BYTES } from "../../src/media.ts";
import { catalogAnswer, GIF_1X1, imageUpstream, PNG_1X1, streamedBody, hangUntilAborted, trimmedFossilBody } from "../upstream-spy.ts";
import { expectApiError, openLab, type Lab, type WorkerHarness } from "./lab.ts";

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

const DOG = entry("dog-ceo");
const MET = entry("met-museum");
const CLEVELAND = entry("cleveland-art");
const USGS = entry("usgs-earthquakes");
const FRANKFURTER = entry("frankfurter");

const DOG_IMAGE = (trimmedFossilBody(DOG) as { message: string }).message;
const MET_IMAGE = (trimmedFossilBody(MET) as { primaryImageSmall: string }).primaryImageSmall;
const CLEVELAND_IMAGES = JSON.stringify(trimmedFossilBody(CLEVELAND)).match(/https:\/\/openaccess-cdn\.clevelandart\.org\/[^"]+/g) ?? [];

async function newRun(lab: Lab, a: CatalogEntry, b: CatalogEntry): Promise<string> {
  const response = await lab.postRun({ a: a.id, b: b.id });
  expect(response.status).toBe(200);
  const body: RunResponse = await response.json();
  // The next Run must not be held back by the 1 s host spacing.
  lab.clock.advance(1000);
  return body.runId;
}

async function storedImages(lab: Lab): Promise<{ run_id: string; url: string; size: number }[]> {
  const { results } = await lab.db.prepare("SELECT run_id, url, length(bytes) AS size FROM images ORDER BY run_id, url").all<{ run_id: string; url: string; size: number }>();
  return results;
}

async function bytesOf(response: Response): Promise<number[]> {
  return Array.from(new Uint8Array(await response.arrayBuffer()));
}

export function defineMediaCases(harness: WorkerHarness): void {
  let lab: Lab;
  let runId: string;

  beforeEach(async () => {
    lab = await openLab(harness);
    lab.upstream.answer = catalogAnswer([DOG, MET, CLEVELAND, USGS, FRANKFURTER]);
    runId = await newRun(lab, DOG, MET);
    lab.images.answer = () => imageUpstream(PNG_1X1);
  });

  it("starts from samples that hold the real image URLs", () => {
    expect(DOG_IMAGE).toMatch(/^https:\/\/images\.dog\.ceo\//);
    expect(MET_IMAGE).toMatch(/^https:\/\/images\.metmuseum\.org\//);
    expect(CLEVELAND_IMAGES.length).toBeGreaterThan(0);
  });

  describe("an allowed image (R11.4, R12.1, R12.4)", () => {
    it("is fetched once with the polite User-Agent and no redirects, returned, and stored by Run_Id and URL", async () => {
      const response = await lab.getMedia(runId, DOG_IMAGE);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/png");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(await bytesOf(response)).toEqual(Array.from(PNG_1X1));
      expect(lab.images.urls).toEqual([DOG_IMAGE]);
      const [call] = lab.images.calls;
      expect(call?.headers.get("User-Agent")).toBe(UPSTREAM_USER_AGENT);
      expect(call?.init?.redirect).toBe("manual");
      expect(call?.init?.signal).toBeInstanceOf(AbortSignal);
      expect(await storedImages(lab)).toEqual([{ run_id: runId, url: DOG_IMAGE, size: PNG_1X1.length }]);
    });

    it("is served from the stored bytes on a repeat request, with no second upstream request", async () => {
      lab.images.answer = () => imageUpstream(GIF_1X1, "image/gif; charset=binary");
      expect((await lab.getMedia(runId, MET_IMAGE)).status).toBe(200);
      lab.images.answer = () => imageUpstream(PNG_1X1);
      const again = await lab.getMedia(runId, MET_IMAGE);
      expect(again.status).toBe(200);
      expect(again.headers.get("Content-Type")).toBe("image/gif");
      expect(await bytesOf(again)).toEqual(Array.from(GIF_1X1));
      expect(lab.images.urls).toEqual([MET_IMAGE]);
    });

    it("keeps one copy per Run: the same URL in another Run is fetched and stored under that Run", async () => {
      const otherRun = await newRun(lab, MET, DOG);
      expect((await lab.getMedia(runId, DOG_IMAGE)).status).toBe(200);
      expect((await lab.getMedia(otherRun, DOG_IMAGE)).status).toBe(200);
      expect(lab.images.urls).toEqual([DOG_IMAGE, DOG_IMAGE]);
      expect((await storedImages(lab)).map((row) => [row.run_id, row.url]).sort()).toEqual(
        [
          [runId, DOG_IMAGE],
          [otherRun, DOG_IMAGE],
        ].sort(),
      );
    });
  });

  describe("403 with no upstream request and nothing stored (R11.4, R11.5, R12.3)", () => {
    const forbidden: [string, () => { run: () => Promise<string> | string; url: string }][] = [
      ["a host outside every allow-list", () => ({ run: () => runId, url: "https://evil.test/a.jpg" })],
      ["an allowed host with a URL that is in no sample", () => ({ run: () => runId, url: "https://images.dog.ceo/breeds/beagle/not-in-the-sample.jpg" })],
      ["a sample URL with its case changed", () => ({ run: () => runId, url: DOG_IMAGE.replace("https://images.dog.ceo", "https://IMAGES.dog.ceo") })],
      ["a sample URL with a query added", () => ({ run: () => runId, url: `${DOG_IMAGE}?x=1` })],
      ["a sample URL with an explicit port", () => ({ run: () => runId, url: DOG_IMAGE.replace("images.dog.ceo", "images.dog.ceo:443") })],
      ["a sample URL over http", () => ({ run: () => runId, url: DOG_IMAGE.replace("https:", "http:") })],
      ["another entry's image, from a Run without that entry", () => ({ run: () => runId, url: CLEVELAND_IMAGES[0] ?? "" })],
      ["an unknown Run", () => ({ run: () => "0123456789abcdef0123456789abcdef", url: DOG_IMAGE })],
      ["a Run whose entries allow no image hosts", () => ({ run: () => newRun(lab, USGS, FRANKFURTER), url: DOG_IMAGE })],
    ];

    for (const [name, arrange] of forbidden) {
      it(`refuses ${name}`, async () => {
        const { run, url } = arrange();
        const id = await run();
        await expectApiError(await lab.getMedia(id, url), "media-forbidden");
        expect(lab.images.calls).toEqual([]);
        expect(await storedImages(lab)).toEqual([]);
      });
    }

    it("refuses an abandoned Run", async () => {
      await lab.db.prepare("UPDATE runs SET state = 'abandoned' WHERE run_id = ?1").bind(runId).run();
      await expectApiError(await lab.getMedia(runId, DOG_IMAGE), "media-forbidden");
      expect(lab.images.calls).toEqual([]);
    });
  });

  describe("refused images store nothing (R12.2)", () => {
    const refusals: [string, () => Response | Promise<Response>, string][] = [
      ["a non-image content type", () => imageUpstream(PNG_1X1, "text/html; charset=utf-8"), "not-an-image"],
      ["no content type", () => new Response(PNG_1X1, { status: 200 }), "not-an-image"],
      ["an SVG, which can carry script", () => imageUpstream(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), "image/svg+xml"), "not-an-image"],
      ["image bytes that are not an image", () => imageUpstream(new TextEncoder().encode("<html>not a picture</html>"), "image/png"), "not-an-image"],
      ["a declared length over 1.5 MB", () => imageUpstream(PNG_1X1, "image/png", { headers: { "Content-Length": String(MAX_IMAGE_BYTES + 1) } }), "too-large"],
      ["a streamed body over 1.5 MB with no declared length", () => new Response(streamedBody(PNG_1X1, MAX_IMAGE_BYTES + 1), { headers: { "Content-Type": "image/png" } }), "too-large"],
      ["an error status", () => new Response("missing", { status: 404, statusText: "Not Found" }), "upstream-status"],
      ["a redirect, which is not followed", () => new Response(null, { status: 302, headers: { Location: "https://evil.test/a.png" } }), "upstream-status"],
      ["a network error", () => Promise.reject(new TypeError("fetch failed")), "network"],
    ];

    for (const [name, answer, reason] of refusals) {
      it(`refuses ${name}`, async () => {
        lab.images.answer = answer;
        const error = await expectApiError(await lab.getMedia(runId, DOG_IMAGE), "media-unavailable");
        expect(error.reason).toBe(reason);
        expect(lab.images.urls).toEqual([DOG_IMAGE]);
        expect(await storedImages(lab)).toEqual([]);
      });
    }

    it("refuses an image that does not arrive within the deadline", async () => {
      lab.images.answer = (_url, init) => hangUntilAborted(init);
      const error = await expectApiError(await lab.getMedia(runId, DOG_IMAGE), "media-unavailable");
      expect(error.reason).toBe("timeout");
      expect(await storedImages(lab)).toEqual([]);
    });

    it("accepts an image of exactly 1.5 MB", async () => {
      lab.images.answer = () => new Response(streamedBody(PNG_1X1, MAX_IMAGE_BYTES), { headers: { "Content-Type": "image/png" } });
      const response = await lab.getMedia(runId, DOG_IMAGE);
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBe(MAX_IMAGE_BYTES);
      expect(await storedImages(lab)).toEqual([{ run_id: runId, url: DOG_IMAGE, size: MAX_IMAGE_BYTES }]);
    });
  });
}
