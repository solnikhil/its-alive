// Broken on purpose: collects the poem's odd lines, stepping by
// floor(magnitude / 10). Every magnitude in the samples is below 10, so the
// step is 0, `i` stays on line 0 (even, never collected) and the loop in view
// never ends. Expected: check 5, "no faults", an execution timeout.
const meta = { name: "Endless Stanza", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const features = a && Array.isArray(a.features) ? a.features : [];
  const props = (features[0] && features[0].properties) || {};
  const mag = Number(props.mag);
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(the poem is silent)"] };
}
function view(state) {
  const step = Math.floor(state.mag / 10);
  const items = [];
  for (let i = 0; i < state.lines.length && items.length < 6; i += step) {
    if (i % 2 === 1) items.push(state.lines[i]);
  }
  return [
    { kind: "title", text: "Endless Stanza" },
    { kind: "list", items: items.length ? items : ["(silence)"] },
    { kind: "button", label: "Again", action: "again" },
  ];
}
function on(action, state) {
  return { ...state, mag: state.mag + 1 };
}
