// The outbound guards (R11.1, R11.4): which URLs the Fetcher and the
// Media_Proxy may request for a Run.

import { CATALOG, getCatalogEntry, type CatalogEntry } from "@its-alive/shared";
import { describe, expect, it } from "vitest";
import { assertCatalogUrl, assertMediaUrl, catalogUrlAllowed, imageUrlHost, mediaUrlAllowed, OutboundRefused, sampleStrings } from "./outbound.ts";

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(id);
  return found;
}

const DOG = entry("dog-ceo");
const MET = entry("met-museum");
const USGS = entry("usgs-earthquakes");

describe("catalogUrlAllowed / assertCatalogUrl", () => {
  it("allows exactly the fixed and second URLs of the Run's entries", () => {
    const run = { entries: [DOG, MET] };
    for (const url of [DOG.url, DOG.secondUrl, MET.url, MET.secondUrl]) {
      expect(catalogUrlAllowed(url, run), url).toBe(true);
      expect(() => {
        assertCatalogUrl(url, run);
      }).not.toThrow();
    }
  });

  it("refuses other entries' URLs, near misses and anything else", () => {
    const run = { entries: [DOG, MET] };
    for (const url of [USGS.url, `${DOG.url}/`, `${DOG.url}?x=1`, DOG.url.toUpperCase(), DOG.url.replace("https:", "http:"), "https://evil.test/", ""]) {
      expect(catalogUrlAllowed(url, run), url).toBe(false);
      expect(() => {
        assertCatalogUrl(url, run);
      }).toThrow(OutboundRefused);
    }
  });

  it("counts only the Catalog's own entries, not look-alike records", () => {
    const forged: CatalogEntry = { ...DOG, url: "https://evil.test/", secondUrl: "https://evil.test/2" };
    expect(catalogUrlAllowed("https://evil.test/", { entries: [forged] })).toBe(false);
    expect(catalogUrlAllowed(DOG.url, { entries: [{ ...DOG }] })).toBe(false);
  });

  it("allows every Catalog URL for its own entry", () => {
    for (const e of CATALOG) {
      expect(catalogUrlAllowed(e.url, { entries: [e] }), e.id).toBe(true);
      expect(catalogUrlAllowed(e.secondUrl, { entries: [e] }), e.id).toBe(true);
    }
  });
});

describe("sampleStrings", () => {
  it("collects every string value at any depth, but not object keys", () => {
    const found = sampleStrings([{ a: "x", "https://key.test/": 1, b: [["y", { c: "z" }], 2, null, true] }, "w"]);
    expect([...found].sort()).toEqual(["w", "x", "y", "z"]);
  });
});

describe("imageUrlHost", () => {
  it("gives the normalised host of a plain http(s) URL", () => {
    expect(imageUrlHost("https://images.dog.ceo/breeds/a.jpg")).toBe("images.dog.ceo");
    expect(imageUrlHost("HTTPS://IMAGES.DOG.CEO/a.jpg")).toBe("images.dog.ceo");
    expect(imageUrlHost("http://images.dog.ceo/a.jpg")).toBe("images.dog.ceo");
  });

  it("refuses other schemes, credentials, explicit ports and non-URLs", () => {
    for (const url of ["ftp://images.dog.ceo/a.jpg", "data:image/png;base64,AA", "javascript:alert(1)", "https://u:p@images.dog.ceo/a.jpg", "https://images.dog.ceo:8443/a.jpg", "not a url", ""]) {
      expect(imageUrlHost(url), url).toBeUndefined();
    }
  });
});

describe("mediaUrlAllowed / assertMediaUrl", () => {
  const image = "https://images.dog.ceo/breeds/beagle/n02088364_5572.jpg";
  const metImage = "https://images.metmuseum.org/CRDImages/ep/web-large/DP-42549-001.jpg";
  const run = { entries: [DOG, MET], samples: [{ message: image }, { primaryImageSmall: metImage, title: "Wheat Field" }] };

  it("allows a sample URL on an allowed host of an entry in the Run", () => {
    expect(mediaUrlAllowed(image, run)).toBe(true);
    expect(mediaUrlAllowed(metImage, run)).toBe(true);
    expect(() => {
      assertMediaUrl(image, run);
    }).not.toThrow();
  });

  it("refuses a URL on an allowed host that no sample holds", () => {
    expect(mediaUrlAllowed("https://images.dog.ceo/breeds/beagle/other.jpg", run)).toBe(false);
    expect(() => {
      assertMediaUrl("https://images.dog.ceo/breeds/beagle/other.jpg", run);
    }).toThrow(OutboundRefused);
  });

  it("refuses a sample URL whose host no entry in the Run allows", () => {
    const evil = "https://evil.test/a.jpg";
    expect(mediaUrlAllowed(evil, { ...run, samples: [{ message: evil }] })).toBe(false);
    // An allowed host of an entry outside the Run does not count.
    const cleveland = "https://openaccess-cdn.clevelandart.org/a.jpg";
    expect(mediaUrlAllowed(cleveland, { ...run, samples: [{ message: cleveland }] })).toBe(false);
    // Nor does a host of an entry in the Run when that entry allows none.
    expect(mediaUrlAllowed(image, { entries: [USGS], samples: [{ message: image }] })).toBe(false);
  });

  it("refuses sample strings on allowed hosts with a port, credentials, another scheme or a look-alike host", () => {
    for (const url of ["https://images.dog.ceo:8443/a.jpg", "https://u:p@images.dog.ceo/a.jpg", "ftp://images.dog.ceo/a.jpg", "https://images.dog.ceo.evil.test/a.jpg", "https://evilimages.dog.ceo/a.jpg"]) {
      expect(mediaUrlAllowed(url, { ...run, samples: [{ message: url }] }), url).toBe(false);
    }
  });

  it("matches the exact string only", () => {
    expect(mediaUrlAllowed(`${image} `, run)).toBe(false);
    expect(mediaUrlAllowed(image.toUpperCase(), run)).toBe(false);
    expect(mediaUrlAllowed(`${image}#x`, run)).toBe(false);
  });

  it("counts only the Catalog's own entries", () => {
    const forged: CatalogEntry = { ...USGS, allowedImageHosts: ["evil.test"] };
    expect(mediaUrlAllowed("https://evil.test/a.jpg", { entries: [forged], samples: [{ u: "https://evil.test/a.jpg" }] })).toBe(false);
  });
});
