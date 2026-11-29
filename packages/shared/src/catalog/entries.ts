// The Catalog: twelve Live_Cards and three Dead_Cards (R1, R2, R3).
//
// Fixed URLs are the brief's, verbatim (the user's decision, 29 Nov 2026).
// Every fixed URL and second URL was fetched with curl on 29 Nov 2026 (IST)
// and trimmed with `trimSample` against that day's real response; `fields`
// follows what the APIs returned then. Fossils and Second_Samples are
// captured by the Resurrect_Script (task 3.7) into `catalog/fossils/`.
//
// Second URLs: the brief gives only two (NOAA Tides station 8518750 and Met
// object 45434). Every other second URL is Kiro's choice, not the user's,
// and is labelled so where it is set.
//
// Field paths use the FieldPath grammar documented on `trimSample` in
// ../trim.ts. One `fields` list applies to both the fixed URL and the second
// URL, so both must give the same sample shape: a creature reads the same
// keys from its Trimmed_Sample and from its Second_Sample (ALIVE check 3).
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
  // R2.2: the all_day GeoJSON summary feed. Newest first, so the kept prefix
  // is the most recent quakes.
  url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson",
  // Kiro's choice: magnitude 4.5+ in the past day, a smaller set of stronger
  // quakes (20 vs 339 on 29 Nov 2026) in the same GeoJSON shape. Chosen over
  // significant_week, which is often empty.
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
  // The brief's URL: observed 3-hour planetary Kp for the past week, oldest
  // first, as `{ time_tag, Kp, a_running, station_count }` rows.
  url: "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json",
  // Kiro's choice: SWPC's planetary Kp forecast, the same 3-hour Kp scale
  // with three days of predicted rows at the end. SWPC endpoints take no
  // parameters, and on 29 Nov 2026 no SWPC product shared this one's shape:
  // the forecast spells the value `kp`, planetary_k_index_1m `kp_index`,
  // boulder_k_index_1m `k_index`. Two general trim features cover it:
  // `Kp|kp` reads either spelling and writes `Kp`, and `lastItems` keeps the
  // newest rows of these oldest-first feeds. On 29 Nov 2026 the last 8 rows
  // were the past 24 hours observed (fixed) and predictions for 1 to 2 Dec
  // (second), so the two samples never cover the same 3-hour slots.
  secondUrl: "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json",
  fields: ["[].{time_tag,Kp|kp}"],
  trimRules: { lastItems: { "[]": 8 } },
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
  description: "The latest measured water level at a NOAA tide station.",
  // R2.3: the latest water level at station 9414290 (San Francisco) fixed,
  // 8518750 (The Battery, New York) second; both from the brief.
  url: "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=9414290&product=water_level&datum=MLLW&time_zone=gmt&units=metric&format=json",
  secondUrl:
    "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=8518750&product=water_level&datum=MLLW&time_zone=gmt&units=metric&format=json",
  fields: ["metadata.{id,name,lat,lon}", "data[].{t,v}"],
  allowedImageHosts: [],
  creditLine: {
    text: "Water levels: NOAA CO-OPS Tides and Currents (public domain).",
    link: "https://tidesandcurrents.noaa.gov/",
  },
  dataTypeTags: ["number", "time", "place"],
  moodTags: ["ominous"],
  joinTags: ["place", "time"],
  alive: true,
};

const openMeteo: CatalogEntry = {
  id: "open-meteo",
  name: "Open-Meteo",
  description: "Current weather for a city: temperature, wind speed and a weather code.",
  // R2.4: current conditions for Delhi. Times are GMT (no timezone parameter).
  url: "https://api.open-meteo.com/v1/forecast?latitude=28.6139&longitude=77.209&current=temperature_2m,weather_code,wind_speed_10m",
  // Kiro's choice: the same request for Reykjavik, a cold, windy contrast.
  secondUrl:
    "https://api.open-meteo.com/v1/forecast?latitude=64.1466&longitude=-21.9426&current=temperature_2m,weather_code,wind_speed_10m",
  fields: [
    "{latitude,longitude}",
    "current_units.{temperature_2m,weather_code,wind_speed_10m}",
    "current.{time,temperature_2m,weather_code,wind_speed_10m}",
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
  // Delhi, matching Open-Meteo so the two join on place.
  url: "https://api.sunrise-sunset.org/json?lat=28.6139&lng=77.209&formatted=0",
  // Kiro's choice: Reykjavik, where late-November days are about 5 hours
  // long instead of Delhi's 10.5.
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
  // R2.5: the v2 rates endpoint, base USD, quotes EUR, GBP, JPY and INR. It
  // answers with one `{ date, base, quote, rate }` row per quote.
  url: "https://api.frankfurter.dev/v2/rates?base=USD&quotes=EUR,GBP,JPY,INR",
  // Kiro's choice: the same base and quotes on 20 Mar 2020, the COVID market
  // shock. A fixed past date never changes and differs from any recent day.
  secondUrl: "https://api.frankfurter.dev/v2/rates?base=USD&quotes=EUR,GBP,JPY,INR&date=2020-03-20",
  fields: ["[].{date,base,quote,rate}"],
  allowedImageHosts: [],
  creditLine: {
    text: "Exchange rates: Frankfurter, from European Central Bank reference rates.",
    link: "https://frankfurter.dev/",
  },
  dataTypeTags: ["number", "time", "list"],
  moodTags: ["absurd"],
  joinTags: ["time"],
  alive: true,
};

const catFacts: CatalogEntry = {
  id: "cat-facts",
  name: "Cat Facts",
  description: "Short facts about cats, a few to a page.",
  url: "https://catfact.ninja/facts?limit=3&page=1",
  // Kiro's choice: the next page, three different facts.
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
  // R2.6: "Ozymandias", trimmed to at most 12 lines.
  url: "https://poetrydb.org/title/Ozymandias",
  // Kiro's choice: Poe's "The Raven" (130 lines, cut to 12). `:abs` asks for
  // an exact title match, so other poems with "Raven" in the title stay out.
  secondUrl: "https://poetrydb.org/title/The%20Raven:abs",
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
  description: "A random two-part programming joke or pun, setup then punchline, with safe-mode on.",
  // R2.7: safe-mode on every URL. `type=twopart` guarantees `setup` and
  // `delivery` (single jokes have `joke` instead).
  url: "https://v2.jokeapi.dev/joke/Programming,Pun?safe-mode&type=twopart&idRange=0-39",
  // Kiro's choice: the same categories and filters with the next, disjoint
  // idRange, so the two samples can never be the same joke.
  secondUrl: "https://v2.jokeapi.dev/joke/Programming,Pun?safe-mode&type=twopart&idRange=40-79",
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
  description: "Three CC0 artworks from the Cleveland Museum of Art, with their images.",
  // R2.8: cc0=1 on every URL, plus has_image=1 so `images.web` exists. On
  // 29 Nov 2026 the API ignored the `fields` parameter and returned full
  // records; the trimmer keeps only the fields below either way.
  url: "https://openaccess-api.clevelandart.org/api/artworks/?has_image=1&cc0=1&limit=3&skip=0&fields=title,creation_date,culture,technique,creators,images",
  // Kiro's choice: the next three artworks (skip=3), same filters.
  secondUrl:
    "https://openaccess-api.clevelandart.org/api/artworks/?has_image=1&cc0=1&limit=3&skip=3&fields=title,creation_date,culture,technique,creators,images",
  fields: [
    "data[].{id,title,creation_date,culture,technique}",
    "data[].creators[].description",
    "data[].images.web.url",
  ],
  allowedImageHosts: ["openaccess-cdn.clevelandart.org"],
  creditLine: {
    text: "Artwork: The Cleveland Museum of Art Open Access (CC0).",
    link: "https://www.clevelandart.org/open-access",
  },
  dataTypeTags: ["image", "text", "time", "list"],
  moodTags: ["ominous"],
  joinTags: ["time"],
  alive: true,
};

const metMuseum: CatalogEntry = {
  id: "met-museum",
  name: "Met Museum",
  description: "One public-domain object from The Metropolitan Museum of Art, with its image.",
  // R2.9: object 436535 (van Gogh, Wheat Field with Cypresses) fixed, 45434
  // (Hokusai, The Great Wave) second; both from the brief and both
  // isPublicDomain: true.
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
  // R2.10: beagle. Kept out of seeds and the demo video (R37.4); see
  // KEEP_OUT_OF_VIDEO_IDS.
  url: "https://dog.ceo/api/breed/beagle/images/random",
  // Kiro's choice: pug, a different breed from the same endpoint.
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
