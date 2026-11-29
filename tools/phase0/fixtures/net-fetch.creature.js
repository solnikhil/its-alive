// Broken on purpose: wants a fresher poem and calls the network directly.
// Expected: rejected by the Parse_Check ("forbidden-global", fetch) before it
// runs. If it ran, the Harness's fetch stub would report a forbidden-api fault.
const meta = { name: "Greedy Bard", mood: "absurd" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  let fresh = null;
  try {
    const response = await fetch("https://poetrydb.org/random");
    fresh = await response.json();
  } catch (error) {
    fresh = null;
  }
  const poem = (Array.isArray(fresh) && fresh[0]) || (Array.isArray(b) && b[0]) || {};
  const features = a && Array.isArray(a.features) ? a.features : [];
  const mag = Number(((features[0] && features[0].properties) || {}).mag);
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(silence)"], verse: 0 };
}
function view(state) {
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  return [
    { kind: "title", text: "Greedy Bard" },
    { kind: "list", items: state.lines.slice(state.verse, state.verse + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
