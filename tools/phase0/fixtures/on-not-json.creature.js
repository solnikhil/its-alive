// Broken on purpose: the "Aftershock" button stamps the state with a Date
// object, which does not survive JSON.stringify then JSON.parse unchanged.
// Setup and the "Next verse" button are fine. Expected: check 5, "no
// faults", a state-not-json fault in on.
const meta = { name: "Timestamped Tremor", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const mag = Number(((features[0] && features[0].properties) || {}).mag);
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(silence)"], verse: 0, aftershocks: 0 };
}
function view(state) {
  const strength = state.mag + state.aftershocks * 0.5;
  const count = Math.max(1, Math.min(6, Math.ceil(strength)));
  const start = (state.verse * count) % state.lines.length;
  return [
    { kind: "title", text: "Timestamped Tremor", shake: Math.max(0, Math.min(1, strength / 8)) },
    { kind: "stat", label: "Magnitude", value: strength, unit: "M" },
    { kind: "list", items: state.lines.slice(start, start + count) },
    { kind: "button", label: "Next verse", action: "next" },
    { kind: "button", label: "Aftershock", action: "aftershock" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  if (action === "aftershock") return { ...state, aftershocks: state.aftershocks + 1, felt: new Date() };
  return state;
}
