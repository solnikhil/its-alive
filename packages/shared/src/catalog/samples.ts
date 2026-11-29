// The repository's saved samples for each Live_Card (R1.3), as data the
// Server bundles: the Fossil (`<id>.fossil.json`), the Second_Sample
// (`<id>.second.json`) and the Fossil's fetch time (`testedAt` of
// `<id>.tested.json`). All three files are written only by the
// Resurrect_Script (task 3).
//
// The Fetcher falls back to these when D1 holds no newer Fossil (R10.5),
// and /api/run returns the Second_Sample with each Live_Card's Input_Record
// (R9.4). Dead_Cards have none (R3.3).
//
// Published on the `@its-alive/shared/catalog-samples` subpath, not the root
// entry, so the Page bundle does not carry every sample. The imports are
// listed by hand; scripts/catalog-samples.test.ts checks that they cover
// exactly the Live_Cards and match the files on disk.

import type { FossilTestRecord } from "./fossil-files.ts";
import type { CatalogEntryId, IsoTimestamp, TrimmedSample } from "../types.ts";

import catFactsFossil from "./fossils/cat-facts.fossil.json" with { type: "json" };
import catFactsSecond from "./fossils/cat-facts.second.json" with { type: "json" };
import catFactsTested from "./fossils/cat-facts.tested.json" with { type: "json" };
import clevelandArtFossil from "./fossils/cleveland-art.fossil.json" with { type: "json" };
import clevelandArtSecond from "./fossils/cleveland-art.second.json" with { type: "json" };
import clevelandArtTested from "./fossils/cleveland-art.tested.json" with { type: "json" };
import dogCeoFossil from "./fossils/dog-ceo.fossil.json" with { type: "json" };
import dogCeoSecond from "./fossils/dog-ceo.second.json" with { type: "json" };
import dogCeoTested from "./fossils/dog-ceo.tested.json" with { type: "json" };
import frankfurterFossil from "./fossils/frankfurter.fossil.json" with { type: "json" };
import frankfurterSecond from "./fossils/frankfurter.second.json" with { type: "json" };
import frankfurterTested from "./fossils/frankfurter.tested.json" with { type: "json" };
import jokeapiFossil from "./fossils/jokeapi.fossil.json" with { type: "json" };
import jokeapiSecond from "./fossils/jokeapi.second.json" with { type: "json" };
import jokeapiTested from "./fossils/jokeapi.tested.json" with { type: "json" };
import metMuseumFossil from "./fossils/met-museum.fossil.json" with { type: "json" };
import metMuseumSecond from "./fossils/met-museum.second.json" with { type: "json" };
import metMuseumTested from "./fossils/met-museum.tested.json" with { type: "json" };
import noaaKpIndexFossil from "./fossils/noaa-kp-index.fossil.json" with { type: "json" };
import noaaKpIndexSecond from "./fossils/noaa-kp-index.second.json" with { type: "json" };
import noaaKpIndexTested from "./fossils/noaa-kp-index.tested.json" with { type: "json" };
import noaaTidesFossil from "./fossils/noaa-tides.fossil.json" with { type: "json" };
import noaaTidesSecond from "./fossils/noaa-tides.second.json" with { type: "json" };
import noaaTidesTested from "./fossils/noaa-tides.tested.json" with { type: "json" };
import openMeteoFossil from "./fossils/open-meteo.fossil.json" with { type: "json" };
import openMeteoSecond from "./fossils/open-meteo.second.json" with { type: "json" };
import openMeteoTested from "./fossils/open-meteo.tested.json" with { type: "json" };
import poetrydbFossil from "./fossils/poetrydb.fossil.json" with { type: "json" };
import poetrydbSecond from "./fossils/poetrydb.second.json" with { type: "json" };
import poetrydbTested from "./fossils/poetrydb.tested.json" with { type: "json" };
import sunriseSunsetFossil from "./fossils/sunrise-sunset.fossil.json" with { type: "json" };
import sunriseSunsetSecond from "./fossils/sunrise-sunset.second.json" with { type: "json" };
import sunriseSunsetTested from "./fossils/sunrise-sunset.tested.json" with { type: "json" };
import usgsEarthquakesFossil from "./fossils/usgs-earthquakes.fossil.json" with { type: "json" };
import usgsEarthquakesSecond from "./fossils/usgs-earthquakes.second.json" with { type: "json" };
import usgsEarthquakesTested from "./fossils/usgs-earthquakes.tested.json" with { type: "json" };

/** One Live_Card's saved samples. */
export interface BaselineSamples {
  /** The Fossil: the Trimmed_Sample of the fixed URL (R1.3). */
  readonly fossil: TrimmedSample;
  /** The Fossil's original fetch time, shown with any fossil input (R10.5, R38.4). */
  readonly fossilFetchedAt: IsoTimestamp;
  /** The Second_Sample, from the second URL (R1.3, R1.4, R9.4). */
  readonly second: TrimmedSample;
}

function samples(fossil: unknown, second: unknown, tested: unknown): BaselineSamples {
  // JSON modules hold only JSON values, so these are TrimmedSamples and a
  // FossilTestRecord by construction; the test checks them against disk.
  return Object.freeze({
    fossil: fossil as TrimmedSample,
    fossilFetchedAt: (tested as FossilTestRecord).testedAt,
    second: second as TrimmedSample,
  });
}

/** Saved samples per Live_Card id. Dead_Cards have no entry (R3.3). */
export const BASELINE_SAMPLES: Readonly<Record<CatalogEntryId, BaselineSamples>> = Object.freeze({
  "usgs-earthquakes": samples(usgsEarthquakesFossil, usgsEarthquakesSecond, usgsEarthquakesTested),
  "noaa-kp-index": samples(noaaKpIndexFossil, noaaKpIndexSecond, noaaKpIndexTested),
  "noaa-tides": samples(noaaTidesFossil, noaaTidesSecond, noaaTidesTested),
  "open-meteo": samples(openMeteoFossil, openMeteoSecond, openMeteoTested),
  "sunrise-sunset": samples(sunriseSunsetFossil, sunriseSunsetSecond, sunriseSunsetTested),
  frankfurter: samples(frankfurterFossil, frankfurterSecond, frankfurterTested),
  "cat-facts": samples(catFactsFossil, catFactsSecond, catFactsTested),
  poetrydb: samples(poetrydbFossil, poetrydbSecond, poetrydbTested),
  jokeapi: samples(jokeapiFossil, jokeapiSecond, jokeapiTested),
  "cleveland-art": samples(clevelandArtFossil, clevelandArtSecond, clevelandArtTested),
  "met-museum": samples(metMuseumFossil, metMuseumSecond, metMuseumTested),
  "dog-ceo": samples(dogCeoFossil, dogCeoSecond, dogCeoTested),
});

/** The saved samples of a Live_Card, or undefined for a Dead_Card or an unknown id. */
export function baselineSamples(id: CatalogEntryId): BaselineSamples | undefined {
  return Object.hasOwn(BASELINE_SAMPLES, id) ? BASELINE_SAMPLES[id] : undefined;
}
