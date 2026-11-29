// Broken on purpose: the button toggles "listening", but the only thing
// that reads it is the button's own label, so pressing it changes nothing
// else on screen. Otherwise valid. Expected: check 4, "button does
// something".
const meta = { name: "Deaf Listener", mood: "cute" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const mag = Number(((features[0] && features[0].properties) || {}).mag);
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(silence)"], listening: false };
}
function view(state) {
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  return [
    { kind: "title", text: "Deaf Listener", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },
    { kind: "list", items: state.lines.slice(0, count) },
    { kind: "button", label: state.listening ? "Stop listening" : "Listen", action: "listen" },
  ];
}
function on(action, state) {
  if (action === "listen") return { ...state, listening: !state.listening };
  return state;
}
