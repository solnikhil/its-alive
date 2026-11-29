// Contents of the real Catalog (task 3.11): which APIs are in the deck,
// which are dead, which are kept out, and the URL filters that their terms
// or content require. Validation of these rules on edited catalogs lives in
// scripts/lib/catalog-files.test.ts.

import { describe, expect, it } from "vitest";
import { CATALOG, CATALOG_IDS, getCatalogEntry } from "./entries.ts";
import { EXPECTED_DEAD_CARDS, EXPECTED_LIVE_CARDS, urlHost } from "./validate.ts";

const live = CATALOG.filter((entry) => entry.alive);
const dead = CATALOG.filter((entry) => !entry.alive);
const allUrls = CATALOG.flatMap((entry) => [entry.url, entry.secondUrl]);

/**
 * The query parameters of a URL as `[name, value]` pairs, a bare name having
 * value undefined. Shared code has no platform URL type (tech.md), so this
 * splits the query by hand, as the build-time validation does.
 */
function params(url: string): readonly (readonly [string, string | undefined])[] {
  const query = url.split("#")[0]?.split("?")[1] ?? "";
  return query
    .split("&")
    .filter((part) => part !== "")
    .map((part) => {
      const eq = part.indexOf("=");
      return eq < 0 ? ([part, undefined] as const) : ([part.slice(0, eq), part.slice(eq + 1)] as const);
    });
}

const valuesOf = (url: string, name: string): readonly (string | undefined)[] =>
  params(url)
    .filter(([key]) => key === name)
    .map(([, value]) => value);

describe("Live_Cards (R2.1)", () => {
  it("are exactly the twelve APIs R2.1 lists", () => {
    expect(live).toHaveLength(EXPECTED_LIVE_CARDS);
    expect(EXPECTED_LIVE_CARDS).toBe(12);
    expect(live.map((entry) => entry.name)).toEqual([
      "USGS Earthquakes",
      "NOAA planetary K-index",
      "NOAA Tides",
      "Open-Meteo",
      "Sunrise-Sunset",
      "Frankfurter",
      "Cat Facts",
      "PoetryDB",
      "JokeAPI",
      "Cleveland Museum of Art",
      "Met Museum",
      "Dog CEO",
    ]);
  });
});

describe("Dead_Cards (R3.1)", () => {
  it("are exactly Quotable, SpaceX and Numbers API", () => {
    expect(dead).toHaveLength(EXPECTED_DEAD_CARDS);
    expect(EXPECTED_DEAD_CARDS).toBe(3);
    expect(dead.map((entry) => entry.name)).toEqual(["Quotable", "SpaceX", "Numbers API"]);
  });

  it("make up the whole Catalog with the Live_Cards, each id once (R1.2)", () => {
    expect(CATALOG).toHaveLength(15);
    expect(new Set(CATALOG_IDS).size).toBe(CATALOG.length);
  });
});

describe("excluded APIs (R3.4)", () => {
  const excluded = [
    { name: "PokéAPI", words: ["poke"], host: "pokeapi.co" },
    { name: "Rick and Morty API", words: ["rick", "morty"], host: "rickandmortyapi.com" },
    { name: "Scryfall", words: ["scryfall"], host: "api.scryfall.com" },
    { name: "iTunes Search", words: ["itunes"], host: "itunes.apple.com" },
    { name: "TVMaze", words: ["tvmaze"], host: "api.tvmaze.com" },
  ] as const;

  it.each(excluded)("leaves out $name by id, name and host", ({ words, host }) => {
    for (const entry of CATALOG) {
      const text = `${entry.id} ${entry.name}`.toLowerCase();
      for (const word of words) expect(text).not.toContain(word);
    }
    const hosts = allUrls.map((url) => urlHost(url));
    expect(hosts).not.toContain(host);
    expect(hosts.some((h) => h?.endsWith(`.${host}`) === true)).toBe(false);
    expect(CATALOG.flatMap((entry) => entry.allowedImageHosts)).not.toContain(host);
  });

  it("has no lookup for the excluded ids", () => {
    for (const id of ["pokeapi", "rick-and-morty", "scryfall", "itunes", "itunes-search", "tvmaze"]) {
      expect(getCatalogEntry(id)).toBeUndefined();
    }
  });
});

describe("URL filters", () => {
  it("enables safe-mode on every JokeAPI URL, the second URL included (R2.7)", () => {
    const jokeUrls = allUrls.filter((url) => urlHost(url) === "v2.jokeapi.dev");
    const jokeapi = getCatalogEntry("jokeapi");
    expect(jokeapi).toBeDefined();
    expect(jokeUrls).toEqual([jokeapi?.url, jokeapi?.secondUrl]);
    for (const url of jokeUrls) expect(valuesOf(url, "safe-mode")).toHaveLength(1);
  });

  it("carries cc0=1 on every Cleveland Museum of Art URL (R2.8)", () => {
    const clevelandUrls = allUrls.filter((url) => urlHost(url) === "openaccess-api.clevelandart.org");
    const cleveland = getCatalogEntry("cleveland-art");
    expect(cleveland).toBeDefined();
    expect(clevelandUrls).toEqual([cleveland?.url, cleveland?.secondUrl]);
    for (const url of clevelandUrls) expect(valuesOf(url, "cc0")).toEqual(["1"]);
  });
});
