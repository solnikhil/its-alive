// Broken on purpose: fetches B and even "uses" it, but only its shape (how
// many poems arrived, always 1 from PoetryDB's title endpoint). Every value
// shown comes from A, so swapping B for another poem changes nothing.
// Otherwise valid. Expected: check 3, "both inputs matter", naming sample B.
const meta = { name: "Lonely Seismograph", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const quakes = features
    .map((f) => (f && f.properties) || {})
    .filter((p) => Number.isFinite(Number(p.mag)) && typeof p.place === "string" && p.place.trim() !== "")
    .map((p) => ({ mag: Number(p.mag), place: p.place }));
  return {
    quakes: quakes.length ? quakes : [{ mag: 0, place: "nowhere" }],
    poems: Array.isArray(b) ? b.length : 0,
    page: 0,
  };
}
function view(state) {
  const quake = state.quakes[state.page % state.quakes.length];
  return [
    { kind: "title", text: "Lonely Seismograph", shake: Math.max(0, Math.min(1, quake.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: quake.mag, unit: "M" },
    { kind: "text", text: quake.place },
    { kind: "stat", label: "Poems received", value: state.poems },
    { kind: "button", label: "Next quake", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, page: state.page + 1 };
  return state;
}
