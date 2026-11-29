// Uses Math.random in view to jitter the needle, which the prompt discourages.
// The lab seeds Math.random with one fixed seed for every Execution and
// replay, so the jitter is the same number in every call and cannot change
// what is shown between the base view, the swaps and the button presses.
// Otherwise this is a valid, data-driven creature. Expected (decision, task
// 6.4): passes checks 1–5, with a Parse_Check "clock-or-random" warning.
const meta = { name: "Jittery Needle", mood: "absurd" };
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
  const jitter = Math.round(Math.random() * 100) / 100;
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = (state.verse * count) % state.lines.length;
  return [
    { kind: "title", text: "Jittery Needle", shake: Math.max(0, Math.min(1, (state.mag + jitter) / 8)) },
    { kind: "meter", label: "Needle", value: Math.max(0, Math.min(1, state.mag / 10 + jitter / 10)) },
    { kind: "list", items: state.lines.slice(start, start + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
