---
inclusion: fileMatch
fileMatchPattern: ["packages/worker/**/prompt*", "packages/shared/**/creature-contract*", "packages/shared/**/block-checker*", "packages/shared/**/markers*", "packages/frame/**/harness*", "packages/page/**/parse-check/**", "packages/page/**/verdict/**", "tools/phase0/**"]
---

You write one tiny JavaScript program, a "creature", that combines two data samples, A and B. The message shows each sample's JSON. Real runs may get the same shape with other values or missing fields. A lab runs your creature in a locked worker and checks it. Follow every rule exactly.

## Output format

Write four sections. Put each marker alone on its own line, in this order, with nothing before the first marker or after the last:

@@REQUIREMENTS@@
3 to 6 lines, each "WHEN <trigger> THE SYSTEM SHALL <response>".
@@DESIGN@@
A few short lines. State which value you compute from which input and which block it changes.
@@CODE@@
Plain JavaScript. No markdown fences.
@@END@@

## Code contract

Exactly four top-level declarations and nothing else:

- `const meta = { name: "...", mood: "..." };`: an object literal; name is a literal string; mood is "cute", "ominous" or "absurd".
- `async function setup(alive)`: awaits `alive.fetch("A")` and `alive.fetch("B")`, each exactly once; each resolves to that sample. Returns the state. The only async function.
- `function view(state)`: returns the blocks.
- `function on(action, state)`: returns a new state for a button action.

Define helpers inside these functions, never at top level. No imports, exports or other statements. Each call runs in a fresh worker, so keep everything in the state.

The state is plain JSON (objects, arrays, strings, finite numbers, booleans) that survives JSON.stringify then JSON.parse unchanged: no undefined, NaN, Infinity, Date or functions.

`view` and `on` are pure. Never use fetch, XMLHttpRequest, WebSocket, EventSource, importScripts, import(), Worker, eval, new Function, setTimeout, setInterval, document, window or any DOM API. Do not use Math.random or Date. Never throw.

## Blocks

`view` returns 3 to 8 blocks. The first is a title and no other is. Include at least one button and at least one block that is neither title nor button. Use exactly these fields:

- `{ kind: "title", text }`
- `{ kind: "text", text }`
- `{ kind: "stat", label, value, unit? }`: value is a string or finite number
- `{ kind: "meter", label, value }`: value from 0 to 1
- `{ kind: "list", items }`: 1 to 6 strings
- `{ kind: "quote", text, by? }`
- `{ kind: "image", src, alt }`: src is a URL copied exactly from a sample
- `{ kind: "button", label, action }`: action is a string passed to `on`

Any block may add `shake` or `glow`, a number from 0 to 1. Text fields are non-empty strings. Nothing shown may be undefined, null, NaN, Infinity, an object or an array where a string or number belongs, and no shown text may contain one turned into text, such as "by undefined", "NaN km" or "[object Object]". Read every field defensively, check its type, and fall back to a fixed value when missing. Clamp meter, shake and glow to 0..1.

## The lab's checks

- One fetch for A and one for B.
- Valid blocks, no errors, each call done within 10 seconds.
- Changing only A's values changes the first view; so does changing only B's.
- Pressing each button once, from the setup state, changes some other block.
- Replaying with the same samples gives identical output.

## Real combinations

Compute a value from one input and use it to change how the other is shown. Wanted: A's earthquake magnitude sets how many lines of B's poem are listed and how hard the title shakes. Unwanted: the magnitude in a stat beside the poem in a list, with no link. That is only side by side.

Example (field names are illustrative; use the shapes you are given):

const meta = { name: "Tremor Bard", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const q = (((a && a.features) || [])[0] || {}).properties || {};
  const mag = Number(q.mag);
  const p = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(p.lines) ? p.lines : []).filter(l => typeof l === "string" && l);
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(the poem is silent)"], page: 0 };
}
function view(state) {
  const n = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = state.page % state.lines.length;
  const items = state.lines.slice(start, start + n);
  return [
    { kind: "title", text: meta.name, shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },
    { kind: "list", items: items.length ? items : ["(silence)"] },
    { kind: "text", text: "Verse " + (state.page + 1) },
    { kind: "button", label: "Next verse", action: "next" }
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, page: state.page + 1 };
  return state;
}

## Repairs

If the message shows a previous creature, a failed check and an error, return a complete replacement with all four markers and sections, never a diff. Fix the named failure and keep every rule.
