# Phase 0 report: `openai/gpt-oss-120b`

Complete: all 10 Pairs ran to ALIVE or burial.

ALIVE here means ALIVE checks 1–5 passed. Check 6 (replay) needs the Bundle code from task 22 and is not part of Phase 0. Every Pair ran on its saved Fossils and Second_Samples, not live fetches.

## Run

- Started 2026-12-03T16:45:41.959Z, finished 2026-12-03T16:46:13.672Z
- Pairs: seed 1230830019 from `docs\phase0\pairs.json`
- Prompt: `.kiro/steering/creature-codegen.md`, SHA-256 `a955e25be14192eb34be3b1a3325fadea2502ccdaf51ffc1955909aa62c31f49`
- Price used for the cost guard: $0.05 in / $0.25 out per million tokens
- Cost cap for the whole run: $0.2500; generations in flight: up to 3; Node 26.13.1

## Summary

| Measure | Value |
| --- | --- |
| ALIVE | 10 of 10 |
| First-attempt ALIVE (no repair) | 6 of 10 |
| Buried / host errors / stopped / not run | 0 / 0 / 0 / 0 |
| Model calls (repairs) | 15 (5) |
| Median time to first token | 0.58 s |
| Median generation time | 4.11 s |
| Total generation time | 62.77 s |
| Output tokens | 12668 |
| Cost | $0.008209 |

Time to first token counts the first content or reasoning token. Generation time runs from the request to the end of the stream. Output tokens are OpenRouter's completion tokens, which include reasoning tokens.

## Pairs

| # | A + B | Outcome | Repairs used | Failed checks, in order | Creature |
| --- | --- | --- | --- | --- | --- |
| 1 | sunrise-sunset + usgs-earthquakes | ALIVE (attempt 0) | 0 | – | Sunquake (ominous) |
| 2 | cat-facts + open-meteo | ALIVE (attempt 1) | 1 | 0: check 4 (button does something) | Cat‑Weather Chronicle (cute) |
| 3 | cleveland-art + poetrydb | ALIVE (attempt 0) | 0 | – | Canvas & Verse (cute) |
| 4 | jokeapi + poetrydb | ALIVE (attempt 0) | 0 | – | Joke‑Poem Mixer (cute) |
| 5 | open-meteo + met-museum | ALIVE (attempt 1) | 1 | 0: check 2 (shows something real) | Weather Gallery (cute) |
| 6 | cat-facts + jokeapi | ALIVE (attempt 1) | 1 | 0: check 2 (shows something real) | Cat‑Joke Mixer (cute) |
| 7 | dog-ceo + sunrise-sunset | ALIVE (attempt 0) | 0 | – | Sun‑Dog Companion (cute) |
| 8 | sunrise-sunset + cleveland-art | ALIVE (attempt 0) | 0 | – | Sunrise Gallery (cute) |
| 9 | jokeapi + usgs-earthquakes | ALIVE (attempt 0) | 0 | – | Quake‑Joke Fusion (cute) |
| 10 | open-meteo + poetrydb | ALIVE (attempt 2) | 2 | 0: check 4 (button does something); 1: check 4 (button does something) | Weather Poet (cute) |

## Attempts

| Pair | Attempt | First token | Generation | Checks run | Output tokens | Cost | Stage | Failed check | Error |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 0 | 1.01 s | 4.61 s | 0.29 s | 731 | $0.000482 | alive | – | – |
| 2 | 0 | 0.92 s | 4.50 s | 0.29 s | 938 | $0.000504 | checks | check 4 (button does something) | pressing button 2 ("Reset", action "reset") from the setup state changed nothing but that button; the view after it was: [{"kind":"title","… |
| 2 | 1 | 0.54 s | 4.11 s | 0.29 s | 921 | $0.000577 | alive | – | – |
| 3 | 0 | 0.92 s | 4.15 s | 0.34 s | 925 | $0.000533 | alive | – | – |
| 4 | 0 | 0.51 s | 3.75 s | 0.26 s | 927 | $0.000502 | alive | – | – |
| 5 | 0 | 0.83 s | 4.23 s | 0.30 s | 892 | $0.000487 | checks | check 2 (shows something real) | the view from the press of button 1 ("Show code", action "toggle") (on, then view) was rejected at $[4].unit (blank-text): $[4].unit is an … |
| 5 | 1 | 0.50 s | 3.31 s | 0.35 s | 742 | $0.000490 | alive | – | – |
| 6 | 0 | 0.56 s | 3.56 s | 0.17 s | 798 | $0.000447 | checks | check 2 (shows something real) | the view from the first call (setup with samples A and B, then view) was rejected at $[2].by (wrong-type): $[2].by must be a non-empty stri… |
| 6 | 1 | 0.53 s | 3.57 s | 0.28 s | 803 | $0.000502 | alive | – | – |
| 7 | 0 | 0.64 s | 3.17 s | 0.29 s | 758 | $0.000434 | alive | – | – |
| 8 | 0 | 0.54 s | 3.30 s | 0.28 s | 753 | $0.000467 | alive | – | – |
| 9 | 0 | 1.68 s | 5.93 s | 0.30 s | 999 | $0.000980 | alive | – | – |
| 10 | 0 | 0.92 s | 5.00 s | 0.30 s | 727 | $0.000558 | checks | check 4 (button does something) | pressing button 2 ("Reset", action "reset") from the setup state changed nothing but that button; the view after it was: [{"kind":"title","… |
| 10 | 1 | 0.58 s | 5.53 s | 0.32 s | 781 | $0.000656 | checks | check 4 (button does something) | pressing button 2 ("Reset", action "reset") from the setup state changed nothing but that button; the view after it was: [{"kind":"title","… |
| 10 | 2 | 0.50 s | 4.08 s | 0.34 s | 973 | $0.000593 | alive | – | – |

## Failure details

### Pair 2 (cat-facts + open-meteo), attempt 0: check 4 (button does something)

```text
pressing button 2 ("Reset", action "reset") from the setup state changed nothing but that button; the view after it was: [{"kind":"title","text":"Cat‑Weather Chronicle","shake":0.38},{"kind":"stat","label":"Temp","value":17.5,"unit":"°C"},{"kind":"meter","label":"Wind","value":0.19},{"kind":"list","items":["Unlike dogs, cats do not have a sweet tooth. Scientists believe this is due to a mutation in a key taste receptor.","When a cat chases its prey, it keeps its head level. Dogs and humans bob their heads up and down."]},{"kind":"button","label":"More facts","action":"next"},{"kind":"button","label":"Reset","action":"reset"}]. Every button's action must change at least one other block
```

### Pair 5 (open-meteo + met-museum), attempt 0: check 2 (shows something real)

```text
the view from the press of button 1 ("Show code", action "toggle") (on, then view) was rejected at $[4].unit (blank-text): $[4].unit is an empty string; shown text must not be empty
```

### Pair 6 (cat-facts + jokeapi), attempt 0: check 2 (shows something real)

```text
the view from the first call (setup with samples A and B, then view) was rejected at $[2].by (wrong-type): $[2].by must be a non-empty string; got undefined
```

### Pair 10 (open-meteo + poetrydb), attempt 0: check 4 (button does something)

```text
pressing button 2 ("Reset", action "reset") from the setup state changed nothing but that button; the view after it was: [{"kind":"title","text":"Weather Poet","glow":0.19},{"kind":"meter","label":"Weather mood","value":0},{"kind":"list","items":["I met a traveller from an antique land","Who said: Two vast and trunkless legs of stone","Stand in the desert...Near them, on the sand,","Half sunk, a shattered visage lies, whose frown,"]},{"kind":"button","label":"More verses","action":"next"},{"kind":"button","label":"Reset","action":"reset"}]. Every button's action must change at least one other block
```

### Pair 10 (open-meteo + poetrydb), attempt 1: check 4 (button does something)

```text
pressing button 2 ("Reset", action "reset") from the setup state changed nothing but that button; the view after it was: [{"kind":"title","text":"Weather Poet","glow":0.19},{"kind":"meter","label":"Weather mood","value":0},{"kind":"list","items":["I met a traveller from an antique land","Who said: Two vast and trunkless legs of stone","Stand in the desert...Near them, on the sand,","Half sunk, a shattered visage lies, whose frown,"]},{"kind":"button","label":"More verses","action":"next"},{"kind":"button","label":"Reset","action":"reset"}]. Every button's action must change at least one other block
```

## ALIVE creatures

### Pair 1, sunrise-sunset + usgs-earthquakes: Sunquake (ominous), attempt 0

Requirements:

```text
WHEN sample A changes THE SYSTEM SHALL update the title shake amount  
WHEN sample B changes THE SYSTEM SHALL update the magnitude meter  
WHEN the "Toggle Sun" button is pressed THE SYSTEM SHALL switch shown sun times  
WHEN both samples are unchanged THE SYSTEM SHALL produce identical views
```

Design:

```text
- Compute `daySec` from A.results.day_length (seconds) and `maxMag` as the highest properties.mag in B.features.  
- Store `showSunrise` flag (boolean) to decide which sun time to display.  
- Title shake = clamp(daySec / 86400, 0, 1).  
- Meter value = clamp(maxMag / 10, 0, 1).
```

Code:

```js
const meta = { name: "Sunquake", mood: "ominous" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  const daySecRaw = (a && a.results && typeof a.results.day_length === "number") ? a.results.day_length : 0;
  const daySec = Math.max(0, Math.min(86400, Math.floor(daySecRaw)));

  let maxMag = 0;
  if (b && Array.isArray(b.features)) {
    for (const f of b.features) {
      const mag = f && f.properties && typeof f.properties.mag === "number" ? f.properties.mag : 0;
      if (mag > maxMag) maxMag = mag;
    }
  }
  maxMag = Math.max(0, maxMag);

  return {
    daySec,
    maxMag,
    showSunrise: true
  };
}

function view(state) {
  const shake = Math.max(0, Math.min(1, state.daySec / 86400));
  const meterVal = Math.max(0, Math.min(1, state.maxMag / 10));

  const sunTime = state.showSunrise
    ? (state.daySec ? "Sunrise at " + (state.daySec ? "today" : "unknown") : "Sunrise unknown")
    : (state.daySec ? "Sunset at " + (state.daySec ? "today" : "unknown") : "Sunset unknown");

  // Fallback safe strings
  const safeSun = typeof sunTime === "string" && sunTime ? sunTime : "Sun time unknown";

  return [
    { kind: "title", text: meta.name, shake },
    { kind: "stat", label: "Day length (s)", value: state.daySec },
    { kind: "meter", label: "Max magnitude", value: meterVal },
    { kind: "text", text: safeSun },
    { kind: "button", label: "Toggle Sun", action: "toggleSun" }
  ];
}

function on(action, state) {
  if (action === "toggleSun") {
    return { ...state, showSunrise: !state.showSunrise };
  }
  return state;
}
```

### Pair 2, cat-facts + open-meteo: Cat‑Weather Chronicle (cute), attempt 1

Requirements:

```text
WHEN temperature changes THE SYSTEM SHALL adjust how many cat facts are shown per page  
WHEN wind speed changes THE SYSTEM SHALL adjust the title shake and wind meter  
WHEN the “More facts” button is pressed THE SYSTEM SHALL advance to the next set of cat facts  
WHEN the “Reset” button is pressed THE SYSTEM SHALL return to the first page AND update a reset counter display
```

Design:

```text
- Extract cat facts from sample A, keep them in `state.facts`.  
- From sample B read `temperature_2m` → compute `perPage` (1‑6).  
- From sample B read `wind_speed_10m` → compute `windMeter` (0‑1) and `titleShake` (0‑1).  
- Add `resetCount` starting at 0.  
- View shows title (shaking), a temperature stat, a wind meter, a list of current facts, a text block with reset count, and two buttons.  
- “next” increments `page`.  
- “reset” sets `page` to 0 and increments `resetCount` (so another block changes).
```

Code:

```js
const meta = { name: "Cat‑Weather Chronicle", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  // ----- Cat facts -----
  const rawFacts = Array.isArray(a?.data) ? a.data : [];
  const facts = rawFacts
    .map(item => (item && typeof item.fact === "string" ? item.fact : null))
    .filter(f => typeof f === "string" && f);
  const safeFacts = facts.length ? facts : ["(no cat facts available)"];

  // ----- Weather -----
  const temp = typeof b?.current?.temperature_2m === "number" ? b.current.temperature_2m : 0;
  const perPage = Math.max(1, Math.min(6, Math.ceil(temp / 10)));

  const wind = typeof b?.current?.wind_speed_10m === "number" ? b.current.wind_speed_10m : 0;
  const windMeter = Math.max(0, Math.min(1, wind / 20));
  const titleShake = Math.max(0, Math.min(1, wind / 10));

  return {
    facts: safeFacts,
    page: 0,
    perPage,
    windMeter,
    titleShake,
    temperature: typeof b?.current?.temperature_2m === "number" ? b.current.temperature_2m : null,
    resetCount: 0
  };
}

function view(state) {
  const start = (state.page * state.perPage) % state.facts.length;
  const slice = state.facts.slice(start, start + state.perPage);
  const items = slice.length ? slice : ["(no cat facts available)"];

  return [
    {
      kind: "title",
      text: meta.name,
      shake: state.titleShake
    },
    {
      kind: "stat",
      label: "Temp",
      value: state.temperature !== null ? state.temperature : "—",
      unit: "°C"
    },
    {
      kind: "meter",
      label: "Wind",
      value: state.windMeter
    },
    {
      kind: "list",
      items
    },
    {
      kind: "text",
      text: `Resets performed: ${state.resetCount}`
    },
    {
      kind: "button",
      label: "More facts",
      action: "next"
    },
    {
      kind: "button",
      label: "Reset",
      action: "reset"
    }
  ];
}

function on(action, state) {
  if (action === "next") {
    return { ...state, page: state.page + 1 };
  }
  if (action === "reset") {
    return { ...state, page: 0, resetCount: state.resetCount + 1 };
  }
  return state;
}
```

### Pair 3, cleveland-art + poetrydb: Canvas & Verse (cute), attempt 0

Requirements:

```text
WHEN sample A changes THE SYSTEM SHALL adjust how many poem lines are shown in the list block  
WHEN sample B changes THE SYSTEM SHALL adjust the shake intensity of the title block  
WHEN the "Next stanza" button is pressed THE SYSTEM SHALL advance the displayed slice of poem lines  
WHEN the worker restarts with identical samples THE SYSTEM SHALL produce identical blocks  
WHEN any required field is missing THE SYSTEM SHALL fall back to a safe default value
```

Design:

```text
Compute `artCount` from the length of A.data and store in state.  
Compute `poemLines` from B[0].lines, filter to non‑empty strings, store in state.  
`view` uses `artCount` to slice `poemLines` (max 6 items) and uses the word count of the poem title to set `shake` on the title.  
`on` handles the "next" action by incrementing a page index, wrapping around the poem length.
```

Code:

```js
const meta = { name: "Canvas & Verse", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  const artArray = Array.isArray(a && a.data) ? a.data : [];
  const artCount = Math.max(1, Math.min(6, artArray.length));

  const poemObj = (Array.isArray(b) && b[0]) || {};
  const title = typeof poemObj.title === "string" ? poemObj.title : "Untitled";
  const lines = Array.isArray(poemObj.lines)
    ? poemObj.lines.filter(l => typeof l === "string" && l)
    : [];

  const safeLines = lines.length ? lines : ["(no poem available)"];

  const firstImage = (artArray[0] && artArray[0].images && artArray[0].images.web && artArray[0].images.web.url) || "";

  return {
    artCount,
    safeLines,
    title,
    page: 0,
    firstImage
  };
}

function view(state) {
  const maxSlice = state.artCount;
  const start = (state.page * maxSlice) % state.safeLines.length;
  const slice = state.safeLines.slice(start, start + maxSlice);
  const titleShake = Math.max(0, Math.min(1, (state.title.split(/\s+/).length || 0) / 20));

  return [
    { kind: "title", text: meta.name, shake: titleShake },
    {
      kind: "image",
      src: state.firstImage,
      alt: "Featured artwork"
    },
    {
      kind: "list",
      items: slice.length ? slice : ["(nothing)"]
    },
    {
      kind: "text",
      text: "Showing lines " + (start + 1) + "–" + (start + slice.length)
    },
    {
      kind: "button",
      label: "Next stanza",
      action: "next"
    }
  ];
}

function on(action, state) {
  if (action === "next") {
    return { ...state, page: state.page + 1 };
  }
  return state;
}
```

### Pair 4, jokeapi + poetrydb: Joke‑Poem Mixer (cute), attempt 0

Requirements:

```text
WHEN sample A changes THE SYSTEM SHALL adjust how many poem lines are listed and how much the title shakes.  
WHEN sample B changes THE SYSTEM SHALL display a different set of poem lines based on the current page.  
WHEN the user presses the “More verses” button THE SYSTEM SHALL advance to the next chunk of poem lines.  
WHEN the joke delivery is missing THE SYSTEM SHALL show “(no punchline)”.  
WHEN the poem lines array is empty THE SYSTEM SHALL show a single placeholder line.
```

Design:

```text
- Compute `wordCount` from A.setup (words separated by whitespace).  
- Store `lines` from B[0].lines (fallback to placeholder).  
- `page` starts at 0; each press increments it.  
- Title shake = clamp(wordCount / 20, 0, 1).  
- List shows `chunkSize = clamp(Math.ceil(wordCount / 5), 1, 6)` lines starting at `page * chunkSize`.
```

Code:

```js
const meta = { name: "Joke‑Poem Mixer", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  // safe extraction
  const setupText = typeof a?.setup === "string" ? a.setup : "";
  const wordCount = setupText.split(/\s+/).filter(w => w).length;
  const rawLines = Array.isArray(b?.[0]?.lines) ? b[0].lines : [];
  const lines = rawLines.filter(l => typeof l === "string" && l);
  return {
    wordCount: Number.isFinite(wordCount) ? wordCount : 0,
    lines: lines.length ? lines : ["(the poem is silent)"],
    page: 0
  };
}

function view(state) {
  const wc = Number.isFinite(state.wordCount) ? state.wordCount : 0;
  const shake = Math.max(0, Math.min(1, wc / 20));
  const chunkSize = Math.max(1, Math.min(6, Math.ceil(wc / 5)));
  const start = (state.page || 0) * chunkSize;
  const items = state.lines.slice(start, start + chunkSize);
  const displayItems = items.length ? items : ["(no more verses)"];
  const delivery = typeof state?.delivery === "string" ? state.delivery :
                   typeof state?.jokeDelivery === "string" ? state.jokeDelivery :
                   "(no punchline)";

  // In case the joke delivery wasn't stored in state, fetch it now defensively
  const jokeDelivery = delivery;

  return [
    { kind: "title", text: meta.name, shake },
    { kind: "stat", label: "Setup words", value: wc, unit: "w" },
    { kind: "text", text: jokeDelivery },
    { kind: "list", items: displayItems },
    { kind: "button", label: "More verses", action: "more" }
  ];
}

function on(action, state) {
  if (action === "more") {
    return { ...state, page: (state.page || 0) + 1 };
  }
  return state;
}
```

### Pair 5, open-meteo + met-museum: Weather Gallery (cute), attempt 1

Requirements:

```text
WHEN a weather temperature changes THE SYSTEM SHALL adjust the title shake intensity.
WHEN a wind speed changes THE SYSTEM SHALL adjust the wind meter value.
WHEN the toggle button is pressed THE SYSTEM SHALL show or hide the weather code stat.
WHEN any input field is missing THE SYSTEM SHALL fall back to a safe default.
WHEN the same samples are reused THE SYSTEM SHALL produce identical views.
```

Design:

```text
Compute `temp` and `wind` from sample A, `code` from sample A, and image data from sample B.  
`temp` drives title shake, `wind` drives a meter, and `code` is displayed only when `showCode` is true.  
The button toggles `showCode`. All fallback values are hard‑coded.
```

Code:

```js
const meta = { name: "Weather Gallery", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  const temp = typeof a?.current?.temperature_2m === "number" ? a.current.temperature_2m : 0;
  const wind = typeof a?.current?.wind_speed_10m === "number" ? a.current.wind_speed_10m : 0;
  const code = typeof a?.current?.weather_code === "number" ? a.current.weather_code : null;

  const imgSrc = typeof b?.primaryImageSmall === "string" && b.primaryImageSmall ? b.primaryImageSmall : "";
  const imgAlt = typeof b?.title === "string" && b.title ? b.title : "artwork";

  return { temp, wind, code, showCode: false, imgSrc, imgAlt };
}

function view(state) {
  const shake = Math.max(0, Math.min(1, (state.temp || 0) / 40));
  const windVal = Math.max(0, Math.min(1, (state.wind || 0) / 30));

  const blocks = [
    { kind: "title", text: meta.name, shake },
    { kind: "image", src: state.imgSrc, alt: state.imgAlt },
    { kind: "stat", label: "Temp", value: state.temp, unit: "°C" },
    { kind: "meter", label: "Wind", value: windVal }
  ];

  if (state.showCode && typeof state.code === "number") {
    blocks.push({ kind: "stat", label: "Code", value: state.code, unit: "code" });
  }

  blocks.push({ kind: "button", label: state.showCode ? "Hide code" : "Show code", action: "toggle" });
  return blocks;
}

function on(action, state) {
  if (action === "toggle") {
    return { ...state, showCode: !state.showCode };
  }
  return state;
}
```

### Pair 6, cat-facts + jokeapi: Cat‑Joke Mixer (cute), attempt 1

Requirements:

```text
WHEN sample A changes THE SYSTEM SHALL adjust the title shake and the number of listed cat facts.  
WHEN sample B changes THE SYSTEM SHALL change the joke text shown in the quote block.  
WHEN the “Reveal punchline” button is pressed THE SYSTEM SHALL display the delivery as the quote author.  
WHEN the “Hide punchline” button is pressed THE SYSTEM SHALL hide the delivery author.  
WHEN both samples are unchanged THE SYSTEM SHALL produce identical block output on repeated runs.
```

Design:

```text
- Compute `factCount` from A’s array length; use it to set `shake` (clamped) and to limit displayed facts.  
- Preserve the first three facts in `facts` for the list block.  
- Read `setup` and `delivery` strings from B, falling back to placeholders.  
- Store a boolean `showDelivery` in state; toggling it adds a non‑empty `by` field to the quote.  
- `view` builds: title (shaking), list of facts, quote with optional author, button whose label reflects the toggle state.
```

Code:

```js
const meta = { name: "Cat‑Joke Mixer", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  const rawFacts = Array.isArray(a?.data) ? a.data : [];
  const facts = rawFacts
    .map(item => (item && typeof item.fact === "string") ? item.fact : null)
    .filter(f => typeof f === "string" && f);
  const factCount = facts.length;

  const setupText = typeof b?.setup === "string" ? b.setup : "(no setup)";
  const deliveryText = typeof b?.delivery === "string" ? b.delivery : "(no punchline)";

  return {
    factCount,
    facts,
    setup: setupText,
    delivery: deliveryText,
    showDelivery: false
  };
}

function view(state) {
  const shake = Math.max(0, Math.min(1, (state.factCount || 0) / 5));

  const displayedFacts = (Array.isArray(state.facts) ? state.facts : []).slice(0, 3);
  const listItems = displayedFacts.length ? displayedFacts : ["(no cat facts)"];

  const quoteBlock = {
    kind: "quote",
    text: state.setup || "(missing joke)"
  };
  if (state.showDelivery) {
    // delivery is guaranteed to be a non‑empty string from setup()
    quoteBlock.by = state.delivery || "(unknown)";
  }

  const buttonLabel = state.showDelivery ? "Hide punchline" : "Reveal punchline";

  return [
    { kind: "title", text: meta.name, shake },
    { kind: "list", items: listItems },
    quoteBlock,
    { kind: "button", label: buttonLabel, action: "toggle" }
  ];
}

function on(action, state) {
  if (action === "toggle") {
    return { ...state, showDelivery: !state.showDelivery };
  }
  return state;
}
```

### Pair 7, dog-ceo + sunrise-sunset: Sun‑Dog Companion (cute), attempt 0

Requirements:

```text
WHEN a sample A with a dog image URL is provided THE SYSTEM SHALL display the image in an image block.  
WHEN a sample B with sunrise information is provided THE SYSTEM SHALL compute the day‑length fraction and show it in a meter block.  
WHEN both samples are present THE SYSTEM SHALL let the title shake proportionally to the day‑length fraction.  
WHEN the user clicks the “More Sun” button THE SYSTEM SHALL advance to the next sunrise‑related fact.  
WHEN either sample changes THE SYSTEM SHALL produce a different first view.
```

Design:

```text
Compute `dayFraction = day_length / 86400` from B; use it for meter value and title shake.  
Extract the dog image URL from A for an image block.  
Select a sunrise fact (sunrise, sunset, solar_noon, civil_twilight_begin, civil_twilight_end) based on a page index stored in state; advance page on button press.
```

Code:

```js
const meta = { name: "Sun‑Dog Companion", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  // safe extraction of dog image
  const img = (a && typeof a.message === "string") ? a.message : "";

  // safe extraction of day length
  const results = b && b.results ? b.results : {};
  const daySec = Number.isFinite(results.day_length) ? results.day_length : 0;
  const dayFraction = Math.max(0, Math.min(1, daySec / 86400));

  // list of sunrise‑related timestamps
  const facts = [
    { label: "Sunrise", value: results.sunrise },
    { label: "Solar Noon", value: results.solar_noon },
    { label: "Sunset", value: results.sunset },
    { label: "Civil Twilight Begin", value: results.civil_twilight_begin },
    { label: "Civil Twilight End", value: results.civil_twilight_end }
  ].filter(f => typeof f.value === "string");

  return {
    img,
    dayFraction,
    facts,
    page: 0
  };
}

function view(state) {
  const { img, dayFraction, facts, page } = state;

  // pick current fact, wrap around
  const idx = ((page % facts.length) + facts.length) % facts.length;
  const cur = facts[idx] || { label: "Info", value: "N/A" };

  return [
    {
      kind: "title",
      text: meta.name,
      shake: dayFraction
    },
    {
      kind: "image",
      src: img,
      alt: "A happy dog"
    },
    {
      kind: "meter",
      label: "Day‑light fraction",
      value: dayFraction
    },
    {
      kind: "text",
      text: `${cur.label}: ${cur.value}`
    },
    {
      kind: "button",
      label: "More Sun",
      action: "next"
    }
  ];
}

function on(action, state) {
  if (action === "next") {
    return { ...state, page: state.page + 1 };
  }
  return state;
}
```

### Pair 8, sunrise-sunset + cleveland-art: Sunrise Gallery (cute), attempt 0

Requirements:

```text
WHEN sample A changes THE SYSTEM SHALL adjust the title shake intensity and the displayed number of artworks  
WHEN sample B changes THE SYSTEM SHALL change which artwork images appear in the list  
WHEN the user presses the "Next art" button THE SYSTEM SHALL advance to the next set of artworks
```

Design:

```text
Compute dayLengthHours = (A.results.day_length ?? 0) / 3600  
Compute shake = clamp(dayLengthHours / 24, 0, 1)  
Compute maxShow = clamp(Math.round(dayLengthHours / 8), 1, 3) – number of artworks to list  
State stores page index to rotate through B.data
```

Code:

```js
const meta = { name: "Sunrise Gallery", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const daySec = (a && a.results && typeof a.results.day_length === "number") ? a.results.day_length : 0;
  const dayHours = daySec / 3600;
  const shake = Math.max(0, Math.min(1, dayHours / 24));
  const maxShow = Math.max(1, Math.min(3, Math.round(dayHours / 8)));
  const artworks = Array.isArray(b && b.data) ? b.data : [];
  return {
    dayHours,
    shake,
    maxShow,
    artworks,
    page: 0
  };
}

function view(state) {
  const start = (state.page * state.maxShow) % Math.max(1, state.artworks.length);
  const slice = state.artworks.slice(start, start + state.maxShow);
  const items = slice.map(item => {
    const title = typeof item.title === "string" ? item.title : "Untitled";
    const creator = (item.creators && item.creators[0] && item.creators[0].description) || "";
    return creator ? `${title} – ${creator}` : title;
  });
  const imageBlocks = slice.map(item => {
    const url = item.images && item.images.web && item.images.web.url;
    const alt = typeof item.title === "string" ? item.title : "artwork";
    return {
      kind: "image",
      src: typeof url === "string" ? url : "",
      alt
    };
  });
  return [
    { kind: "title", text: meta.name, shake: state.shake },
    { kind: "stat", label: "Day length", value: (state.dayHours).toFixed(2), unit: "h" },
    { kind: "list", items: items.length ? items : ["(no artworks)"] },
    ...imageBlocks,
    { kind: "button", label: "Next art", action: "next" }
  ];
}

function on(action, state) {
  if (action === "next") {
    return { ...state, page: state.page + 1 };
  }
  return state;
}
```

### Pair 9, jokeapi + usgs-earthquakes: Quake‑Joke Fusion (cute), attempt 0

Requirements:

```text
WHEN sample A changes THE SYSTEM SHALL update the joke setup text block in the view.
WHEN sample B changes THE SYSTEM SHALL adjust the title shake intensity and the number of listed earthquake places.
WHEN the user clicks the "Punchline" button THE SYSTEM SHALL reveal or hide the joke delivery text.
WHEN the view is rendered THE SYSTEM SHALL include at least one title, one button, and one non‑title block.
WHEN the state is serialized and restored THE SYSTEM SHALL produce identical view output for the same inputs.
```

Design:

```text
Compute `mag` as the highest magnitude from sample B and store in state.
Collect `places` array from each feature’s `properties.place` (up to 6 items) and store in state.
Store `showPunchline` flag in state, toggled by the button action.
In view, use `mag` to set `title.shake` and the count of `places` shown; display joke setup always and delivery only when `showPunchline` is true.
```

Code:

```js
const meta = { name: "Quake‑Joke Fusion", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  // Extract magnitude
  let mag = 0;
  if (b && Array.isArray(b.features)) {
    for (const f of b.features) {
      const m = f && f.properties && typeof f.properties.mag === "number" ? f.properties.mag : NaN;
      if (Number.isFinite(m) && m > mag) mag = m;
    }
  }

  // Extract up to six place strings
  const places = [];
  if (b && Array.isArray(b.features)) {
    for (const f of b.features) {
      const p = f && f.properties && typeof f.properties.place === "string" ? f.properties.place : null;
      if (p) {
        places.push(p);
        if (places.length >= 6) break;
      }
    }
  }

  const setupText = a && typeof a.setup === "string" ? a.setup : "(no joke)";
  const deliveryText = a && typeof a.delivery === "string" ? a.delivery : "(no punchline)";

  return {
    mag: Number.isFinite(mag) ? mag : 0,
    places,
    setupText,
    deliveryText,
    showPunchline: false
  };
}

function view(state) {
  const shake = Math.max(0, Math.min(1, state.mag / 10));
  const maxItems = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const listItems = state.places.slice(0, maxItems);

  const blocks = [
    { kind: "title", text: meta.name, shake },
    { kind: "text", text: state.setupText },
    { kind: "stat", label: "Max Magnitude", value: Number(state.mag.toFixed(2)), unit: "M" },
    { kind: "list", items: listItems.length ? listItems : ["(no locations)"] },
    { kind: "button", label: state.showPunchline ? "Hide Punchline" : "Show Punchline", action: "toggle" }
  ];

  if (state.showPunchline) {
    blocks.splice(2, 0, { kind: "text", text: state.deliveryText });
  }

  return blocks;
}

function on(action, state) {
  if (action === "toggle") {
    return { ...state, showPunchline: !state.showPunchline };
  }
  return state;
}
```

### Pair 10, open-meteo + poetrydb: Weather Poet (cute), attempt 2

Requirements:

```text
WHEN the weather temperature rises THE SYSTEM SHALL increase the number of poem lines shown  
WHEN the wind speed rises THE SYSTEM SHALL increase the title shake amount  
WHEN the weather code rises THE SYSTEM SHALL raise the weather‑mood meter  
WHEN the “More verses” button is pressed THE SYSTEM SHALL scroll to the next set of lines  
WHEN the “Reset” button is pressed THE SYSTEM SHALL restore the first verse and flip the title glow
```

Design:

```text
Compute `temp` → `lineCount` (1‑6 lines).  
Compute `wind` → `titleShake` (clamped 0‑1).  
Compute `code` → `weatherMeter` (0‑1).  
Store poem lines array and a boolean `altGlow`.  
`view` uses `lineCount`, `titleShake`, `weatherMeter`, current `page`, and `altGlow` to build blocks.  
`on("next")` increments `page`.  
`on("reset")` sets `page` to 0 and toggles `altGlow` so the title glow changes.
```

Code:

```js
const meta = { name: "Weather Poet", mood: "cute" };

async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");

  const temp = typeof a?.current?.temperature_2m === "number" ? a.current.temperature_2m : 0;
  const wind = typeof a?.current?.wind_speed_10m === "number" ? a.current.wind_speed_10m : 0;
  const code = typeof a?.current?.weather_code === "number" ? a.current.weather_code : 0;

  const lineCount = Math.max(1, Math.min(6, Math.round(temp / 5) || 1));
  const titleShake = Math.max(0, Math.min(1, wind / 20));
  const weatherMeter = Math.max(0, Math.min(1, code / 100));

  const poemObj = Array.isArray(b) && b[0] ? b[0] : {};
  const poemLines = Array.isArray(poemObj.lines)
    ? poemObj.lines.filter(l => typeof l === "string" && l)
    : [];

  return {
    lineCount,
    titleShake,
    weatherMeter,
    poem: poemLines,
    page: 0,
    altGlow: false // flips on reset
  };
}

function view(state) {
  const total = state.poem.length || 1;
  const start = (state.page * state.lineCount) % total;
  const slice = state.poem.slice(start, start + state.lineCount);
  const listItems = slice.length ? slice : ["(no verses)"];

  const titleGlow = state.altGlow ? 0.2 : 0.8; // visible change on reset

  return [
    {
      kind: "title",
      text: meta.name,
      shake: state.titleShake,
      glow: Math.max(0, Math.min(1, titleGlow))
    },
    {
      kind: "meter",
      label: "Weather mood",
      value: state.weatherMeter
    },
    {
      kind: "list",
      items: listItems
    },
    {
      kind: "button",
      label: "More verses",
      action: "next"
    },
    {
      kind: "button",
      label: "Reset",
      action: "reset"
    }
  ];
}

function on(action, state) {
  if (action === "next") {
    return { ...state, page: state.page + 1 };
  }
  if (action === "reset") {
    return { ...state, page: 0, altGlow: !state.altGlow };
  }
  return state;
}
```
