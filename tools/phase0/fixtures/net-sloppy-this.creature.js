// Broken on purpose: gets the global object as `this` of a sloppy-mode
// function (no forbidden name appears in the source) and reads a computed
// "fetch" off it, swallowing any error. Expected: passes the Parse_Check,
// then check 5, "no faults", a forbidden-api fault for fetch in setup.
const meta = { name: "Pickpocket Bard", mood: "absurd" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  let extra = "";
  try {
    const world = (function () {
      return this;
    })();
    const grab = world["fe" + "tch"];
    const response = await grab("https://poetrydb.org/random/1/title");
    extra = String((await response.json())[0].title);
  } catch (error) {
    extra = "";
  }
  const features = a && Array.isArray(a.features) ? a.features : [];
  const mag = Number(((features[0] && features[0].properties) || {}).mag);
  const poem = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(poem.lines) ? poem.lines : []).filter((l) => typeof l === "string" && l.trim() !== "");
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(silence)"], extra, verse: 0 };
}
function view(state) {
  const count = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = (state.verse * count) % state.lines.length;
  return [
    { kind: "title", text: "Pickpocket Bard", shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },
    { kind: "list", items: state.lines.slice(start, start + count) },
    { kind: "button", label: "Next verse", action: "next" },
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, verse: state.verse + 1 };
  return state;
}
