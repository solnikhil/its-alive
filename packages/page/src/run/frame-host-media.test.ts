// Images for the Locked_Frame (task 19.3; R12.5): the Media_Proxy request,
// the at-most-512-px scaling arithmetic and the canvas calls, with the
// browser's fetch, createImageBitmap and canvas injected.

import { describe, expect, it } from "vitest";
import type { DecodedImage, ScalingCanvas } from "./frame-host-media.ts";
import { MEDIA_MAX_SIDE, MEDIA_RETRY_DELAY_MS, imageSources, loadFrameImages, mediaRequestPath, scaleToDataUrl, scaledSize } from "./frame-host-media.ts";

describe("mediaRequestPath", () => {
  it("asks the same-origin Media_Proxy with the Run_Id and the encoded image URL", () => {
    expect(mediaRequestPath("run-1", "https://images.dog.ceo/breeds/hound/a b.jpg?x=1&y=2")).toBe(
      "/api/media?runId=run-1&url=https%3A%2F%2Fimages.dog.ceo%2Fbreeds%2Fhound%2Fa%20b.jpg%3Fx%3D1%26y%3D2",
    );
    expect(mediaRequestPath("a&b=c", "u")).toBe("/api/media?runId=a%26b%3Dc&url=u");
  });
});

describe("scaledSize (R12.5)", () => {
  it.each([
    [1024, 768, { width: 512, height: 384 }],
    [768, 1024, { width: 384, height: 512 }],
    [512, 512, { width: 512, height: 512 }],
    [300, 200, { width: 300, height: 200 }],
    [4000, 10, { width: 512, height: 1 }],
    [10_000, 1, { width: 512, height: 1 }],
    [513, 513, { width: 512, height: 512 }],
  ])("%i × %i becomes %o", (width, height, expected) => {
    expect(scaledSize(width, height)).toEqual(expected);
  });

  it("refuses sizes that are not positive and finite", () => {
    for (const [width, height] of [
      [0, 10],
      [10, -1],
      [Number.NaN, 10],
      [Number.POSITIVE_INFINITY, 10],
    ] as const) {
      expect(scaledSize(width, height)).toBeUndefined();
    }
  });

  it("keeps the longer side at most 512, never scales up, keeps the aspect ratio within rounding", () => {
    const sides = [1, 2, 3, 7, 100, 255, 256, 511, 512, 513, 640, 1000, 1023, 1024, 1920, 3000, 4999, 8192, 12_345, 20_000];
    for (const width of sides) {
      for (const height of sides) {
        const size = scaledSize(width, height);
        expect(size).toBeDefined();
        if (size === undefined) continue;
        const longer = Math.max(size.width, size.height);
        expect(longer).toBeLessThanOrEqual(MEDIA_MAX_SIDE);
        expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(1);
        expect(size.width).toBeLessThanOrEqual(width);
        expect(size.height).toBeLessThanOrEqual(height);
        if (Math.max(width, height) > MEDIA_MAX_SIDE) expect(longer).toBe(MEDIA_MAX_SIDE);
        // Rounding moves each side by at most one pixel from the exact scaled value.
        const factor = Math.min(1, MEDIA_MAX_SIDE / Math.max(width, height));
        expect(Math.abs(size.width - width * factor)).toBeLessThanOrEqual(1);
        expect(Math.abs(size.height - height * factor)).toBeLessThanOrEqual(1);
      }
    }
  });
});

class Bitmap implements DecodedImage {
  readonly width: number;
  readonly height: number;
  closed = false;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  close(): void {
    this.closed = true;
  }
}

interface RecordingCanvas extends ScalingCanvas<Bitmap> {
  readonly draws: [Bitmap, number, number, number, number][];
}

function recordingCanvas(dataUrl = "data:image/png;base64,iVBORw0KGgo="): RecordingCanvas {
  const draws: [Bitmap, number, number, number, number][] = [];
  const canvas: RecordingCanvas = {
    width: 300,
    height: 150,
    draws,
    getContext: () => ({
      drawImage: (image, x, y, width, height) => {
        draws.push([image, x, y, width, height]);
      },
    }),
    toDataURL: () => `${dataUrl}#${String(canvas.width)}x${String(canvas.height)}`,
  };
  return canvas;
}

describe("scaleToDataUrl", () => {
  it("sizes the canvas to the scaled size, draws the whole image into it and returns its PNG data: URL", () => {
    const canvases: RecordingCanvas[] = [];
    const image = new Bitmap(2048, 1024);
    const url = scaleToDataUrl(image, () => {
      const canvas = recordingCanvas();
      canvases.push(canvas);
      return canvas;
    });
    expect(url).toBe("data:image/png;base64,iVBORw0KGgo=#512x256");
    expect(canvases).toHaveLength(1);
    expect(canvases[0]?.draws).toEqual([[image, 0, 0, 512, 256]]);
  });

  it("returns undefined for a canvas without a 2D context or a canvas that does not give a data:image URL", () => {
    const image = new Bitmap(10, 10);
    expect(scaleToDataUrl(image, () => ({ ...recordingCanvas(), getContext: () => null }))).toBeUndefined();
    expect(scaleToDataUrl(image, () => recordingCanvas("data:,"))).toBeUndefined();
    expect(scaleToDataUrl(new Bitmap(0, 0), () => recordingCanvas())).toBeUndefined();
  });
});

describe("loadFrameImages", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  function deps(responses: Record<string, () => Response | Promise<Response>>, size: [number, number] = [1024, 512]) {
    const requests: { path: string; init: RequestInit }[] = [];
    const bitmaps: Bitmap[] = [];
    const sleeps: number[] = [];
    return {
      requests,
      bitmaps,
      sleeps,
      sleep: (ms: number): Promise<void> => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      fetch: async (path: string, init: RequestInit): Promise<Response> => {
        requests.push({ path, init });
        const url = decodeURIComponent(path.slice(path.indexOf("&url=") + 5));
        const respond = responses[url];
        if (respond === undefined) throw new TypeError("Failed to fetch");
        return respond();
      },
      decode: (bytes: Blob): Promise<Bitmap> => {
        if (bytes.size === 0) return Promise.reject(new Error("The source image could not be decoded."));
        const bitmap = new Bitmap(size[0], size[1]);
        bitmaps.push(bitmap);
        return Promise.resolve(bitmap);
      },
      createCanvas: () => recordingCanvas(),
    };
  }

  it("fetches each distinct image once through /api/media and keys the scaled data: URL by the Block's src", async () => {
    const d = deps({ "https://images.dog.ceo/a.jpg": () => new Response(PNG, { headers: { "content-type": "image/jpeg" } }) });
    const result = await loadFrameImages("run-9", ["https://images.dog.ceo/a.jpg", "https://images.dog.ceo/a.jpg"], d);
    expect(d.requests).toEqual([{ path: mediaRequestPath("run-9", "https://images.dog.ceo/a.jpg"), init: { method: "GET", credentials: "same-origin", cache: "no-store" } }]);
    expect({ ...result.images }).toEqual({ "https://images.dog.ceo/a.jpg": "data:image/png;base64,iVBORw0KGgo=#512x256" });
    expect(result.failures).toEqual([]);
    expect(d.bitmaps.every((bitmap) => bitmap.closed)).toBe(true);
  });

  it("leaves out an image the proxy refuses, answers with a non-image, cannot be decoded or cannot be reached, and says why", async () => {
    const d = deps({
      "https://x.test/forbidden.jpg": () => new Response("forbidden", { status: 403 }),
      "https://x.test/page.html": () => new Response("<html>", { headers: { "content-type": "text/html" } }),
      "https://x.test/untyped": () => new Response(PNG),
      "https://x.test/empty.png": () => new Response(new Uint8Array(0), { headers: { "content-type": "image/png" } }),
      "https://x.test/ok.png": () => new Response(PNG, { headers: { "content-type": "image/png" } }),
    });
    const result = await loadFrameImages("r", ["https://x.test/forbidden.jpg", "https://x.test/page.html", "https://x.test/untyped", "https://x.test/empty.png", "https://x.test/offline.png", "https://x.test/ok.png"], d);
    expect(Object.keys(result.images)).toEqual(["https://x.test/ok.png"]);
    expect(result.failures.map((failure) => [failure.src, failure.reason])).toEqual([
      ["https://x.test/forbidden.jpg", "http"],
      ["https://x.test/page.html", "not-image"],
      ["https://x.test/untyped", "not-image"],
      ["https://x.test/empty.png", "decode"],
      ["https://x.test/offline.png", "network"],
    ]);
    expect(result.failures[0]?.detail).toMatch(/^the Server answered 403 for \/api\/media\?runId=/);
    // Only the unreachable image was tried twice; the 403 and the others once.
    const tries = (url: string): number => d.requests.filter((request) => request.path === mediaRequestPath("r", url)).length;
    expect(tries("https://x.test/forbidden.jpg")).toBe(1);
    expect(tries("https://x.test/offline.png")).toBe(2);
    expect(d.requests).toHaveLength(7);
  });

  describe("one retry (found on the deployed site: one 502 timeout, then a sub-second success)", () => {
    const OK = (): Response => new Response(PNG, { headers: { "content-type": "image/png" } });
    /** Answers each request with the next of `answers`; a string throws as a network failure. */
    const sequence = (answers: readonly (number | "throw" | "ok")[]) => {
      let n = 0;
      return (): Response => {
        const answer = answers[Math.min(n, answers.length - 1)];
        n += 1;
        if (answer === "throw") throw new TypeError("Failed to fetch");
        if (answer === "ok" || answer === undefined) return OK();
        return new Response(JSON.stringify({ error: { code: "media-unavailable", reason: "timeout" } }), { status: answer, headers: { "content-type": "application/json" } });
      };
    };

    it.each([502, 504])("retries an image once after a short delay when the Server answers %i, with the same request", async (status) => {
      const d = deps({ "https://x.test/art.jpg": sequence([status, "ok"]) });
      const result = await loadFrameImages("run-1", ["https://x.test/art.jpg"], d);
      expect(Object.keys(result.images)).toEqual(["https://x.test/art.jpg"]);
      expect(result.failures).toEqual([]);
      const path = mediaRequestPath("run-1", "https://x.test/art.jpg");
      const init = { method: "GET", credentials: "same-origin", cache: "no-store" };
      expect(d.requests).toEqual([
        { path, init },
        { path, init },
      ]);
      expect(d.sleeps).toEqual([MEDIA_RETRY_DELAY_MS]);
    });

    it("retries an image once when the fetch throws", async () => {
      const d = deps({ "https://x.test/art.jpg": sequence(["throw", "ok"]) });
      const result = await loadFrameImages("run-1", ["https://x.test/art.jpg"], d);
      expect(Object.keys(result.images)).toEqual(["https://x.test/art.jpg"]);
      expect(d.requests).toHaveLength(2);
      expect(d.sleeps).toEqual([MEDIA_RETRY_DELAY_MS]);
    });

    it("never retries a 403: the proxy refused the URL", async () => {
      const d = deps({ "https://x.test/art.jpg": sequence([403, "ok"]) });
      const result = await loadFrameImages("run-1", ["https://x.test/art.jpg"], d);
      expect(result.images).toEqual({});
      expect(result.failures.map((failure) => [failure.reason, failure.detail.slice(0, 26)])).toEqual([["http", "the Server answered 403 fo"]]);
      expect(d.requests).toHaveLength(1);
      expect(d.sleeps).toEqual([]);
    });

    it("tries at most twice: a second 502, 504 or network failure leaves the image out with its reason", async () => {
      const d = deps({
        "https://x.test/a.jpg": sequence([502, 502, "ok"]),
        "https://x.test/b.jpg": sequence([504, "throw", "ok"]),
        "https://x.test/c.jpg": sequence(["throw", 504, "ok"]),
      });
      const result = await loadFrameImages("run-1", ["https://x.test/a.jpg", "https://x.test/b.jpg", "https://x.test/c.jpg"], d);
      expect(result.images).toEqual({});
      expect(result.failures.map((failure) => [failure.src, failure.reason])).toEqual([
        ["https://x.test/a.jpg", "http"],
        ["https://x.test/b.jpg", "network"],
        ["https://x.test/c.jpg", "http"],
      ]);
      expect(result.failures[0]?.detail).toMatch(/^the Server answered 502 /);
      expect(result.failures[2]?.detail).toMatch(/^the Server answered 504 /);
      expect(d.requests).toHaveLength(6);
      expect(d.sleeps).toEqual([MEDIA_RETRY_DELAY_MS, MEDIA_RETRY_DELAY_MS, MEDIA_RETRY_DELAY_MS]);
    });

    it("does not retry other failures: a 500, a non-image answer", async () => {
      const d = deps({
        "https://x.test/a.jpg": sequence([500, "ok"]),
        "https://x.test/page.html": () => new Response("<html>", { headers: { "content-type": "text/html" } }),
      });
      const result = await loadFrameImages("run-1", ["https://x.test/a.jpg", "https://x.test/page.html"], d);
      expect(result.failures.map((failure) => failure.reason)).toEqual(["http", "not-image"]);
      expect(d.requests).toHaveLength(2);
      expect(d.sleeps).toEqual([]);
    });
  });

  it("closes a decoded image even when drawing it fails", async () => {
    const d = { ...deps({ "https://x.test/a.png": () => new Response(PNG, { headers: { "content-type": "image/png" } }) }) };
    const throwing = {
      ...d,
      createCanvas: (): ScalingCanvas<Bitmap> => {
        throw new Error("canvas exhausted");
      },
    };
    const result = await loadFrameImages("r", ["https://x.test/a.png"], throwing);
    expect(result.failures).toEqual([{ src: "https://x.test/a.png", reason: "draw", detail: "canvas exhausted" }]);
    expect(d.bitmaps.map((bitmap) => bitmap.closed)).toEqual([true]);
  });
});

describe("imageSources", () => {
  it("lists the src of every image Block, reading own data properties only", () => {
    let getterRan = false;
    const trap = Object.defineProperty({ kind: "image" }, "src", {
      enumerable: true,
      get() {
        getterRan = true;
        return "https://x.test/trap.png";
      },
    });
    expect(imageSources([{ kind: "title", text: "x" }, { kind: "image", src: "https://x.test/a.png", alt: "a" }, null, trap, { kind: "image", src: 4 }, { kind: "image", src: "https://x.test/b.png" }])).toEqual([
      "https://x.test/a.png",
      "https://x.test/b.png",
    ]);
    expect(getterRan).toBe(false);
  });
});
