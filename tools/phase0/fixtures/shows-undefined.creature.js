// Broken on purpose: keeps the quake's whole `properties` object and shows
// `quake.depth`, a field USGS puts in geometry.coordinates, not properties.
// The stat's value is undefined. Expected: check 2, "shows something real".
const meta = { name: "Depth Psalm", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const quake = (features[0] && features[0].properties) || { mag: 0, place: "nowhere" };
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { quake, lines: lines.length ? lines : ["(the poem is silent)"], verse: 0 };
}
function view(state) {
  const mag = Number(state.quake.mag) || 0;
  const count = Math.max(1, Math.min(6, Math.ceil(mag)));
  const start = (state.verse * count) % state.lines.length;
  return [
    { kind: "title", text: "Depth Psalm", shake: Math.max(0, Math.min(1, mag / 8)) },
    { kind: "stat", label: "Depth", value: state.quake.depth, unit: "km" },
    { kind: "list", items: state.lines.slice(start, start + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
