// Broken on purpose: loads a helper module from a CDN with dynamic import()
// and swallows the failure. Expected: rejected by the Parse_Check
// ("forbidden-syntax", import()). Run directly in the sandbox, skipping the
// Parse_Check, the runner reports a forbidden-api fault even though the
// creature catches the rejection.
const meta = { name: "Borrowing Bard", mood: "absurd" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  let shout = (text) => text;
  try {
    const helpers = await import("https://esm.sh/upper-case@2.0.2");
    shout = helpers.upperCase;
  } catch (error) {
    shout = (text) => text;
  }
  const features = a && Array.isArray(a.features) ? a.features : [];
  const mag = Number(((features[0] && features[0].properties) || {}).mag);
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "").map((l) => shout(l));
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(silence)"], verse: 0 };
}
function view(state) {
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = (state.verse * count) % state.lines.length;
  return [
    { kind: "title", text: "Borrowing Bard", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },
    { kind: "list", items: state.lines.slice(start, start + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
