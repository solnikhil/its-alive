// Broken on purpose: divides by `state.stanzas`, which setup never stored,
// so the "Lines per tremor" stat is NaN. The state itself stays plain JSON
// (NaN is computed in view, never stored). Expected: check 2, "shows
// something real", a value that is not finite.
const meta = { name: "Arithmetic Ghost", mood: "absurd" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const mag = Number(((features[0] && features[0].properties) || {}).mag);
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(silence)"], verse: 0 };
}
function view(state) {
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = (state.verse * count) % state.lines.length;
  return [
    { kind: "title", text: "Arithmetic Ghost", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Lines per tremor", value: Math.round((state.lines.length / state.stanzas) * state.mag) },
    { kind: "list", items: state.lines.slice(start, start + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
