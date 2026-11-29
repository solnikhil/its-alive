// Worked_Examples: one stored text per Pair of Live_Cards (R6, OD-7).
//
// Each text describes one real combination: a value computed from one
// API's data that changes how the other API's data is shown (R6.2, the same
// rule creature-codegen.md gives the model, R24). It names the field read
// (in the Trimmed_Sample shape saved under `fossils/`), the computation, and
// the Block it changes. Nothing here places the two APIs side by side.
//
// Shown on the Deck after two Live_Cards are matched (R31.5) and returned by
// the Morgue_MCP's score_pair (R8.5). Never added to the model prompt (OD-7).
//
// Keys are the two Catalog_Entry ids sorted by UTF-16 code unit order and
// joined with "+", so (A, B) and (B, A) find the same text. Build-time
// validation (task 3.10) fails when a live Pair has no entry (R6.3).
//
// Dog CEO's sample is only `message`, an image URL. Its computable signal is
// the breed in the URL path (`/breeds/<breed>/`), so its examples read the
// breed or use the photo as the Block another API changes.

import type { CatalogEntryId } from "../types.ts";

/** The separator between the two sorted ids in a Worked_Example key. */
export const WORKED_EXAMPLE_KEY_SEPARATOR = "+";

/** `<smaller id>+<larger id>`. */
export type WorkedExampleKey = `${CatalogEntryId}+${CatalogEntryId}`;

/**
 * The Worked_Example key for two ids in either order: the ids sorted by
 * UTF-16 code unit order (not locale order, so every runtime agrees) and
 * joined with "+".
 */
export function workedExampleKey(a: CatalogEntryId, b: CatalogEntryId): WorkedExampleKey {
  return a < b ? `${a}+${b}` : `${b}+${a}`;
}

const EXAMPLES: Readonly<Record<WorkedExampleKey, string>> = {
  // --- cat-facts -----------------------------------------------------------
  "cat-facts+cleveland-art":
    "The length of the longest data[].fact, in characters, divided by 40 picks which of the three Cleveland artworks is hung (wrapping round), and the shorter that fact, the brighter the artwork's image glows.",
  "cat-facts+dog-ceo":
    "Every data[].fact that mentions dogs makes the dog flinch: the photo from message shakes by the number of dog mentions divided by 3, so the cats' gossip visibly rattles the beagle.",
  "cat-facts+frankfurter":
    "Each data[].fact is priced at one US dollar per word and shown as a stat in yen using the JPY rate, so the wordiest fact costs the most and a weaker yen inflates every price.",
  "cat-facts+jokeapi":
    "The joke's delivery is quoted as if a cat said it, and its length in characters divided by 10 (1 to 3) sets how many data[].fact strings are listed beneath it as the cat's rebuttal.",
  "cat-facts+met-museum":
    "The first four-digit year in objectDate, modulo the number of facts, picks which data[].fact becomes the painting's alt text and caption, so each artwork gets its own cat commentary.",
  "cat-facts+noaa-kp-index":
    "The highest Kp in the sample sets how hard the list of cat facts shakes (Kp / 9), and at Kp 5 or more, a geomagnetic storm, the title changes to warn that the cats are acting strangely.",
  "cat-facts+noaa-tides":
    "The water level data[0].v, in metres, doubled and rounded down (1 to 3), sets how many cat facts stay above water in the list; a stat counts the rest as drowned facts.",
  "cat-facts+open-meteo":
    "current.wind_speed_10m sorts the cat facts: in calm air (under 10 km/h) they are listed shortest first, in wind longest first as if blown into a heap, and the list shakes by wind / 40.",
  "cat-facts+poetrydb":
    "Half the word count of the shortest data[].fact, rounded down, sets how many lines of the poem are listed, so a terse cat cuts the poet short.",
  "cat-facts+sunrise-sunset":
    "results.day_length, turned into hours of daylight, lets one cat fact be listed per 4 hours of sun (1 to 3); the rest are shown as asleep until the sunrise time.",
  "cat-facts+usgs-earthquakes":
    "The number of quakes with properties.mag of 2 or more picks which of the three facts is quoted (modulo 3), and the largest mag shakes that quote by mag / 7.",

  // --- cleveland-art -------------------------------------------------------
  "cleveland-art+dog-ceo":
    "The first letter of the breed in the message URL path, as its alphabet position modulo 3, picks which Cleveland artwork is shown, and the breed replaces the first word of that artwork's title so the dog takes over the portrait.",
  "cleveland-art+frankfurter":
    "Each artwork's age in years, from its creation_date to the rates' date, is multiplied by the EUR rate into an appraisal stat in euros, and the artworks are listed dearest first.",
  "cleveland-art+jokeapi":
    "The joke's setup length in characters, modulo 3, picks which artwork is shown, and the delivery becomes that artwork's caption quote, attributed to its creators[].description.",
  "cleveland-art+met-museum":
    "The gap in years between the Met objectDate and each Cleveland creation_date sorts the three Cleveland artworks nearest in time first, and the closest one's image glows brightest.",
  "cleveland-art+noaa-kp-index":
    "The latest Kp divided by 9 sets the glow on every artwork image, and at Kp 4 or more the artworks are listed in reverse, as if the aurora rearranged the gallery overnight.",
  "cleveland-art+noaa-tides":
    "The water level data[0].v floods the gallery from the bottom: a meter shows v / 2, and once v passes 1.5 m only the artwork with the newest creation_date is still shown.",
  "cleveland-art+open-meteo":
    "current.temperature_2m picks what hangs in the lab: below 10 °C the artwork with the oldest creation_date, otherwise the newest, so a cold city gets the oldest canvas.",
  "cleveland-art+poetrydb":
    "Each artwork's title word count, wrapping round the poem's lines, picks one line of the poem as that artwork's caption quote, with the poem's author in the by line.",
  "cleveland-art+sunrise-sunset":
    "results.day_length decides how many of the three artworks are lit, one per 3.5 hours of daylight, and the unlit ones are listed by title only, in the dark.",
  "cleveland-art+usgs-earthquakes":
    "The deepest quake's depth (the third number in geometry.coordinates, in km) divided by 200 sets how hard the artwork's image shakes, and the quake count modulo 3 picks which artwork is shown.",

  // --- dog-ceo -------------------------------------------------------------
  "dog-ceo+frankfurter":
    "The letter count of the breed in the message URL path, modulo 4, picks which of the four rates is shown, relabelled as treats per dollar in that currency.",
  "dog-ceo+jokeapi":
    "The joke's delivery is quoted with the breed from the message URL path as its by line, and the dog photo shakes by the number of question marks and exclamation marks in the setup divided by 3.",
  "dog-ceo+met-museum":
    "The breed from the message URL path replaces the artist, so the painting is credited to a beagle, and the artwork's age from objectDate divided by 300 sets how strongly the dog photo glows.",
  "dog-ceo+noaa-kp-index":
    "The number of 3-hour slots with Kp of 3 or more sets a meter of how loudly the breed from the message URL path howls at the aurora, and the dog photo shakes by that count / 8.",
  "dog-ceo+noaa-tides":
    "The water level data[0].v decides whether the dog swims: above 1.4 m the text says the breed from the message URL path is paddling at metadata.name, and the photo glows by v / 2.",
  "dog-ceo+open-meteo":
    "current.temperature_2m below 5 °C makes the dog shiver: the photo shakes by (5 − temperature) / 10, and current.wind_speed_10m appears as the breed's ear-flap speed.",
  "dog-ceo+poetrydb":
    "The letter count of the breed in the message URL path sets how many lines of the poem are listed, and the title becomes an ode to that breed.",
  "dog-ceo+sunrise-sunset":
    "Hours of daylight from results.day_length set a walk-time meter (hours / 12) and the same value as the dog photo's glow, so a short northern day leaves a dim, unwalked dog.",
  "dog-ceo+usgs-earthquakes":
    "The number of quakes in features, divided by 8, sets how hard the dog photo shakes, and the largest properties.mag is shown as a stat labelled with the breed's alarm level.",

  // --- frankfurter ---------------------------------------------------------
  "frankfurter+jokeapi":
    "The INR rate divided by 30, rounded down (1 to 4), sets how many times the delivery is repeated in a list, in capitals from the second time on, so a weak rupee inflates the punchline.",
  "frankfurter+met-museum":
    "The artwork's age in years, from objectDate to the rates' date, is shown as a stat priced in yen with the JPY rate, and the image glows by the JPY rate / 200.",
  "frankfurter+noaa-kp-index":
    "The highest Kp devalues every rate: each is shown multiplied by (1 − Kp / 20), the list is sorted by how far each fell, and a meter shows the storm at Kp / 9.",
  "frankfurter+noaa-tides":
    "The water level data[0].v, read as a percentage swing, rescales every rate as rate × (1 + v / 100), and a meter shows how far the largest rate floated on the tide.",
  "frankfurter+open-meteo":
    "current.temperature_2m sets the order of the rate list, rising on a day above 10 °C and falling on a colder one, and the top rate glows by temperature / 40.",
  "frankfurter+poetrydb":
    "The letter count of the poem's title sets how many decimal places each rate is shown with, so a long title gives absurdly precise money.",
  "frankfurter+sunrise-sunset":
    "Each rate is divided by the hours of daylight from results.day_length and shown as currency per daylight hour, so a short winter day makes every dollar look rich.",
  "frankfurter+usgs-earthquakes":
    "The sum of every properties.mag becomes a damage bill in US dollars, shown in each currency with its rate, and the strongest quake's mag / 7 shakes the bill.",

  // --- jokeapi -------------------------------------------------------------
  "jokeapi+met-museum":
    "The word count of the Met title sets how many words of the delivery are revealed at once, with the rest behind a button, so a long-titled print gives away the punchline fast.",
  "jokeapi+noaa-kp-index":
    "The highest Kp sets the comic timing: under Kp 4 the delivery is quoted plainly, at 4 or more each word is followed by an ellipsis as if the signal is breaking up, and the quote shakes by Kp / 9.",
  "jokeapi+noaa-tides":
    "The water level data[0].v sinks the punchline: the delivery is listed word by word, and every word after the first v × 4 is replaced by \"blub\".",
  "jokeapi+open-meteo":
    "current.weather_code sets the delivery: under a clear sky (code 0) the punchline is quoted with a glow, and under any cloud it hides behind a button while the setup shakes by wind_speed_10m / 30.",
  "jokeapi+poetrydb":
    "The setup becomes the poem's first line and the delivery replaces the poem line closest to it in length, quoted with the poet as the by line.",
  "jokeapi+sunrise-sunset":
    "The minutes from results.sunset to results.civil_twilight_end become the pause before the punchline: one dot per 5 minutes of twilight is shown before the delivery.",
  "jokeapi+usgs-earthquakes":
    "The properties.place of the strongest quake is written into the setup as where the joke is told, and that quake's mag / 7 sets how hard the delivery shakes.",

  // --- met-museum ----------------------------------------------------------
  "met-museum+noaa-kp-index":
    "The trend of Kp across the sample (last Kp minus first Kp) tilts the painting: a rising storm shakes the image by the rise / 3, a falling one makes it glow by the fall / 3.",
  "met-museum+noaa-tides":
    "The water level data[0].v decides whether the painting stays hung: above 1.4 m the image is replaced by text saying the work by artistDisplayName was carried upstairs, and a button brings it back.",
  "met-museum+open-meteo":
    "current.temperature_2m warms the painting, which glows by temperature / 30, and below 5 °C the medium text is shown frozen, as in \"frozen oil on canvas\".",
  "met-museum+poetrydb":
    "The word count of the Met title, wrapping round the poem's lines, picks the line that becomes the image's alt text and caption, with the poem's author in the by line instead of the artist.",
  "met-museum+sunrise-sunset":
    "The painting is lit by the sun: results.day_length / 86400 sets the image glow, and when results.sunset is before 12:00 UTC the title is marked as seen after dark.",
  "met-museum+usgs-earthquakes":
    "The newest quake's mag / 5 sets how hard the Met image shakes, and its properties.place is written into the caption as where the painting felt it.",

  // --- noaa-kp-index -------------------------------------------------------
  "noaa-kp-index+noaa-tides":
    "The highest Kp adds a storm surge to the tide: the water level data[0].v is shown raised by Kp × 5 cm, and the surge meter glows once Kp reaches 5.",
  "noaa-kp-index+open-meteo":
    "Open-Meteo's latitude sets the aurora threshold: only the 3-hour Kp slots strong enough to be seen that far from the pole are listed, and an aurora-chance meter rises with the highest of them.",
  "noaa-kp-index+poetrydb":
    "Each 3-hour Kp, rounded and at least 1, sets how many words of the matching poem line are shown, so the poem stutters in step with the magnetic field.",
  "noaa-kp-index+sunrise-sunset":
    "The Kp readings are filtered to the time_tag slots that fall between results.sunset and the next sunrise, when an aurora could be seen, and the highest of those sets the meter.",
  "noaa-kp-index+usgs-earthquakes":
    "Each quake is matched to the 3-hour Kp slot containing its time, and the quake list is sorted by mag × that Kp, a mock ranking of which quakes the sun is to blame for.",

  // --- noaa-tides ----------------------------------------------------------
  "noaa-tides+open-meteo":
    "current.wind_speed_10m pushes the sea: the water level data[0].v is shown raised by wind / 100 m of wind set-up, and the flood-risk meter shakes by wind / 40.",
  "noaa-tides+poetrydb":
    "The water level data[0].v, times 4 and rounded down (1 to 6), sets how many poem lines stay above the waterline, and the next line is shown half submerged, its second half replaced by waves.",
  "noaa-tides+sunrise-sunset":
    "The water level data[0].v is divided by the hours of daylight from results.day_length and shown as metres per daylight hour, and the shorter the day, the harder that stat shakes.",
  "noaa-tides+usgs-earthquakes":
    "The distance from the tide station's metadata.lat and metadata.lon to each quake's geometry.coordinates sorts the quake list nearest first, and the nearest quake's mag makes the water level stat shake.",

  // --- open-meteo ----------------------------------------------------------
  "open-meteo+poetrydb":
    "current.temperature_2m chills the poem: below 10 °C every line is cut after its fifth word, and the warmer it is, the more the poem's quote glows (temperature / 35).",
  "open-meteo+sunrise-sunset":
    "current.weather_code dims the daylight: each step of the code cuts the shown results.day_length by 10%, and a meter shows the cloud-adjusted daylight as a share of 24 hours.",
  "open-meteo+usgs-earthquakes":
    "Each quake's depth (the third number in geometry.coordinates, in km) is compared with current.temperature_2m in °C: deeper quakes are listed as warm and deep, the rest as cold and shallow, and a meter shows the warm share.",

  // --- poetrydb ------------------------------------------------------------
  "poetrydb+sunrise-sunset":
    "The daylight share of the day (results.day_length / 86400) splits the poem: that share of the lines is listed in daylight, and the rest are shown as a single quote after sunset.",
  "poetrydb+usgs-earthquakes":
    "Each listed quake gets one poem line as its epitaph, in order, and lines for quakes of properties.mag 2 or more are shown in capitals and shake by mag / 6.",

  // --- sunrise-sunset ------------------------------------------------------
  "sunrise-sunset+usgs-earthquakes":
    "Each quake's properties.time is checked against results.sunrise and results.sunset: quakes that struck in darkness are listed first as night tremors, and a meter shows the night share.",
};

/** All 66 Worked_Examples, keyed by `workedExampleKey`. Frozen. */
export const WORKED_EXAMPLES: Readonly<Record<WorkedExampleKey, string>> = Object.freeze(EXAMPLES);

/**
 * The Worked_Example for two Catalog_Entry ids in either order, or undefined
 * when either value is not a string, both are the same id, or the Pair has no
 * Worked_Example (a Dead_Card or an unknown id). Only the object's own keys
 * count, so names such as "constructor" or "__proto__" never match.
 */
export function getWorkedExample(a: unknown, b: unknown): string | undefined {
  if (typeof a !== "string" || typeof b !== "string" || a === b) return undefined;
  const key = workedExampleKey(a, b);
  return Object.hasOwn(WORKED_EXAMPLES, key) ? WORKED_EXAMPLES[key] : undefined;
}
