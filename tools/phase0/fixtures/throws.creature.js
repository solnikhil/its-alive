// Broken on purpose: assumes PoetryDB returns `{ poem: { lines } }`, but it
// returns an array of poems, so `b.poem.lines` throws a TypeError in setup
// after both fetches. Expected: check 5, "no faults", a thrown TypeError.
const meta = { name: "Brittle Bard", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const mag = Number(a.features[0].properties.mag);
  const lines = b.poem.lines.filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, lines, verse: 0 };
}
function view(state) {
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  return [
    { kind: "title", text: "Brittle Bard", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "list", items: state.lines.slice(state.verse, state.verse + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
