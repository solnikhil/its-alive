const meta = { name: "Seismic Scribe", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const props = (features[0] && features[0].properties) || {};
  const mag = Number(props.mag);
  const place = typeof props.place === "string" && props.place.trim() ? props.place : "somewhere unmapped";
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return {
    mag: Number.isFinite(mag) ? mag : 0,
    place,
    title: typeof poem.title === "string" && poem.title.trim() ? poem.title : "Untitled",
    author: typeof poem.author === "string" && poem.author.trim() ? poem.author : "Anonymous",
    lines: lines.length ? lines : ["(the poem is silent)"],
    verse: 0,
    aftershocks: 0,
  };
}
function view(state) {
  const strength = state.mag + state.aftershocks * 0.5;
  const count = Math.max(1, Math.min(6, Math.ceil(strength)));
  const start = (state.verse * count) % state.lines.length;
  const items = [];
  for (let i = 0; i < count; i++) items.push(state.lines[(start + i) % state.lines.length]);
  return [
    { kind: "title", text: state.title + ", shaken", shake: Math.max(0, Math.min(1, strength / 8)) },
    { kind: "stat", label: "Magnitude", value: Math.round(strength * 100) / 100, unit: "M" },
    { kind: "text", text: "Felt " + state.place + "; " + state.author + " trembles." },
    { kind: "list", items },
    { kind: "button", label: "Next verse", action: "next" },
    { kind: "button", label: "Aftershock", action: "aftershock" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  if (action === "aftershock") return { ...state, aftershocks: state.aftershocks + 1 };
  return state;
}
