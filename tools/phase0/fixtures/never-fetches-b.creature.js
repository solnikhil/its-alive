// Broken on purpose: never asks for B and recites a verse it already knows.
// Expected: check 1, "both inputs read" (B fetched 0 times).
const meta = { name: "Self-Taught Bard", mood: "cute" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const props = (features[0] && features[0].properties) || {};
  const mag = Number(props.mag);
  return {
    mag: Number.isFinite(mag) ? mag : 0,
    lines: ["The ground hums low,", "the kettle sways,", "the cat is unimpressed."],
    verse: 0,
  };
}
function view(state) {
  const line = state.lines[state.verse % state.lines.length];
  return [
    { kind: "title", text: "Self-Taught Bard", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },
    { kind: "quote", text: line, by: "the bard" },
    { kind: "button", label: "Next line", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
