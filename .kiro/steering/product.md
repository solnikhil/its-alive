---
inclusion: always
---

# Product: IT'S ALIVE!

Kiroween 2026 hackathon entry, Frankenstein category. Full spec: `.kiro/specs/its-alive/` (requirements.md, design.md, tasks.md). Phases, deadlines, cut order and stop-and-ask list: `#build-plan`.

## What it is

A visitor matches two cards from a deck of re-tested free public APIs. A model writes a tiny program, a "creature", that combines live data from both. REQUIREMENTS, DESIGN and CODE stream into three panels. The creature runs in a locked, network-less frame; the Page checks it and declares it ALIVE or buries it in the Graveyard with a cause of death. A shared Gallery replays past creatures from saved data, even when every upstream API and the model are down.

## Audience

Learners and hackathon builders who want free data to build with. Free-API lists rot (7 of 51 tested on 28 Nov 2026 were dead) and coding assistants invent endpoints, so the product is a playful front end on a re-tested catalog with a saved sample (Fossil) per API and a worked example per pair. The api-morgue MCP server exposes the same catalog to assistants.

## Voice and tone

- Frankenstein's lab: funny, a little spooky, easy to use. Never gory or mean.
- Every visitor-facing message is in the lab's voice and says what failed and what to do next (R40.1).
- Lab vocabulary: Morgue (catalog), Fossil (saved sample), Dead_Card, resurrect, creature, ALIVE, buried, Tombstone, Graveyard.
- Messages, badges and credits always sit outside the Locked_Frame.
- Respect `prefers-reduced-motion`: no flashing or movement, static styling instead.
- The Page is an arcade cabinet minigame that plays inside a monitor (5 Dec 2026): the housing (bezel, IT'S ALIVE! badge, power LED) around a 16:9 screen; the HUD and every scene live inside the screen. The monitor powers on, switches channel between scenes, flashes for a verdict and loses its signal for GAME OVER; blinks are hard on/off steps. Short arcade phrases sit beside, never instead of, the sentences a visitor needs: PRESS START, INSERT TWO SPECIMENS, PICK / SKIP, CURSED, STITCHING…, CONTINUE USED · REVIVE n, CHARGING…, STAGE CLEAR, GAME OVER, CAUSE OF DEATH, NEW HIGH, PLAY AGAIN. Green is for ready and passed, amber for points, charge and focus, violet for curses and repairs, red for failure, always with a word or symbol.
- One scene at a time: the attract screen, LEVEL 1 card select (the specimen reel and sockets A and B), LEVEL 2 stitching (one CRT with REQUIREMENTS / DESIGN / CODE tabs and the stitch meter; RUN LOG holds the inputs and REVIVEs), LEVEL 3 the jolt (the creature in its tank and six check tiles), then STAGE CLEAR (certificate, tally, the playable creature) or GAME OVER (one tombstone, tally, CAUSE OF DEATH). The score is display only: 100 per passed check, 400 for a clear, 300 for a first try, 10 x the match score; the best Run is HI in this browser. A finished Run's scenes stay one press away on the HUD markers; during a Run they are locked.
- Sound is synthesized in the browser, starts off, and plays only after the visitor turns it on.

## The creature loop

1. **Deck:** 15 cards (12 live, 3 dead, dead ones marked on the face). Swipe right/Pick, swipe left/Skip. Two picks show the Pair_Score (0–100), its reason and, for two live cards, the Worked_Example.
2. **fetch:** the Server fetches both fixed URLs (4 s limit); a failing Live_Card falls back to its labelled Fossil; a Dead_Card returns its real upstream error.
3. **generate:** one streamed model call; the Page splits it on `@@REQUIREMENTS@@`, `@@DESIGN@@`, `@@CODE@@`, `@@END@@`.
4. **parse:** acorn Parse_Check of the four top-level names `meta`, `setup`, `view`, `on`.
5. **run / check:** the creature runs in a Blob worker inside the Locked_Frame; the Verdict_Engine runs the six ALIVE checks.
6. **repair:** up to two repairs (attempts 1 and 2) on parse, format or check failure.
7. **publish:** every finished Run is published automatically, ALIVE to the Gallery, Buried to the Graveyard. Unpublished Runs older than 300 s are abandoned and never shown.

Every Run ends in exactly one terminal state, ALIVE or Buried, within 300 s.

## What ALIVE means

The Page decides, never the creature. ALIVE only when all six checks pass for the same Creature_Code, stopping at the first failure:

1. **Both inputs read:** exactly one `alive.fetch` for A and one for B.
2. **Shows something real:** every Block list passes the Block_Checker.
3. **Both inputs matter:** swapping in A's (then B's) Second_Sample changes what is shown.
4. **Button does something:** every button changes at least one other Block.
5. **No faults:** no error, rejection, policy violation or timeout; each Execution under 10 s.
6. **Replays:** the Bundle replays with no network to the same Result.

No check enforces a "real combination"; the prompt pushes for it (OD-3).

## Product rules

- Free to use: no ads, payments or subscriptions (R41.3). This is also a licence constraint: Open-Meteo's free tier is non-commercial only, so the app must stay non-commercial.
- Show each used API's Credit_Line outside the frame: CC BY 4.0 credit for Open-Meteo, a visible link to sunrise-sunset.org, fossil label with original fetch time.
- Shared Gallery/Graveyard content comes only from the Server's own copies and the Catalog, never from browser-supplied text.
- Online and free from the deadline (4 Dec 2026, 2:00 PM Pacific) until 29 Jan 2027.

## Out of scope

Do not start any of these without the user's approval: chaos slider, share cards, daily pair, voting, retry with another model, remix with a third API, family tree, packaging the Morgue_MCP as a Kiro power.
