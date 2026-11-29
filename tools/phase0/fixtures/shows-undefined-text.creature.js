// Broken on purpose: keeps the whole poem object and writes the byline from
// `poem.poet`, a field PoetryDB does not have (it says `author`). The quote's
// `by` is the string "by undefined": a string, not blank, so only the
// placeholder-text rule (R20.6, clarified 29 Nov 2026) catches it. Expected:
// check 2, "shows something real".
const meta = { name: "Ghost Byline", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const mag = Number(((features[0] && features[0].properties) || {}).mag);
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, poem, lines: lines.length ? lines : ["(silence)"], verse: 0 };
}
function view(state) {
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = (state.verse * count) % state.lines.length;
  const items = [];
  for (let i = 0; i < count; i++) items.push(state.lines[(start + i) % state.lines.length]);
  return [
    { kind: "title", text: "Ghost Byline", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "quote", text: items[0], by: "by " + state.poem.poet },
    { kind: "list", items },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
