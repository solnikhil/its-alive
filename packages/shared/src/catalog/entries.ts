// The Catalog: twelve Live_Cards and three Dead_Cards (R1, R2, R3).
//
// Every URL, parameter set and field path here was checked by hand against
// the live API on 29 Nov 2026 (IST). Fossils and Second_Samples are captured
// by the Resurrect_Script (task 3.7) into `catalog/fossils/`, not here.
//
// Field paths use the FieldPath grammar documented on `trimSample` in
// ../trim.ts. One `fields` list applies to both the fixed URL and the second
// URL, so both must return the same shape: a creature reads the same keys
// from its Trimmed_Sample and from its Second_Sample (ALIVE check 3).
//
// The five APIs R3.4 excludes are left out on purpose and must never be
// added; the list is in requirements.md, R3.4.

import type { CatalogEntry, CatalogEntryId } from "../types.ts";

// ---------------------------------------------------------------------------
// Live_Cards (R2.1)

const usgsEarthquakes: CatalogEntry = {
  id: "usgs-earthquakes",
  name: "USGS Earthquakes",
  description: "Every earthquake the US Geological Survey recorded worldwide in the past day.",
  // R2.2: the all_day GeoJSON summary feed. Newest first, so the trimmer's
  // kept prefix is the most recent quakes.
  url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson",
  // Magnitude 4.5+ in the past day: a different, smaller and stronger set
  // (20 quakes vs 310 on 29 Nov 2026), same GeoJSON shape. Chosen over
  // significant_week, which can be empty in a quiet week.
  secondUrl: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson",
  fields: ["metadata.title", "features[].properties.{mag,place,time}", "features[].geometry.coordinates"],
  trimRules: { maxItems: { features: 8 } },
  allowedImageHosts: [],
  creditLine: {
    text: "Earthquake data: U.S. Geological Survey (public domain).",
    link: "https://earthquake.usgs.gov/",
  },
  dataTypeTags: ["number", "place", "time", "list"],
  moodTags: ["ominous"],
  joinTags: ["place", "time"],
  alive: true,
};

const noaaKpIndex: CatalogEntry = {
  id: "noaa-kp-index",
  name: "NOAA planetary K-index",
  description: "How hard the solar wind is shaking Earth's magnetic field, on the 0 to 9 Kp scale.",
  // SWPC K-index products take no parameters, and no two of them share a
  // shape. The user chose (29 Nov 2026): the planetary Kp forecast as the
  // fixed URL (observed, estimated and predicted 3-hour Kp) and Boulder's
  // single-station 1-minute K-index as the second URL, a genuinely different
  // measurement. Boulder names its value `k_index`, not `kp`, so the second
  // URL needs a key-rename trim rule (`k_index` -> `kp`) that trim.ts does
  // not yet offer; see the task 3.4 report. Until that rule exists the
  // Resurrect_Script reports a missing field for the second URL.
  url: "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json",
  secondUrl: "https://services.swpc.noaa.gov/json/boulder_k_index_1m.json",
  fields: ["[].{time_tag,kp}"],
  trimRules: { maxItems: { "[]": 24 } },
  allowedImageHosts: [],
  creditLine: {
    text: "Space weather data: NOAA Space Weather Prediction Center (public domain).",
    link: "https://www.swpc.noaa.gov/",
  },
  dataTypeTags: ["number", "time", "list"],
  moodTags: ["ominous"],
  joinTags: ["time"],
  alive: true,
};

const noaaTides: CatalogEntry = {
  id: "noaa-tides",
  name: "NOAA Tides",
  description: "Today's high and low tide predictions at a NOAA tide station.",
  // R2.3: station 9414290 (San Francisco) fixed, 8518750 (The Battery, New
  // York) second. `date=today` is in station local time.
  url: "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=today&station=9414290&product=predictions&datum=MLLW&time_zone=lst_ldt&interval=hilo&units=metric&application=ITS-ALIVE&format=json",
  secondUrl:
    "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=today&station=8518750&product=predictions&datum=MLLW&time_zone=lst_ldt&interval=hilo&units=metric&application=ITS-ALIVE&format=json",
  fields: ["predictions[].{t,v,type}"],
  allowedImageHosts: [],
  creditLine: {
    text: "Tide predictions: NOAA CO-OPS Tides and Currents (public domain).",
    link: "https://tidesandcurrents.noaa.gov/",
  },
  dataTypeTags: ["number", "time", "place", "list"],
  moodTags: ["ominous"],
  joinTags: ["place", "time"],
  alive: true,
};

const openMeteo: CatalogEntry = {
  id: "open-meteo",
  name: "Open-Meteo",
  description: "Current weather for a city: temperature, humidity, wind and a weather code.",
  // R2.4: current conditions for Delhi. Second: Reykjavik, a cold, windy,
  // short-day contrast with the same response shape.
  url: "https://api.open-meteo.com/v1/forecast?latitude=28.6139&longitude=77.209&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code,is_day&timezone=Asia%2FKolkata",
  secondUrl:
    "https://api.open-meteo.com/v1/forecast?latitude=64.1466&longitude=-21.9426&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code,is_day&timezone=Atlantic%2FReykjavik",
  fields: [
    "{latitude,longitude,timezone}",
    "current_units.{temperature_2m,wind_speed_10m}",
    "current.{time,temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code,is_day}",
  ],
  allowedImageHosts: [],
  // R2.11: CC BY 4.0 with required credit. The free tier is non-commercial.
  creditLine: {
    text: "Weather data by Open-Meteo.com, licensed CC BY 4.0.",
    link: "https://open-meteo.com/",
  },
  dataTypeTags: ["number", "place", "time"],
  moodTags: ["cute"],
  joinTags: ["place", "time"],
  alive: true,
};

const sunriseSunset: CatalogEntry = {
  id: "sunrise-sunset",
  name: "Sunrise-Sunset",
  description: "Today's sunrise, sunset, twilight and day length for a place, in UTC.",
  // Delhi, matching Open-Meteo so the two join on place. Second: Reykjavik,
  // where late November days are about 5 hours long instead of 10.5.
  url: "https://api.sunrise-sunset.org/json?lat=28.6139&lng=77.209&formatted=0",
  secondUrl: "https://api.sunrise-sunset.org/json?lat=64.1466&lng=-21.9426&formatted=0",
  fields: ["results.{sunrise,sunset,solar_noon,day_length,civil_twilight_begin,civil_twilight_end}"],
  allowedImageHosts: [],
  // R2.11, R38.3: a visible link to sunrise-sunset.org is required.
  creditLine: {
    text: "Sunrise and sunset times by sunrise-sunset.org.",
    link: "https://sunrise-sunset.org/",
  },
  dataTypeTags: ["time", "place", "number"],
  moodTags: ["ominous"],
  joinTags: ["place", "time"],
  alive: true,
};

const frankfurter: CatalogEntry = {
  id: "frankfurter",
  name: "Frankfurter",
  description: "European Central Bank reference exchange rates for the US dollar.",
  // R2.5: base USD, targets EUR, GBP, JPY and INR. Second: the same base and
  // targets on 20 Mar 2020, the COVID market shock. A different base would
  // change the keys under `rates` and break the shared field list; a fixed
  // historical date never changes and differs from any recent day.
  url: "https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,JPY,INR",
  secondUrl: "https://api.frankfurter.dev/v1/2020-03-20?base=USD&symbols=EUR,GBP,JPY,INR",
  fields: ["{base,date}", "rates.{EUR,GBP,JPY,INR}"],
  allowedImageHosts: [],
  creditLine: {
    text: "Exchange rates: Frankfurter, from European Central Bank reference rates.",
    link: "https://frankfurter.dev/",
  },
  dataTypeTags: ["number", "time"],
  moodTags: ["absurd"],
  joinTags: ["time"],
  alive: true,
};

const catFacts: CatalogEntry = {
  id: "cat-facts",
  name: "Cat Facts",
  description: "Short facts about cats, a few to a page.",
  url: "https://catfact.ninja/facts?limit=3",
  secondUrl: "https://catfact.ninja/facts?limit=3&page=2",
  fields: ["data[].fact"],
  allowedImageHosts: [],
  creditLine: { text: "Cat facts: catfact.ninja.", link: "https://catfact.ninja/" },
  dataTypeTags: ["text", "plain-text", "list"],
  moodTags: ["cute", "absurd"],
  joinTags: [],
  alive: true,
};

const poetryDb: CatalogEntry = {
  id: "poetrydb",
  name: "PoetryDB",
  description: "Public-domain poems by title, with author and lines.",
  // R2.6: "Ozymandias", trimmed to at most 12 lines. `:abs` asks for an
  // exact title match. Second: Poe's "The Raven" (130 lines, cut to 12).
  url: "https://poetrydb.org/title/Ozymandias:abs/author,title,lines",
  secondUrl: "https://poetrydb.org/title/The%20Raven:abs/author,title,lines",
  fields: ["[].{title,author,lines}"],
  trimRules: { maxItems: { "[]": 1, "[].lines": 12 } },
  allowedImageHosts: [],
  creditLine: { text: "Poems: PoetryDB (public-domain texts).", link: "https://poetrydb.org/" },
  dataTypeTags: ["text", "plain-text", "list"],
  moodTags: ["ominous"],
  joinTags: [],
  alive: true,
};

const jokeApi: CatalogEntry = {
  id: "jokeapi",
  name: "JokeAPI",
  description: "A random two-part joke, setup then punchline, with safe-mode on.",
  // R2.7: safe-mode on every URL. `type=twopart` guarantees `setup` and
  // `delivery` exist (single jokes have `joke` instead). The two idRanges do
  // not overlap (English ids run 0 to 318), so the fixed and second samples
  // can never be the same joke.
  url: "https://v2.jokeapi.dev/joke/Any?safe-mode&type=twopart&idRange=0-149",
  secondUrl: "https://v2.jokeapi.dev/joke/Any?safe-mode&type=twopart&idRange=150-318",
  fields: ["{id,category,setup,delivery}"],
  allowedImageHosts: [],
  creditLine: { text: "Jokes: JokeAPI by Sv443.", link: "https://jokeapi.dev/" },
  dataTypeTags: ["text", "plain-text"],
  moodTags: ["absurd"],
  joinTags: [],
  alive: true,
};

const clevelandArt: CatalogEntry = {
  id: "cleveland-art",
  name: "Cleveland Museum of Art",
  description: "One CC0 artwork from the Cleveland Museum of Art, with its image.",
  // R2.8: cc0=1 on every URL, plus has_image=1 so `images.web` exists.
  url: "https://openaccess-api.clevelandart.org/api/artworks/?cc0=1&has_image=1&limit=1&skip=0",
  secondUrl: "https://openaccess-api.clevelandart.org/api/artworks/?cc0=1&has_image=1&limit=1&skip=3",
  fields: ["data[].{title,creation_date,url}", "data[].creators[].description", "data[].images.web.url"],
  allowedImageHosts: ["openaccess-cdn.clevelandart.org"],
  creditLine: {
    text: "Artwork: The Cleveland Museum of Art Open Access (CC0).",
    link: "https://www.clevelandart.org/open-access",
  },
  dataTypeTags: ["image", "text", "time"],
  moodTags: ["ominous"],
  joinTags: ["time"],
  alive: true,
};

const metMuseum: CatalogEntry = {
  id: "met-museum",
  name: "Met Museum",
  description: "One public-domain object from The Metropolitan Museum of Art, with its image.",
  // R2.9: object 436535 (van Gogh, Wheat Field with Cypresses) fixed, 45434
  // (Hokusai, The Great Wave) second. Both isPublicDomain: true.
  url: "https://collectionapi.metmuseum.org/public/collection/v1/objects/436535",
  secondUrl: "https://collectionapi.metmuseum.org/public/collection/v1/objects/45434",
  fields: ["{objectID,title,artistDisplayName,objectDate,medium,isPublicDomain,primaryImageSmall}"],
  allowedImageHosts: ["images.metmuseum.org"],
  creditLine: {
    text: "Artwork: The Metropolitan Museum of Art Open Access (public domain).",
    link: "https://www.metmuseum.org/about-the-met/policies-and-documents/open-access",
  },
  dataTypeTags: ["image", "text", "time"],
  moodTags: ["cute"],
  joinTags: ["time"],
  alive: true,
};

const dogCeo: CatalogEntry = {
  id: "dog-ceo",
  name: "Dog CEO",
  description: "A random photo of a dog of one breed.",
  // R2.10: beagle fixed. Second: pug. Kept out of seeds and the demo video
  // (R37.4); see KEEP_OUT_OF_VIDEO_IDS.
  url: "https://dog.ceo/api/breed/beagle/images/random",
  secondUrl: "https://dog.ceo/api/breed/pug/images/random",
  fields: ["message"],
  allowedImageHosts: ["images.dog.ceo"],
  creditLine: { text: "Dog photos: Dog CEO, from the Stanford Dogs Dataset.", link: "https://dog.ceo/dog-api/" },
  dataTypeTags: ["image"],
  moodTags: ["cute", "absurd"],
  joinTags: [],
  alive: true,
};

// ---------------------------------------------------------------------------
// Dead_Cards (R3.1). No Fossil (R3.3). Each fixed URL is the one last tested,
// so a Run makes a real request and shows the real error (R3.2, R26.4).
// Observed with curl on 29 Nov 2026 (IST); task 3.7 records the evidence.

const quotable: CatalogEntry = {
  id: "quotable",
  name: "Quotable",
  description: "Random famous quotations. Its certificate has expired.",
  // 29 Nov 2026: "SSL certificate problem: certificate has expired", on both URLs.
  url: "https://api.quotable.io/random",
  secondUrl: "https://api.quotable.io/quotes/random",
  fields: ["{content,author}"],
  allowedImageHosts: [],
  creditLine: { text: "Quotes: Quotable.", link: "https://github.com/lukePeavey/quotable" },
  dataTypeTags: ["text", "plain-text"],
  moodTags: ["absurd"],
  joinTags: [],
  alive: false,
};

const spaceX: CatalogEntry = {
  id: "spacex",
  name: "SpaceX",
  description: "The latest SpaceX launch. The server no longer answers.",
  // 29 Nov 2026: no response, timed out after 10 s, on both URLs.
  url: "https://api.spacexdata.com/v5/launches/latest",
  secondUrl: "https://api.spacexdata.com/v5/launches/next",
  fields: ["{name,date_utc,success,details}"],
  allowedImageHosts: [],
  creditLine: { text: "Launch data: r/SpaceX API.", link: "https://github.com/r-spacex/SpaceX-API" },
  dataTypeTags: ["time", "text"],
  moodTags: ["ominous"],
  joinTags: ["time"],
  alive: false,
};

const numbersApi: CatalogEntry = {
  id: "numbers-api",
  name: "Numbers API",
  description: "A trivia fact about a number. It now answers 404.",
  // 29 Nov 2026: HTTP 404 (nginx HTML page), on both URLs. Plain HTTP, as
  // last tested.
  url: "http://numbersapi.com/42?json",
  secondUrl: "http://numbersapi.com/1729?json",
  fields: ["{text,number}"],
  allowedImageHosts: [],
  creditLine: { text: "Number facts: Numbers API.", link: "http://numbersapi.com/" },
  dataTypeTags: ["number", "text", "plain-text"],
  moodTags: ["absurd"],
  joinTags: [],
  alive: false,
};

// ---------------------------------------------------------------------------
// The Catalog

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** All fifteen Catalog_Entries, live first, in Deck order. Deeply frozen. */
export const CATALOG: readonly CatalogEntry[] = deepFreeze([
  usgsEarthquakes,
  noaaKpIndex,
  noaaTides,
  openMeteo,
  sunriseSunset,
  frankfurter,
  catFacts,
  poetryDb,
  jokeApi,
  clevelandArt,
  metMuseum,
  dogCeo,
  quotable,
  spaceX,
  numbersApi,
]);

/** Entries whose images must stay out of Seed_Creatures and the demo video (R37.4). */
export const KEEP_OUT_OF_VIDEO_IDS: readonly CatalogEntryId[] = deepFreeze(["dog-ceo"]);

const BY_ID: ReadonlyMap<CatalogEntryId, CatalogEntry> = new Map(CATALOG.map((entry) => [entry.id, entry]));

/** The Catalog_Entry with this id, or undefined when the id is not in the Catalog. */
export function getCatalogEntry(id: unknown): CatalogEntry | undefined {
  return typeof id === "string" ? BY_ID.get(id) : undefined;
}

/** True when `id` names a Catalog_Entry. The only way browser-sent ids become entries (R11.2). */
export function isCatalogEntryId(id: unknown): id is CatalogEntryId {
  return getCatalogEntry(id) !== undefined;
}

/** Every Catalog_Entry id, in Catalog order (for "valid ids are ..." messages, R7.5, R8.6). */
export const CATALOG_IDS: readonly CatalogEntryId[] = deepFreeze(CATALOG.map((entry) => entry.id));
