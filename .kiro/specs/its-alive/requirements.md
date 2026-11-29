# Requirements Document

## Introduction

IT'S ALIVE! is a web app and the Kiroween 2026 hackathon entry in the Frankenstein category. A visitor picks two cards from a deck of free public APIs. A language model writes a tiny program, a "creature", that combines live data from both APIs. The visitor watches the creature's REQUIREMENTS, DESIGN and CODE stream into three panels. The creature then runs inside a locked frame, the page checks it, and the page either declares it ALIVE or buries it in a graveyard with a cause of death. A shared gallery replays past creatures from saved data, even when every upstream API is down.

The audience is learners and hackathon builders who want free data to build with. Public free-API lists rot (7 of 51 APIs tested on 28 Nov 2026 were dead) and coding assistants invent endpoints, so the product is a playful front end on a re-tested catalog that keeps a saved sample for every API and a worked example for every pair. The tone is Frankenstein's lab: funny, a little spooky, and easy to use.

This is one umbrella spec covering three areas, grouped below:

- **Part A, Morgue catalog:** the API catalog, fossils, pair scoring, the resurrect script and the api-morgue MCP server.
- **Part B, Creature pipeline:** fetching, generation, the creature contract, the locked frame, the ALIVE checks, repair and burial, trust, replay bundles, persistence and cost guards.
- **Part C, Lab UI:** the deck and matching, the streaming panels, the renderer, the ALIVE moment, the gallery and graveyard, seed creatures, credits, reporting and messages.
- **Part D, Platform and delivery:** hosting limits, availability, the build-time prompt import, licence and README.

Hard dates: the submission deadline is Friday 4 December 2026, 2:00 PM Pacific. The app must stay online and free until 29 January 2027.

Choices made where the brief left a question open are marked "(OD-n)" and listed in the Open decisions section at the end for the user to review.

## Glossary

- **Lab_App**: The whole IT'S ALIVE! product: the static front end, the Server, the D1 database, the Locked_Frame and the supporting tools.
- **Page**: The React + Vite front end running in the visitor's browser at the app's own origin, outside the Locked_Frame.
- **Server**: The single Cloudflare Worker (free plan) that serves the app's API endpoints. Not to be confused with Creature_Worker.
- **Database**: The Cloudflare D1 database (free plan) used by the Server.
- **Catalog**: The fixed list of API entries the Lab_App knows about, defined in the repository and bundled into the Server and Page at build time.
- **Catalog_Entry**: One API in the Catalog, with the fields listed in Requirement 1.
- **Live_Card**: A Catalog_Entry whose alive flag is true.
- **Dead_Card**: A Catalog_Entry whose alive flag is false.
- **Deck**: The Page component that presents Catalog_Entries as cards for the visitor to pick.
- **Pair**: An unordered set of two different Catalog_Entries, called A and B in the order the visitor picked them.
- **Pair_Scorer**: The function that computes a Pair_Score for a Pair.
- **Pair_Score**: An integer from 0 to 100 describing how well two APIs combine (OD-6).
- **Worked_Example**: A short stored text, one per Pair of Live_Cards, describing one real combination of the two APIs (OD-7).
- **Fetcher**: The Server component behind the /api/run endpoint that fetches upstream APIs.
- **Trimmed_Sample**: The JSON object produced by keeping only the Catalog_Entry's named fields from an upstream response, at most 1,536 bytes when serialised as UTF-8 JSON.
- **Fossil**: The last good Trimmed_Sample for a Catalog_Entry, used when a live fetch fails, always labelled as a fossil.
- **Second_Sample**: A saved Trimmed_Sample for a Catalog_Entry taken from the entry's second URL or parameter set, different from its Fossil, used by ALIVE check 3.
- **Input_Record**: A Trimmed_Sample together with its Catalog_Entry id, its source ("live" or "fossil") and the time it was fetched.
- **Media_Proxy**: The Server component behind the /api/media endpoint that fetches images from allow-listed hosts.
- **Run**: One visitor attempt to bring a creature to life from one Pair, identified by a Run_Id issued by the Server.
- **Run_Id**: An unguessable identifier the Server issues for each Run.
- **Attempt**: One model call within a Run: the first generation (attempt 0) or a repair (attempt 1 or 2).
- **Generator**: The Server component that builds the prompt, calls the model through OpenRouter and streams the output to the Page.
- **Prompt_Builder**: The Generator part that assembles the creature-codegen prompt text, the Trimmed_Samples and the Block list.
- **Creature_Codegen_Prompt**: The body of the creature-codegen steering file, with front matter removed, imported into the Server at build time.
- **Marker_Line**: One of the four lines `@@REQUIREMENTS@@`, `@@DESIGN@@`, `@@CODE@@`, `@@END@@`, each alone on its own line.
- **Generation_Text**: The complete text the model produced for one Attempt.
- **Stream_Splitter**: The Page component that splits streamed Generation_Text on Marker_Lines into requirements, design and code sections.
- **Marker_Formatter**: The function that joins requirements, design and code sections into Generation_Text with Marker_Lines.
- **Panels**: The three Page panels titled REQUIREMENTS, DESIGN and CODE.
- **Creature**: The program in the code section of Generation_Text, made of the four top-level names `meta`, `setup`, `view` and `on`.
- **Creature_Code**: The source text of a Creature.
- **Parse_Check**: The Page component that parses Creature_Code without executing it and checks its top-level shape.
- **Block**: One display item returned by `view`; one of the eight kinds title, text, stat, meter, list, quote, image, button.
- **Result_Block**: Any Block whose kind is not title and not button.
- **Block_Checker**: The pure function that decides whether a value returned by `view` is a valid list of Blocks.
- **Locked_Frame**: The single static HTML document, identical for every Creature, embedded by the Page as a sandboxed iframe from the app's own origin.
- **Frame_Policy**: The Content-Security-Policy response header served with the Locked_Frame, given in Requirement 15.
- **Creature_Worker**: The web worker the Locked_Frame starts from a Blob made by joining the Harness source and the Creature_Code.
- **Harness**: The fixed source text that wraps Creature_Code inside the Creature_Worker, provides the `alive` object, freezes randomness and the clock, and reports results and errors as data.
- **Execution**: One run of Creature code inside a fresh Creature_Worker: either `setup` followed by `view`, or `on` followed by `view`.
- **Renderer**: The fixed code inside the Locked_Frame that draws Blocks.
- **Port**: The MessagePort transferred from the Page to the Locked_Frame; the only channel between them after the handshake.
- **Fetch_Log**: The Page's own record of every `alive.fetch` request made by a Creature during an Execution.
- **Result**: The ordered list of Block lists a Creature shows: the Blocks after `setup` and `view`, followed by the Blocks after triggering each button's action once, in Block order (OD-11).
- **Verdict_Engine**: The Page component that runs the six ALIVE checks and decides the verdict.
- **Run_Controller**: The Page component that drives a Run through its stages to exactly one final state.
- **Stage**: One step of a Run: fetch, generate, parse, run, check, repair.
- **ALIVE**: The final Run state in which all six ALIVE checks passed.
- **Buried**: The final Run state in which the Run failed and was not repaired.
- **Tombstone**: The graveyard record of a Buried Run, showing the Pair, the Stage and the cause of death.
- **Bundle**: The saved record of a finished Run, listed in Requirement 30, from which the gallery replays.
- **Bundle_Store**: The Server and Database parts that hold Bundles, Tombstones and the Server's own copies of Generation_Text, Input_Records and image bytes.
- **Gallery**: The shared Page view that lists and replays ALIVE creatures.
- **Graveyard**: The shared Page view that lists Tombstones.
- **Seed_Creature**: One of six ALIVE Bundles present at launch so the Gallery is never empty.
- **Quota_Guard**: The Server component that counts model calls in the Database and enforces the daily limits.
- **Visitor_Key**: A salted hash of the visitor's IP address used for per-visitor counting (OD-9).
- **Credit_Line**: The attribution text (and link where required) that a Catalog_Entry's licence or terms require.
- **Report_Button**: The Page button, outside the Locked_Frame, that lets a visitor report a creature.
- **Resurrect_Script**: The command-line script that re-tests one Catalog_Entry live and refreshes its Fossil and Second_Sample.
- **Morgue_MCP**: The api-morgue MCP server exposing the tools list_apis, inspect_api, resurrect and score_pair.
- **Allowed_Image_Hosts**: The list of hostnames in a Catalog_Entry from which the Media_Proxy may fetch images.
- **UTC_Day**: The 24-hour period from 00:00:00 to 23:59:59 UTC (OD-8).

## Requirements

## Part A: Morgue catalog

### Requirement 1: Catalog entry structure

**User Story:** As a hackathon builder, I want every API in the deck to be described the same way, so that the app and its tools can rely on the same facts about each API.

#### Acceptance Criteria

1. THE Catalog SHALL store, for each Catalog_Entry, an id, a name, a one-line description, one fixed URL, the list of fields to keep, a second URL or parameter set, the Allowed_Image_Hosts, a Credit_Line, data-type tags, mood tags and an alive flag.
2. THE Catalog SHALL give each Catalog_Entry an id that is unique within the Catalog.
3. THE Catalog SHALL store, for each Live_Card, a Fossil and a Second_Sample in the repository.
4. FOR ALL Live_Cards, THE Catalog SHALL hold a Second_Sample whose serialised form differs from the serialised form of the entry's Fossil.
5. FOR ALL Trimmed_Samples stored in the Catalog, THE Catalog SHALL hold samples whose UTF-8 JSON serialisation is at most 1,536 bytes.
6. IF any Catalog_Entry is missing a field listed in criterion 1 or any Live_Card is missing a Fossil or Second_Sample, THEN THE build SHALL fail with a message naming the offending Catalog_Entry.

### Requirement 2: Live catalog contents

**User Story:** As a visitor, I want a deck of APIs that actually work today, so that the creatures I make use real data.

#### Acceptance Criteria

1. THE Catalog SHALL contain exactly twelve Live_Cards: USGS Earthquakes, NOAA planetary K-index, NOAA Tides, Open-Meteo, Sunrise-Sunset, Frankfurter, Cat Facts, PoetryDB, JokeAPI, Cleveland Museum of Art, Met Museum and Dog CEO.
2. THE Catalog SHALL configure USGS Earthquakes with the all_day GeoJSON summary feed as its fixed URL.
3. THE Catalog SHALL configure NOAA Tides with station 9414290 as its fixed parameter set and station 8518750 as its second parameter set.
4. THE Catalog SHALL configure Open-Meteo with current conditions for Delhi as its fixed parameter set.
5. THE Catalog SHALL configure Frankfurter with USD as the base currency and EUR, GBP, JPY and INR as the target currencies.
6. THE Catalog SHALL configure PoetryDB to fetch "Ozymandias" and SHALL trim the poem to at most 12 lines in the Trimmed_Sample.
7. THE Catalog SHALL configure every JokeAPI URL, including the second URL, with safe-mode enabled.
8. THE Catalog SHALL configure Cleveland Museum of Art URLs with the cc0=1 filter.
9. THE Catalog SHALL configure Met Museum with public-domain object id 436535 as its fixed parameter set and object id 45434 as its second parameter set.
10. THE Catalog SHALL configure Dog CEO with the beagle breed as its fixed parameter set.
11. THE Catalog SHALL record the licence or terms of each Live_Card in its Credit_Line: public domain for USGS Earthquakes, NOAA planetary K-index and NOAA Tides; CC BY 4.0 with required credit for Open-Meteo; a visible link to sunrise-sunset.org for Sunrise-Sunset.

### Requirement 3: Dead cards

**User Story:** As a visitor, I want a few dead APIs in the deck, so that I see for myself how free-API lists rot.

#### Acceptance Criteria

1. THE Catalog SHALL contain exactly three Dead_Cards: Quotable, SpaceX and Numbers API.
2. THE Catalog SHALL store the fixed URL each Dead_Card had when it was last tested, so that a Run using a Dead_Card makes a real request.
3. THE Catalog SHALL hold no Fossil for a Dead_Card.
4. THE Catalog SHALL exclude PokéAPI, Rick and Morty API, Scryfall, iTunes Search and TVMaze.

### Requirement 4: Upstream politeness

**User Story:** As a maintainer of a free public API, I want callers to identify themselves and not hammer my service, so that my service stays free for everyone.

#### Acceptance Criteria

1. WHEN the Fetcher, Media_Proxy or Resurrect_Script sends a request to an upstream host, THE sender SHALL include a User-Agent header that names IT'S ALIVE! and gives a contact URL.
2. THE Fetcher SHALL space requests to the same upstream host at least 1 second apart.
3. WHILE a live Trimmed_Sample for a Catalog_Entry is younger than the cache lifetime of 10 minutes, THE Fetcher SHALL return the cached Trimmed_Sample instead of calling the upstream host (OD-10).
4. WHEN a request to an upstream host would break the 1-second spacing in criterion 2, THE Fetcher SHALL return the cached Trimmed_Sample or, when no cache exists, the Fossil labelled as a fossil.
5. THE Fetcher SHALL send JokeAPI at most 120 requests per minute.

### Requirement 5: Pair scoring

**User Story:** As a visitor, I want to know which pairs combine well, so that I pick pairs likely to make an interesting creature.

#### Acceptance Criteria

1. THE Pair_Scorer SHALL compute a Pair_Score from the two Catalog_Entries' data-type tags and mood tags only.
2. FOR ALL pairs of Catalog_Entries A and B, THE Pair_Scorer SHALL return the same Pair_Score for (A, B) as for (B, A).
3. FOR ALL pairs of Catalog_Entries, THE Pair_Scorer SHALL return an integer from 0 to 100 and complete without throwing.
4. FOR ALL Pairs that differ only in whether the two entries share a join tag (place or time), THE Pair_Scorer SHALL give the Pair that shares the join tag a higher Pair_Score.
5. FOR ALL Pairs that differ only in whether the two entries have contrasting mood tags, THE Pair_Scorer SHALL give the Pair with contrasting moods a higher Pair_Score.
6. FOR ALL Pairs that differ only in whether both entries are tagged plain text, THE Pair_Scorer SHALL give the Pair where both are plain text a lower Pair_Score.
7. THE Pair_Scorer SHALL return, with each Pair_Score, a one-sentence reason naming the shared join tag or the mood contrast that raised the score.

### Requirement 6: Worked examples

**User Story:** As a learner, I want a worked example for every pair of live APIs, so that I see one real way to combine them.

#### Acceptance Criteria

1. THE Catalog SHALL store one Worked_Example for each of the 66 Pairs of Live_Cards (OD-7).
2. THE Catalog SHALL write each Worked_Example as a description of a value computed from one API's data that changes how the other API's data is shown.
3. WHEN the build finds a Pair of Live_Cards without a Worked_Example, THE build SHALL fail with a message naming the Pair.

### Requirement 7: Resurrect script

**User Story:** As the maintainer, I want to re-test an API live and refresh its saved sample, so that the catalog stays true after APIs change or die.

#### Acceptance Criteria

1. WHEN the maintainer runs the Resurrect_Script with a Catalog_Entry id, THE Resurrect_Script SHALL fetch the entry's fixed URL and second URL live with a 4-second limit for each.
2. WHEN both live fetches succeed and both responses contain every field to keep, THE Resurrect_Script SHALL replace the entry's Fossil and Second_Sample in the repository with the new Trimmed_Samples and record the test time.
3. IF either live fetch fails, times out or lacks a field to keep, THEN THE Resurrect_Script SHALL keep the existing Fossil and Second_Sample unchanged and report the real error text.
4. WHEN the result of the re-test differs from the entry's alive flag, THE Resurrect_Script SHALL report the difference and leave the alive flag unchanged until the maintainer passes an explicit flag to update the alive flag.
5. IF the maintainer runs the Resurrect_Script with an id that is not in the Catalog, THEN THE Resurrect_Script SHALL exit with a non-zero status and a message listing valid ids.
6. WHEN the Resurrect_Script finishes, THE Resurrect_Script SHALL print a report with the entry id, the HTTP status of each request, the response time of each request and whether the Fossil was refreshed.

### Requirement 8: api-morgue MCP server

**User Story:** As a builder working in Kiro, I want MCP tools over the catalog, so that my assistant uses tested endpoints instead of inventing them.

#### Acceptance Criteria

1. THE Morgue_MCP SHALL expose exactly four tools: list_apis, inspect_api, resurrect and score_pair.
2. WHEN list_apis is called, THE Morgue_MCP SHALL return every Catalog_Entry's id, name, one-line description, tags and alive flag.
3. WHEN inspect_api is called with a Catalog_Entry id, THE Morgue_MCP SHALL return the entry's full record, Fossil, Second_Sample, Credit_Line and last test time.
4. WHEN resurrect is called with a Catalog_Entry id, THE Morgue_MCP SHALL perform the same re-test as the Resurrect_Script and return the same report.
5. WHEN score_pair is called with two Catalog_Entry ids, THE Morgue_MCP SHALL return the Pair_Score, the reason and the Worked_Example computed by the same Pair_Scorer and Catalog the Lab_App uses.
6. IF a tool is called with an id that is not in the Catalog, THEN THE Morgue_MCP SHALL return a tool error naming the unknown id and listing valid ids.

## Part B: Creature pipeline

### Requirement 9: Starting a run

**User Story:** As a visitor, I want to start a run by matching two cards, so that the lab begins building my creature.

#### Acceptance Criteria

1. WHEN the Page sends /api/run two different Catalog_Entry ids, THE Server SHALL create a Run, issue a Run_Id and return the Run_Id with both Input_Records.
2. IF /api/run receives an id that is not in the Catalog, THEN THE Server SHALL reject the request with HTTP status 400 and an error naming the unknown id, without making any upstream request.
3. IF /api/run receives the same id twice, THEN THE Server SHALL reject the request with HTTP status 400 and an error stating that a creature needs two different cards.
4. THE Server SHALL return, with each Input_Record of a Live_Card, the entry's Second_Sample and Credit_Line.
5. WHERE the bot check is enabled, THE Server SHALL require a passed bot check before creating a Run.

### Requirement 10: Fetching inputs and fossil fallback

**User Story:** As a visitor, I want my creature to get data even when an API misbehaves, so that one flaky API does not spoil the run.

#### Acceptance Criteria

1. WHEN a Run is created, THE Fetcher SHALL request both Catalog_Entries' fixed URLs in parallel.
2. THE Fetcher SHALL abandon any upstream request that has not completed within 4 seconds.
3. WHEN an upstream response arrives within 4 seconds with every field to keep, THE Fetcher SHALL produce a Trimmed_Sample containing only the named fields and label the Input_Record with source "live" and the fetch time.
4. IF the Trimmed_Sample would exceed 1,536 bytes, THEN THE Fetcher SHALL remove trailing array items from the Trimmed_Sample until the serialised size is at most 1,536 bytes.
5. IF a Live_Card's upstream request times out, returns an error status, returns invalid JSON or lacks a field to keep, THEN THE Fetcher SHALL return the entry's Fossil labelled with source "fossil", the Fossil's original fetch time and the real error text.
6. WHEN a live fetch succeeds for a Live_Card, THE Server SHALL store the new Trimmed_Sample in the Database as the entry's Fossil, at most once per cache lifetime per Catalog_Entry (OD-10).
7. IF a Dead_Card's upstream request fails, THEN THE Fetcher SHALL return a failure for that Input_Record carrying the real error text (for example certificate expired, timed out after 4 s, or HTTP 404).
8. THE Server SHALL use the same Trimmed_Samples it returned to the Page when building the model prompt for that Run.

### Requirement 11: Outbound URL restriction

**User Story:** As the operator, I want the server to call only catalog URLs, so that nobody can use the app as an open proxy.

#### Acceptance Criteria

1. THE Fetcher SHALL request only the fixed URLs and second URLs stored in the Catalog.
2. THE Server SHALL accept Catalog_Entry ids from the browser and SHALL ignore any URL, host or path the browser sends to /api/run.
3. FOR ALL request bodies, query strings and headers sent to /api/run, THE Fetcher SHALL request only URLs that are in the Catalog.
4. THE Media_Proxy SHALL request only image URLs whose host is in the Allowed_Image_Hosts of a Catalog_Entry in the Run and whose exact URL appears in a Trimmed_Sample the Server fetched for that Run (OD-5).
5. FOR ALL requests sent to /api/media, THE Media_Proxy SHALL request only URLs that satisfy criterion 4.

### Requirement 12: Media proxy

**User Story:** As a visitor, I want creatures to show images from the APIs, so that museum art and dog photos appear inside the locked frame.

#### Acceptance Criteria

1. WHEN the Page requests /api/media with a Run_Id and an image URL that satisfies Requirement 11 criterion 4, THE Media_Proxy SHALL fetch the image within 4 seconds and return the image bytes.
2. IF the upstream image response is not an image content type or exceeds 1.5 MB, THEN THE Media_Proxy SHALL return an error and store nothing (OD-5).
3. IF the image URL does not satisfy Requirement 11 criterion 4, THEN THE Media_Proxy SHALL return HTTP status 403 without making any upstream request.
4. WHEN the Media_Proxy returns image bytes for a Run, THE Bundle_Store SHALL keep the Server's own copy of those bytes keyed by Run_Id and image URL.
5. WHEN the Page receives image bytes from the Media_Proxy, THE Page SHALL scale the image on a canvas so that its longer side is at most 512 pixels and pass the Locked_Frame a data: URL of the scaled image.

### Requirement 13: Streamed generation

**User Story:** As a visitor, I want to watch my creature being written, so that I see the requirements, design and code take shape live.

#### Acceptance Criteria

1. WHEN the Page requests generation for a Run_Id, THE Prompt_Builder SHALL build the prompt from the Creature_Codegen_Prompt, the two Trimmed_Samples the Server stored for that Run and the Block list.
2. THE Generator SHALL make exactly one streamed OpenRouter chat-completions call per Attempt, with low reasoning effort and max_tokens set to 2,000.
3. THE Generator SHALL use the single model id set in Server configuration for every Attempt.
4. THE Generator SHALL pass the model stream to the Page without parsing the stream.
5. WHILE a first-generation Attempt is streaming, THE Generator SHALL end the Attempt with a timeout failure when 45 seconds have passed since the call started or 10 seconds have passed without a new token.
6. WHILE a repair Attempt is streaming, THE Generator SHALL end the Attempt with a timeout failure when 30 seconds have passed since the call started or 10 seconds have passed without a new token.
7. WHEN an Attempt's stream ends, THE Bundle_Store SHALL hold the Server's own copy of the complete Generation_Text keyed by Run_Id and Attempt number (OD-2).
8. IF the visitor's connection closes during an Attempt, THEN THE Generator SHALL cancel the model call.
9. IF OpenRouter returns an error or a credit-limit response, THEN THE Generator SHALL end the Attempt with a failure carrying the error category, without exposing the OpenRouter key or raw provider headers.
10. THE Creature_Codegen_Prompt SHALL instruct the model to write the creature's requirements in the form "WHEN ... THE SYSTEM SHALL ...".

### Requirement 14: Splitting the stream into panels

**User Story:** As a visitor, I want the three panels to fill as text arrives, so that the lab feels alive while the model works.

#### Acceptance Criteria

1. WHEN streamed text arrives, THE Stream_Splitter SHALL append text after `@@REQUIREMENTS@@` to the REQUIREMENTS panel, text after `@@DESIGN@@` to the DESIGN panel and text after `@@CODE@@` to the CODE panel, until `@@END@@`.
2. THE Stream_Splitter SHALL recognise a Marker_Line only when the marker is alone on its line, including when the marker is split across stream chunks.
3. THE Stream_Splitter SHALL leave Marker_Lines out of the text shown in the Panels.
4. IF the Generation_Text ends without all four Marker_Lines in the order REQUIREMENTS, DESIGN, CODE, END, THEN THE Stream_Splitter SHALL report a "format" failure naming the first missing or out-of-order marker (OD-12).
5. THE Marker_Formatter SHALL join a requirements section, a design section and a code section into Generation_Text with each Marker_Line alone on its own line.
6. FOR ALL requirements, design and code sections that contain no Marker_Line, splitting the output of the Marker_Formatter SHALL return sections equal to the input sections (round-trip property).
7. FOR ALL ways of cutting a Generation_Text into stream chunks, THE Stream_Splitter SHALL produce the same three sections as when the text arrives in one chunk.

### Requirement 15: Locked frame delivery

**User Story:** As the operator, I want creature code to run behind a fixed, strict browser policy, so that a generated program cannot reach the network, the app or the visitor.

#### Acceptance Criteria

1. THE Lab_App SHALL serve one static Locked_Frame document from the app's own origin, identical for every Creature.
2. THE Page SHALL embed the Locked_Frame as an iframe with exactly the attributes `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`.
3. THE Lab_App SHALL serve the Locked_Frame with the response header `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'sha256-HASH'; script-src-attr 'none'; style-src 'sha256-HASH'; img-src data:; connect-src 'none'; worker-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; media-src 'none'` (the Frame_Policy), delivered through the static-assets `_headers` file.
4. THE Frame_Policy SHALL contain, in place of each HASH, the SHA-256 hash of the Locked_Frame's own inline script and of its own inline stylesheet respectively.
5. IF the hashes in the `_headers` file differ from the hashes of the Locked_Frame's inline script and inline stylesheet, THEN THE build SHALL fail with a message showing the expected and actual hashes.
6. THE Page and the Frame_Policy SHALL grant the Locked_Frame only the allow-scripts sandbox permission, without allow-same-origin, popups, top navigation, forms or downloads.
7. IF the iframe sandbox attribute or the Frame_Policy contains any token other than those listed in criteria 2 and 3, THEN THE build SHALL fail with a message naming the extra token.

### Requirement 16: Creature worker isolation

**User Story:** As the operator, I want creature code to run only in a network-less worker with a time limit, so that a broken or hostile creature cannot hang or escape the frame.

#### Acceptance Criteria

1. WHEN the Locked_Frame starts an Execution, THE Locked_Frame SHALL start a new Creature_Worker from a Blob made by joining the Harness source and the Creature_Code.
2. THE Locked_Frame SHALL run Creature_Code only inside a Creature_Worker and never on the Locked_Frame's own thread.
3. IF Creature_Code attempts fetch, XMLHttpRequest, importScripts, dynamic import, WebSocket, EventSource or starting a nested worker, THEN THE Creature_Worker SHALL fail that attempt and THE Harness SHALL report the failure as a fault.
4. IF Creature_Code calls setTimeout, setInterval, eval, new Function or any DOM interface, THEN THE Harness SHALL report the call as a fault.
5. IF an Execution has not finished 10 seconds after the Creature_Worker started, THEN THE Locked_Frame SHALL terminate the Creature_Worker and report a timeout fault.
6. THE Harness SHALL give every Execution the same fixed random seed and the same fixed clock instant, so that Math.random and Date return the same values in every Execution and every replay.
7. WHEN an Execution finishes, THE Locked_Frame SHALL terminate its Creature_Worker.

### Requirement 17: Page and frame channel

**User Story:** As the operator, I want the page and frame to talk over one checked channel, so that no other window can inject data or commands.

#### Acceptance Criteria

1. WHEN the Locked_Frame has loaded, THE Locked_Frame SHALL post a "ready" message to its parent window.
2. WHEN the Page receives a "ready" message whose source is the Locked_Frame's own window and whose origin is "null", THE Page SHALL transfer one Port to the Locked_Frame.
3. IF the Page receives a window message whose source is not the Locked_Frame's window or whose origin is not "null", THEN THE Page SHALL ignore the message.
4. WHEN the Port has been transferred, THE Page and the Locked_Frame SHALL exchange all further messages only over the Port.
5. WHEN a Creature calls `alive.fetch("A")` or `alive.fetch("B")`, THE Locked_Frame SHALL forward the request over the Port and THE Page SHALL record the request in the Fetch_Log before answering with the matching Trimmed_Sample.
6. THE Page SHALL hand the Locked_Frame every Trimmed_Sample and image data: URL the Creature needs, so that the Locked_Frame needs no network access.

### Requirement 18: Error reporting as data

**User Story:** As a visitor, I want the real error when my creature breaks, so that the repair attempt and the tombstone say what went wrong.

#### Acceptance Criteria

1. WHEN Creature code throws an error or leaves a rejected promise unhandled, THE Harness SHALL catch the error inside the Creature_Worker and send the Page, over the Port, the error type, the error message and the name of the Creature function that was running.
2. WHEN the Locked_Frame observes a Content-Security-Policy violation, THE Locked_Frame SHALL send the Page the violated directive and the blocked resource type as a fault.
3. WHEN Creature_Code is received, THE Parse_Check SHALL parse the Creature_Code in the Page without executing it, before any Execution starts (OD-1).
4. IF the Parse_Check finds a syntax error, THEN THE Parse_Check SHALL produce a failure carrying the parser's message, line and column.
5. THE Harness SHALL limit each error message it reports to 2,000 characters.

### Requirement 19: Creature contract

**User Story:** As a visitor, I want every creature built to the same small contract, so that the fixed renderer can show any creature and the checks can judge it.

#### Acceptance Criteria

1. THE Creature_Codegen_Prompt SHALL instruct the model to write exactly four top-level names: `const meta`, `async function setup(alive)`, `function view(state)` and `function on(action, state)`.
2. THE Parse_Check SHALL accept Creature_Code only when the top level contains exactly those four declarations and nothing else.
3. THE Parse_Check SHALL accept `meta` only when `meta` is an object literal with a string `name` and a `mood` of "cute", "ominous" or "absurd".
4. THE Parse_Check SHALL accept Creature_Code only when `setup` is the only async function at the top level.
5. IF the Parse_Check rejects Creature_Code, THEN THE Parse_Check SHALL produce a "parse" failure naming the rule broken.
6. WHEN `setup` completes, THE Harness SHALL accept the returned state only when the state survives JSON serialisation and parsing unchanged.
7. WHEN the Creature's `on` function is called, THE Harness SHALL accept the returned state only when the returned state survives JSON serialisation and parsing unchanged.
8. THE Creature_Codegen_Prompt SHALL state that `view` and `on` are pure, that Creatures use no network, eval, timers or DOM, and that random numbers and the clock must not affect what is shown.

### Requirement 20: Block checker

**User Story:** As the operator, I want one strict checker for what a creature shows, so that the renderer only ever draws valid blocks.

#### Acceptance Criteria

1. THE Block_Checker SHALL accept a value only when the value is an array of 3 to 8 Blocks.
2. THE Block_Checker SHALL accept a Block list only when the first Block is a title Block and no other Block is a title Block.
3. THE Block_Checker SHALL accept a Block list only when the list contains at least one button Block and at least one Result_Block.
4. THE Block_Checker SHALL accept each Block kind only with these fields: title (text); text (text); stat (label, value as a string or finite number, optional unit); meter (label, value from 0 to 1 inclusive); list (items, 1 to 6 strings); quote (text, optional by); image (src, alt); button (label, action).
5. THE Block_Checker SHALL accept an optional shake or glow field on any Block only when the field is a number from 0 to 1 inclusive.
6. THE Block_Checker SHALL reject any Block whose shown field is undefined, null, NaN, an infinite number, an object or an array where a string or number is required.
7. THE Block_Checker SHALL accept an image Block only when its src equals a URL string present in one of the Run's Trimmed_Samples.
8. FOR ALL JavaScript values, THE Block_Checker SHALL return either an acceptance or a rejection with the path of the first invalid field, and SHALL complete without throwing.
9. THE Block_Checker SHALL be the same function in the Page and in the Server.

### Requirement 21: ALIVE checks

**User Story:** As a visitor, I want the lab, not the creature, to decide whether it lives, so that ALIVE means the creature really works.

#### Acceptance Criteria

1. THE Verdict_Engine SHALL decide each verdict in the Page from the Page's own Fetch_Log, Block_Checker results and fault reports, and SHALL ignore any verdict, score or claim produced by Creature code.
2. THE Verdict_Engine SHALL declare a Run ALIVE only when checks 1 to 6 in criteria 3 to 8 all pass for the same Creature_Code.
3. THE Verdict_Engine SHALL pass check 1 ("both inputs read") only when the Fetch_Log of the first Execution shows exactly one request for A and exactly one request for B.
4. THE Verdict_Engine SHALL pass check 2 ("shows something real") only when every Block list in the Result is accepted by the Block_Checker.
5. THE Verdict_Engine SHALL pass check 3 ("both inputs matter") only when an Execution with A's Second_Sample in place of A's Trimmed_Sample shows Blocks different from the first Execution, and an Execution with B's Second_Sample in place of B's Trimmed_Sample also shows Blocks different from the first Execution.
6. THE Verdict_Engine SHALL pass check 4 ("button does something") only when triggering each button Block's action changes at least one Block other than that button (OD-11).
7. THE Verdict_Engine SHALL pass check 5 ("no faults") only when no Execution reports an error, unhandled rejection, policy violation or timeout, and every Execution finishes within 10 seconds.
8. THE Verdict_Engine SHALL pass check 6 ("replays") only when building the Bundle and replaying the Bundle with no network access produces a Result equal to the Result of the live Run.
9. WHEN a check fails, THE Verdict_Engine SHALL stop checking and report the check number, the check name and the error text.
10. WHEN the Verdict_Engine compares Blocks, THE Verdict_Engine SHALL compare image Blocks by their src URL rather than by their data: URL.

### Requirement 22: Repair and burial

**User Story:** As a visitor, I want a failed creature to get a second chance, so that small mistakes do not kill every creature.

#### Acceptance Criteria

1. WHEN a parse failure, format failure or ALIVE check failure occurs on Attempt 0 or Attempt 1, THE Run_Controller SHALL request a repair Attempt for the same Run.
2. WHEN the Server receives a repair request, THE Prompt_Builder SHALL build the repair prompt from the Creature_Codegen_Prompt, the Run's stored Trimmed_Samples, the Block list, the previous Attempt's Creature_Code taken from the Server's own copy, the failed check name and the reported error text truncated to 2,000 characters.
3. THE Creature_Codegen_Prompt SHALL instruct the model to return a complete replacement Creature with all four Marker_Lines in a repair Attempt.
4. THE Run_Controller SHALL run the same Parse_Check and ALIVE checks on each repair Attempt as on Attempt 0.
5. IF a parse failure, format failure or ALIVE check failure occurs on Attempt 2, THEN THE Run_Controller SHALL bury the Run.
6. IF a fetch failure leaves the Run without an Input_Record for A or for B, THEN THE Run_Controller SHALL bury the Run at Stage "fetch" with the real error text, without any model call.
7. IF an Attempt ends with a generation timeout or an OpenRouter error, THEN THE Run_Controller SHALL bury the Run at Stage "generate" without a further repair (OD-12).
8. IF the Quota_Guard refuses a repair Attempt, THEN THE Run_Controller SHALL bury the Run at Stage "repair" with cause "out of quota" (OD-8).
9. WHEN a Run is buried, THE Page SHALL show the visitor a Tombstone with the Stage, the failed check name and the full error text.

### Requirement 23: Run lifecycle

**User Story:** As a visitor, I want every run to finish, so that I am never left watching a spinner.

#### Acceptance Criteria

1. THE Run_Controller SHALL end every Run in exactly one final state, ALIVE or Buried.
2. IF a Run has not reached a final state 300 seconds after the Run was created, THEN THE Run_Controller SHALL bury the Run at its current Stage with cause "ran out of time".
3. WHEN a Run reaches a final state, THE Run_Controller SHALL make no further Executions, model calls or Server requests for that Run other than publishing the final state.
4. FOR ALL sequences of stage outcomes (success, failure, timeout) the Run_Controller can receive, THE Run_Controller SHALL reach exactly one final state within 300 seconds.
5. IF the Server holds a Run with no published final state 300 seconds after the Run was created, THEN THE Bundle_Store SHALL mark the Run abandoned and exclude the Run from the Gallery and the Graveyard (OD-4).

### Requirement 24: Real combinations

**User Story:** As a visitor, I want creatures that combine the two APIs, so that a creature computes something from one input that changes how the other is shown, instead of placing the two side by side.

#### Acceptance Criteria

1. THE Creature_Codegen_Prompt SHALL instruct the model to compute at least one value from one input and use that value to change how the other input is shown.
2. THE Creature_Codegen_Prompt SHALL instruct the model to state in the DESIGN section which value is computed from which input and which Block it changes.
3. THE Creature_Codegen_Prompt SHALL include one example of a real combination and one example of a side-by-side display marked as unwanted.
4. THE Verdict_Engine SHALL decide ALIVE from checks 1 to 6 only, without an extra check for real combinations (OD-3).

### Requirement 25: Server-held provenance

**User Story:** As the operator, I want the shared gallery to contain only what the server itself generated or fetched, so that a visitor cannot publish their own code, text or images.

#### Acceptance Criteria

1. THE Server SHALL treat every value sent by the browser as untrusted.
2. THE Bundle_Store SHALL keep, keyed by Run_Id, the Server's own copy of each Input_Record the Fetcher returned, each Attempt's Generation_Text and the bytes of each image the Media_Proxy returned (OD-2).
3. WHEN the Server builds a Bundle or Tombstone, THE Server SHALL take Creature_Code, requirements text, design text, Input_Records, Second_Samples, image bytes, the creature's name and mood, and Credit_Lines only from the Server's own copies and the Catalog.
4. THE Server SHALL accept from the browser, when publishing, only the Run_Id, the Attempt number, the claimed final state, the failed Stage and check number from fixed lists, the error type from a fixed list, and the expected Result.
5. IF a publish request names a Run_Id or Attempt for which the Server holds no complete Generation_Text, THEN THE Server SHALL reject a claimed ALIVE state with HTTP status 409.
6. IF the expected Result in a publish request is rejected by the Block_Checker, THEN THE Server SHALL reject the publish request with HTTP status 422.
7. THE Lab_App SHALL use the expected Result only to compare replays and SHALL never display the expected Result.
8. THE Server SHALL accept at most one publish request per Run and SHALL reject later publish requests for the same Run with HTTP status 409.

### Requirement 26: Publishing to the gallery and graveyard

**User Story:** As a visitor, I want my creature to join the shared lab, so that others can see what I made, alive or dead.

#### Acceptance Criteria

1. WHEN a Run reaches ALIVE, THE Page SHALL publish the Run, and THE Server SHALL store a Bundle and list the creature in the Gallery (OD-4).
2. WHEN a Run is Buried, THE Page SHALL publish the Run, and THE Server SHALL store a Tombstone and list the Tombstone in the Graveyard.
3. THE Server SHALL build a Tombstone's cause of death only from the Stage, the check name and the error type from fixed lists, plus, for Stage "fetch", the real error text the Fetcher recorded (OD-13).
4. WHEN a Run uses a Dead_Card, THE Tombstone SHALL show the real upstream error the Fetcher recorded for that Dead_Card.

### Requirement 27: Stored records and platform limits

**User Story:** As the operator, I want the database to hold exactly what the product needs within the free plan, so that the app keeps running at no cost.

#### Acceptance Criteria

1. THE Database SHALL store Runs, Input_Records, Generation_Texts, image bytes, Bundles, Tombstones, latest Fossils, quota counters and reports.
2. THE Bundle_Store SHALL store each Bundle, Generation_Text and image in rows of at most 2 MB each.
3. THE Server SHALL use at most 50 Database queries and at most 50 outgoing requests while handling one request.
4. THE Server SHALL use at most 10 ms of CPU time while handling one request.
5. THE Server SHALL write at most 100,000 Database rows per UTC_Day, and WHEN the daily write count reaches 95,000, THE Server SHALL stop creating new Runs and show the quota message.
6. THE Bundle_Store SHALL keep every Bundle and Tombstone until at least 29 January 2027.

### Requirement 28: Quota and cost guards

**User Story:** As the operator, I want hard daily limits on model calls, so that the app cannot run up costs.

#### Acceptance Criteria

1. THE Quota_Guard SHALL count every model call, first generations and repairs alike, in the Database.
2. THE Quota_Guard SHALL allow at most 150 model calls per UTC_Day across all visitors.
3. THE Quota_Guard SHALL allow at most 10 model calls per UTC_Day for each Visitor_Key.
4. IF a generation or repair request would exceed either limit, THEN THE Quota_Guard SHALL refuse the request before any model call with HTTP status 429.
5. WHEN the Page receives a quota refusal before a Run's first generation, THE Page SHALL show a friendly message, in the lab's voice, that says when the quota resets and links to the Gallery.
6. THE Server SHALL compute each Visitor_Key from the visitor's IP address and a secret salt, and SHALL store the Visitor_Key instead of the IP address (OD-9).
7. THE Server SHALL send max_tokens of 2,000 on every model call.
8. THE OpenRouter key SHALL be capped at USD 1 per day in OpenRouter's key settings, and WHEN OpenRouter refuses a call for that cap, THE Page SHALL show the quota message.

### Requirement 29: Secrets and model configuration

**User Story:** As the operator, I want the model key kept secret, so that nobody can spend my credit.

#### Acceptance Criteria

1. THE Server SHALL load the OpenRouter key from a Cloudflare runtime secret.
2. THE Lab_App SHALL keep the OpenRouter key out of logs, responses, error messages, the static front-end bundle and the repository.
3. THE Server SHALL read the model id from Server configuration, so that the model chosen in Phase 0 is set without code changes.

### Requirement 30: Bundles and replay

**User Story:** As a gallery visitor, I want past creatures to replay exactly, so that the gallery works even when every API and the model are down.

#### Acceptance Criteria

1. THE Bundle_Store SHALL save in each Bundle the Creature_Code, the requirements text, the design text, both Input_Records with source and fetch time, both Second_Samples, the image bytes, the Credit_Lines, the creature's name and mood, the Pair and the expected Result.
2. WHEN a visitor opens a creature in the Gallery, THE Page SHALL replay the creature in the Locked_Frame using only the Bundle.
3. WHILE a creature is replaying from a Bundle, THE Page SHALL make no model call and no upstream API request, and SHALL make no Server request other than loading the Bundle and its image bytes.
4. FOR ALL Bundles, replaying the Bundle SHALL produce a Result equal to the Bundle's expected Result.
5. IF a replay produces a Result different from the expected Result or reports a fault, THEN THE Page SHALL show the creature as "failed to replay" with a gravestone badge, outside the Locked_Frame.
6. THE Bundle_Store SHALL serialise and load Bundles so that FOR ALL Bundles, loading a saved Bundle returns a Bundle equal to the one saved (round-trip property).
7. WHEN a visitor presses a button in a replayed creature, THE Page SHALL run the creature's `on` function in a new Execution exactly as in a live Run.

## Part C: Lab UI

### Requirement 31: Deck and matching

**User Story:** As a visitor, I want to flip through API cards and match two, so that picking data feels like a game.

#### Acceptance Criteria

1. THE Deck SHALL show all fifteen Catalog_Entries as cards with the name, one-line description and mood tags of each entry.
2. THE Deck SHALL mark each Dead_Card visibly as dead on its card face (OD-14).
3. WHEN the visitor swipes a card right, THE Deck SHALL pick the card; WHEN the visitor swipes a card left, THE Deck SHALL skip to the next card (OD-15).
4. THE Deck SHALL show a Pick button and a Skip button beside the cards that do the same as swiping right and left, operable by mouse, touch and keyboard.
5. WHEN the visitor has picked two different cards, THE Deck SHALL show the Pair_Score, its reason and, for two Live_Cards, the Worked_Example, together with a button that starts the Run.
6. WHEN the visitor picks a card already picked, THE Deck SHALL keep a single selection of that card and ask the visitor for a second, different card.
7. WHEN the visitor starts the Run, THE Page SHALL send the two Catalog_Entry ids to /api/run.

### Requirement 32: Streaming panels

**User Story:** As a visitor, I want three clear panels filling with text, so that I can follow the creature being written.

#### Acceptance Criteria

1. WHILE an Attempt is streaming, THE Page SHALL show the REQUIREMENTS, DESIGN and CODE Panels side by side on screens at least 1,024 pixels wide and stacked on narrower screens.
2. WHILE an Attempt is streaming, THE Page SHALL mark the Panel currently receiving text as active.
3. THE Page SHALL insert Panel text with textContent only.
4. WHEN a repair Attempt starts, THE Page SHALL label the Panels with the repair number and the failed check name, and replace the Panel text with the repair Attempt's text.
5. WHILE the Server is fetching inputs, THE Page SHALL show each Input_Record's source ("live" or "fossil") as soon as it arrives.

### Requirement 33: Renderer

**User Story:** As a visitor, I want every creature drawn with care, so that each one feels like a living thing in the lab.

#### Acceptance Criteria

1. THE Renderer SHALL draw each of the eight Block kinds with a distinct visual form.
2. THE Renderer SHALL write all Block text into the document with textContent only.
3. THE Renderer SHALL draw an image Block only from the data: URL the Page supplied for that Block's src, with the Block's alt text as the image's alternative text.
4. WHEN a Block carries a shake or glow value, THE Renderer SHALL animate the Block with an intensity proportional to that value, where 0 means no effect.
5. WHILE the visitor's system requests reduced motion, THE Renderer SHALL show shake and glow as static styling without movement.
6. WHEN the visitor activates a button Block, THE Renderer SHALL send the button's action to the Page over the Port, and THE Page SHALL start an Execution of `on` with that action and the current state.
7. THE Renderer SHALL draw the three moods "cute", "ominous" and "absurd" with distinct colour, type and motion treatments.

### Requirement 34: The ALIVE moment

**User Story:** As a visitor, I want a big moment when my creature comes alive, so that success feels earned and funny.

#### Acceptance Criteria

1. WHEN a Run reaches ALIVE, THE Page SHALL play an "IT'S ALIVE!" celebration outside the Locked_Frame lasting at most 3 seconds.
2. WHILE the visitor's system requests reduced motion, THE Page SHALL show the celebration without flashing or movement.
3. WHEN a Run reaches ALIVE, THE Page SHALL show an ALIVE badge outside the Locked_Frame with the six passed checks listed.
4. WHEN a Run is Buried, THE Page SHALL show a burial scene outside the Locked_Frame with the Tombstone.

### Requirement 35: Gallery

**User Story:** As a visitor, I want to browse creatures others made, so that I see what the lab can do even without making one.

#### Acceptance Criteria

1. THE Gallery SHALL list ALIVE creatures newest first, showing each creature's name, mood, the two API names and the creation date.
2. THE Gallery SHALL take each listed name and mood from the Bundle_Store, never from browser-supplied text.
3. WHEN a visitor opens a Gallery creature, THE Page SHALL show the creature's requirements and design text, its Creature_Code, its Credit_Lines and each Input_Record's source and fetch time, beside the replaying creature.
4. WHILE every upstream API and the model are unreachable, THE Gallery SHALL list and replay every listed creature.
5. THE Gallery SHALL load listings in pages of at most 24 creatures.

### Requirement 36: Graveyard

**User Story:** As a visitor, I want a graveyard of failed creatures, so that failures are part of the fun and teach what goes wrong.

#### Acceptance Criteria

1. THE Graveyard SHALL list Tombstones newest first, showing the two API names, the creature's name where the Server holds parsed Generation_Text, the Stage, the cause of death and the burial date.
2. THE Graveyard SHALL load listings in pages of at most 24 Tombstones.
3. WHILE every upstream API and the model are unreachable, THE Graveyard SHALL list every Tombstone.

### Requirement 37: Seed creatures

**User Story:** As the first visitor of the day, I want the gallery already populated, so that the app never looks empty.

#### Acceptance Criteria

1. THE Lab_App SHALL ship with six Seed_Creatures in the Gallery at launch.
2. THE Lab_App SHALL create each Seed_Creature through the same pipeline as visitor Runs, so that each Seed_Creature passed all six ALIVE checks (OD-16).
3. THE Seed_Creatures SHALL together use at least eight different Live_Cards and all three moods.
4. THE Seed_Creatures SHALL use no Dog CEO images.
5. THE Gallery SHALL keep Seed_Creatures listed regardless of report counts.

### Requirement 38: Credit lines

**User Story:** As an API provider, I want my required credit shown wherever my data appears, so that my licence terms are met.

#### Acceptance Criteria

1. WHEN a creature is shown in a live Run or a replay, THE Page SHALL show, outside the Locked_Frame, the Credit_Line of each Catalog_Entry the creature uses.
2. WHERE a creature uses Open-Meteo, THE Page SHALL show the CC BY 4.0 credit for Open-Meteo.
3. WHERE a creature uses Sunrise-Sunset, THE Page SHALL show a visible link to sunrise-sunset.org.
4. WHEN an Input_Record came from a Fossil, THE Page SHALL label that input as a fossil with its original fetch time next to the Credit_Line.

### Requirement 39: Report button

**User Story:** As a visitor, I want to report a bad creature, so that the shared gallery stays fit to look at.

#### Acceptance Criteria

1. THE Page SHALL show a Report_Button outside the Locked_Frame for every creature in the Gallery and in a finished Run.
2. WHEN a visitor presses the Report_Button, THE Page SHALL ask for a reason chosen from a fixed list (offensive, broken, other) and send the reason to the Server.
3. WHEN the Server receives a report, THE Server SHALL store the creature id, the reason, the Visitor_Key and the time, at most once per creature per Visitor_Key.
4. WHEN a non-seed creature has reports from 3 different Visitor_Keys, THE Gallery SHALL hide the creature (OD-17).

### Requirement 40: Messages and errors

**User Story:** As a visitor, I want clear, in-character messages when something goes wrong, so that I know what happened and what to do next.

#### Acceptance Criteria

1. WHEN the Server returns an error for a visitor action, THE Page SHALL show a message in the lab's voice that states what failed and what the visitor can do next.
2. WHEN a quota limit is reached, THE Page SHALL show the quota message described in Requirement 28 criterion 5.
3. IF the Page loses its connection to the Server during a Run, THEN THE Page SHALL bury the Run at its current Stage with cause "lost connection to the lab".
4. THE Page SHALL keep all messages and badges outside the Locked_Frame.

## Part D: Platform and delivery

### Requirement 41: Hosting and availability

**User Story:** As a hackathon judge, I want the app online and free through judging, so that I can try it whenever I review it.

#### Acceptance Criteria

1. THE Lab_App SHALL run on Cloudflare static assets, one Cloudflare Worker on the free plan and one Cloudflare D1 database on the free plan.
2. THE Lab_App SHALL be publicly reachable from the submission deadline, Friday 4 December 2026 2:00 PM Pacific, until 29 January 2027.
3. THE Lab_App SHALL be free to use, with no ads, payments or subscriptions.
4. THE Lab_App SHALL be built with React and Vite as a static front end.

### Requirement 42: Build-time prompt import

**User Story:** As the maintainer, I want the deployed server to use the same creature-codegen text as the repository, so that the prompt I edit is the prompt that runs.

#### Acceptance Criteria

1. WHEN the Server is built, THE build SHALL import the creature-codegen steering file, remove its front matter and embed the remaining text as the Creature_Codegen_Prompt.
2. IF the creature-codegen steering file is missing or its body is empty, THEN THE build SHALL fail with a message naming the file.
3. FOR ALL steering files with front matter, the embedded Creature_Codegen_Prompt SHALL equal the file's text after the closing front-matter delimiter.

### Requirement 43: Licence and README

**User Story:** As a reader of the repository, I want the licence and the build story stated, so that I know how I may reuse the code and how the code was made.

#### Acceptance Criteria

1. THE repository SHALL contain an MIT licence file.
2. THE README SHALL state that the research and the brief were prepared before the build outside Kiro and that everything in the repository was written with Kiro.

## Out of scope

The following stretch items are excluded unless the user asks for them:

- Chaos slider.
- Share cards.
- Daily pair.
- Voting.
- Retry with another model.
- Remix with a third API.
- Family tree.
- Packaging the Morgue_MCP as a Kiro power.

Also excluded as product requirements: the Phase 0 generation tests, the plan for using Kiro features (steering, hooks, MCP configuration, agents), repository hygiene, the evidence log, and keeping Dog CEO photos out of the demo video (a video production rule, reflected only in Requirement 37 criterion 4).

## Cut order

If the build falls behind, cut in this order: custom agent; bot check (Requirement 9 criterion 5); shared Gallery becomes Seed_Creatures plus the visitor's own creatures kept in the browser; twelve Live_Cards become eight; two repairs become one; swiping becomes the two buttons only. The Locked_Frame (Requirements 15 to 17), the ALIVE checks (Requirement 21) and the /.kiro directory are never cut.

## Open decisions

Each item is a concrete choice written into the requirements where the brief left a question open. Review and change any of them.

- **OD-1, syntax errors reaching the repair prompt (Requirement 18).** WebKit reports only "Script error." for a syntax error in the worker Blob. Choice: the Page parses Creature_Code with a JavaScript parser library, without executing it, before any Execution. The parser's message, line and column go into the repair prompt. The same parse also enforces the four-name top-level shape (Requirement 19).
- **OD-2, how the server keeps its own copies (Requirements 13 and 25).** Choice: the Server keeps its own copy of each Attempt's Generation_Text by copying the stream as it passes through, and writes the copy to the Database keyed by Run_Id and Attempt when the stream ends. It does the same for every Input_Record and proxied image. Publishing sends only the Run_Id, fixed-list values and the expected Result. Risk for design: getting plain text out of the OpenRouter event stream costs CPU. The design must measure this against the 10 ms limit and, if needed, store the raw stream and extract text in the viewer's browser.
- **OD-3, enforcing real combinations (Requirement 24).** Choice: the prompt pushes hard, with an instruction, a design-section statement and a good and a bad example. No ALIVE check enforces it, because no reliable automatic test separates "computed from A changes how B is shown" from "A and B shown side by side". A possible later probe: compare which Blocks change in check 3's A-only and B-only runs, and pass only when some Block changed in both.
- **OD-4, publishing and abandoned runs (Requirements 23 and 26).** Choice: every finished Run is published automatically, ALIVE to the Gallery and Buried to the Graveyard, with no "keep" step. Runs with no published final state after 300 seconds are marked abandoned and never shown.
- **OD-5, image trust and size (Requirements 11 and 12).** Choice: /api/media accepts a Run_Id and an image URL. It serves the image only when the URL appears in a Trimmed_Sample the Server fetched for that Run and its host is allow-listed. Upstream images over 1.5 MB are refused so each stored image fits a 2 MB Database row. The Server stores the original bytes; the Page shrinks them to 512 px on every view, so no browser-made image is ever stored.
- **OD-6, Pair_Score range (Requirement 5).** Choice: an integer from 0 to 100 with a one-sentence reason.
- **OD-7, worked example for every pair (Requirement 6).** The brief says the catalog has a worked example for every pair. Choice: one stored text per Pair of Live_Cards (66 texts). It is shown on the Deck after matching and returned by score_pair. It is not added to the model prompt, because the brief fixes the prompt as steering text plus two samples plus the Block list. Adding it to the prompt would also help OD-3.
- **OD-8, quota day and repairs (Requirements 22 and 28).** Choice: limits reset at 00:00 UTC. Repairs count as model calls. A repair refused for quota buries the Run with cause "out of quota" instead of reserving three calls at the start.
- **OD-9, visitor identity (Requirement 28).** Choice: per-visitor counting uses a salted hash of the IP address. The raw IP is never stored.
- **OD-10, cache lifetime and fossil refresh (Requirements 4 and 10).** Choice: live samples are cached for 10 minutes. A successful live fetch updates the Database copy of the Fossil at most once per cache lifetime. The repository holds the baseline Fossil and Second_Sample that the Resurrect_Script refreshes, and the Server falls back to the baseline when the Database holds none.
- **OD-11, Result and the button check (Requirement 21).** Choice: the Result is the Blocks after setup plus the Blocks after triggering each button once, in order. Check 4 requires every button to change some other Block, not just one button.
- **OD-12, generation failures (Requirements 14 and 22).** Choice: missing or out-of-order markers count as a "format" failure that can be repaired. A generation timeout or OpenRouter error buries the Run immediately at Stage "generate", without a repair.
- **OD-13, cause of death text (Requirement 26).** Error text reported by the browser is untrusted, so the shared Graveyard shows only fixed-list Stage, check and error-type values, plus the Server's own real error for fetch failures. The visitor sees the full error text for their own Run.
- **OD-14, dead cards visible (Requirement 31).** Choice: Dead_Cards are marked as dead on the card face, so the visitor knowingly picks a corpse.
- **OD-15, swipe meaning and buttons (Requirement 31).** Choice: swipe right picks and swipe left skips. The Pick and Skip buttons are always present for keyboard and accessibility. The cut order removes only the swipe gesture.
- **OD-16, how seeds are made (Requirement 37).** Choice: Seed_Creatures are real pipeline outputs that passed all six checks, cover at least eight Live_Cards and all three moods, and exclude Dog CEO images.
- **OD-17, what reporting does (Requirement 39).** The brief does not say. Choice: fixed reasons only, one report per visitor per creature, and a non-seed creature is hidden automatically after three reports from different visitors.
