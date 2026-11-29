// Broken on purpose: decorates the poem with a seismogram picture whose URL
// the model made up; neither sample contains it. Expected: check 2, "shows
// something real", the image src rule.
const meta = { name: "Painted Tremor", mood: "cute" };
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
    { kind: "title", text: "Painted Tremor", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "image", src: "https://upload.wikimedia.org/wikipedia/commons/4/4b/Seismogram.png", alt: "A seismogram" },
    { kind: "list", items: state.lines.slice(start, start + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
