// A closable tab, the tab bar's and the panel head's, on inert elements: its look, its icon leading and × at the end, the three
// ways to close or reach its menu, and its name said whole only when cut.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const kit = require("./check-kit.js");
const element = kit.elements(), { find } = kit;
const srcs = (n) => !n || typeof n !== "object" ? [] : [...(typeof n.src === "string" ? [n.src] : []), ...n.items.flatMap(srcs)];
const tips = [];
const scope = vm.createContext({
  div: element, h_flex: element, svg: src => Object.assign(element(), { src }), Popup: { new: (_id, el) => element().child(el) },
  settings: () => ({ zoom: 1 }), pointerAt: () => null, pointerGone: () => false, pointerMoved() {}, POINTER_WATCH: 100, FADE: {},
  tip: (_v, _t, id, label, el, options) => { tips.push([id, label, options]); return el; }, tipCard: element,
  glow: (view, id) => (on) => { if (on) view.hot = id; else if (view.hot === id) view.hot = null; },
  keptHover: (view, key, id) => ({ hover: (on) => { if (on) view[key] = id; else if (view[key] === id) view[key] = null; }, move() {} }),
  stop: (_v, _t, _id, el) => el, within: () => false,
});
const strip = (f) => kit.strip(fs.readFileSync(path.join(__dirname, f), "utf8"));
vm.runInContext(strip("color.js"), scope);
vm.runInContext(`(() => {\n${strip("button.js")}\nglobalThis.button = button; globalThis.ghostTint = tint;\n})();`, scope);
vm.runInContext(strip("measured-text.js"), scope);
vm.runInContext(strip("tab.js") + "\nglobalThis.tab = tab;", scope);

const t = { chrome: "#111111", foreground: "#ffffff", muted: "#777777", dim: "#555555", raised: "#333333", hover: "#222222", selected: "#444444" };
const cx = { notify() {}, stop_propagation() {} };
const calls = [];
const view = { hot: null };
const draw = (options = {}) => scope.tab(view, t, "tab-a", { mod: "mods/x", label: "Task", icon: Object.assign(element(), { src: "glyph" }),
  close: () => calls.push("close"), menu: () => calls.push("menu"), ...options });

// T3's panel tab: its box, the one shown's fill and another's when hovered.
let el = draw({ active: true, mark: Object.assign(element(), { src: "mark" }) });
assert.deepEqual([el.style.h, el.style.rounded, el.style.pl, el.style.pr, el.style.gap], [24, 6, 6, 8, 2]);
assert.equal(el.style.bg, "#ffffff12", "the tab shown: 7%");
assert.equal(draw().hoverStyle.bg, "#ffffff0a", "another, hovered: 4%");

// The icon leads, hovered too, so a press on a tab's left only selects it. The end slot, always kept so the width never moves
// with state, holds the mark at rest and × hovered, as an unsaved dot is VS Code's; the tab shown with no mark keeps its ×.
const mark = () => Object.assign(element(), { src: "mark" });
el = draw({ mark: mark() });
assert.deepEqual([srcs(el)[0], srcs(el).at(-1), find(el, "tab-a-close")], ["glyph", "mark", null], "at rest: the icon, the name, the mark");
el.handlers.on_hover(true, cx);
el = draw({ mark: mark() });
assert.deepEqual([srcs(el)[0], srcs(el).at(-1)], ["glyph", "mods/x/icons/x.svg"], "hovered: the icon stays, × takes the mark's place");
assert.ok(find(el.items.filter(Boolean).at(-1), "tab-a-close"), "× in the last slot");
assert.equal(el.style.text_color, t.foreground, "hovered, the name brightens");
el.handlers.on_hover(false, cx);
assert.equal(srcs(draw({ active: true })).at(-1), "mods/x/icons/x.svg", "the tab shown with no mark keeps its ×");
assert.equal(srcs(draw({ active: true, mark: mark() })).at(-1), "mark", "the tab shown with a mark: the mark");
assert.deepEqual([draw().items.filter(Boolean).length, srcs(draw())], [3, ["glyph"]], "another at rest: the slot kept, empty");

// Closing: ×, or a middle press on the tab; a right press opens the tab's own menu. A press of any button hides the name's label.
el = draw({ active: true });
calls.length = 0;
find(el, "tab-a-close").handlers.on_click({}, cx);
el.handlers["on_mouse_down:middle"]({}, cx);
view.hot = "tab-a";
el.handlers["on_mouse_down:right"]({}, cx);
assert.deepEqual(calls, ["close", "close", "menu"]);
assert.equal(view.hot, null, "the right press hides the label");

// The name: said whole in a label below only when cut (t3-tokens P5).
const named = (width) => {
  tips.length = 0;
  const root = draw();
  find(root, "text-name-tab-a").handlers.on_size_change({ width }, cx);
  find(root, "text-measure-tab-a").handlers.on_size_change({ width: 72 }, cx);
  tips.length = 0; draw();
  return tips.find(([id]) => id === "tab-a");
};
assert.equal(named(72), undefined, "a whole name has no label");
assert.deepEqual(named(40).slice(0, 2), ["tab-a", "Task"], "cut, its whole name");
assert.equal(named(40)[2].below, true, "below, as the bar has no room above");

console.log("ok: tab: T3's look, the icon leading and × in the end slot, × / middle press close, right press opens its menu, a cut name labelled.");
