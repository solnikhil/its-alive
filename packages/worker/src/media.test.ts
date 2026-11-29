// The Media_Proxy (tasks 12.1, 12.3): its pure parts, then GET /api/media in
// Node against the node:sqlite D1. The endpoint cases also run inside
// workerd in media.runtime.test.ts.

import { describe, expect, it } from "vitest";
import { defineMediaCases } from "../test/cases/media-cases.ts";
import { nodeHarness } from "../test/node-harness.ts";
import { GIF_1X1, PNG_1X1 } from "../test/upstream-spy.ts";
import { blobBytes, imageResponse, isImageContentType, sniffImageType } from "./media.ts";

const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));

describe("sniffImageType", () => {
  it("names JPEG, PNG, GIF, WebP and AVIF by their signatures", () => {
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toBe("image/jpeg");
    expect(sniffImageType(PNG_1X1)).toBe("image/png");
    expect(sniffImageType(GIF_1X1)).toBe("image/gif");
    expect(sniffImageType(Uint8Array.from([...ascii("GIF87a"), 1, 0]))).toBe("image/gif");
    expect(sniffImageType(Uint8Array.from([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP8 ")]))).toBe("image/webp");
    expect(sniffImageType(Uint8Array.from([0, 0, 0, 0x1c, ...ascii("ftypavif"), 0, 0, 0, 0]))).toBe("image/avif");
    expect(sniffImageType(Uint8Array.from([0, 0, 0, 0x1c, ...ascii("ftypavis")]))).toBe("image/avif");
  });

  it("names nothing else: SVG, HTML, empty, truncated signatures, other ftyp brands", () => {
    for (const bytes of [
      new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
      new TextEncoder().encode("<!doctype html>"),
      new Uint8Array(0),
      Uint8Array.from([0xff, 0xd8]),
      PNG_1X1.subarray(0, 7),
      Uint8Array.from([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")]),
      Uint8Array.from([0, 0, 0, 0x1c, ...ascii("ftypmp42")]),
    ]) {
      expect(sniffImageType(bytes)).toBeUndefined();
    }
  });
});

describe("isImageContentType", () => {
  it("accepts image media types with or without parameters, in any case", () => {
    for (const header of ["image/png", "image/jpeg", "IMAGE/JPEG", "image/webp; q=1", " image/gif ; charset=binary", "image/svg+xml"]) {
      expect(isImageContentType(header), header).toBe(true);
    }
  });

  it("refuses everything else", () => {
    for (const header of [null, "", "text/html", "application/octet-stream", "image/", "image", "imagex/png", "text/plain; image/png"]) {
      expect(isImageContentType(header), String(header)).toBe(false);
    }
  });
});

describe("blobBytes", () => {
  it("reads D1's byte arrays, ArrayBuffers and views", () => {
    expect(Array.from(blobBytes([1, 2, 255]) ?? [])).toEqual([1, 2, 255]);
    expect(Array.from(blobBytes(Uint8Array.from([4, 5]).buffer) ?? [])).toEqual([4, 5]);
    expect(Array.from(blobBytes(new DataView(Uint8Array.from([7, 8, 9]).buffer, 1, 2)) ?? [])).toEqual([8, 9]);
  });

  it("refuses anything that is not bytes", () => {
    for (const value of [null, undefined, "abc", 3, [1, 256], [1.5], [-1], { length: 1 }]) expect(blobBytes(value)).toBeUndefined();
  });
});

describe("imageResponse", () => {
  it("serves bytes with their own type and headers that stop reinterpretation", async () => {
    const response = imageResponse(PNG_1X1, "image/png");
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "image/png",
      "content-length": String(PNG_1X1.length),
      "cache-control": "private, max-age=86400, immutable",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "content-security-policy": "default-src 'none'; sandbox",
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_1X1);
  });
});

describe("GET /api/media (Node, node:sqlite D1)", () => {
  defineMediaCases(nodeHarness);
});
