const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { elements, find, fire, bundle, plain } = require("./check-kit.js");

// One copy of the row: `say` is what the Mac answers, null for a command that fails.
function row({ platform = "macos", visible = true, hidden = false, say = "cpu 10 5 85 1 1 1\n" } = {}) {
  const el = elements(), shared = {}, ran = [], opened = [], commands = [], timers = [], tasks = [];
  const w = { platform, visible }, sidebar = { id: "sidebar", hidden };
  let now = 1000;
  const cx = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {}, is_focused: () => false }),
    timer: { every: (ms, fn) => timers.push(fn) }, spawn: (fn) => tasks.push(fn(cx)) };
  const scope = vm.createContext({
    View: class {}, div: el, h_flex: el, v_flex: el, svg: el, theme: () => ({ chrome: "#111111", foreground: "#ffffff", ansi1: "RED", ansi3: "AMBER" }),
    props: () => ({ block: "sidebar-usage" }), settings: () => ({ zoom: 2 }), window: () => w, layout: () => ({ children: [sidebar] }), checking: () => false, keys: () => [],
    shared: (k) => shared[k], setShared: (k, v) => { shared[k] = v; }, run: (name, args) => commands.push([name, plain(args)]),
    exec: async (...a) => { ran.push(a); if (say == null) throw new Error("no"); return { stdout: say }; },
    openOverlay: (o) => { opened.push(plain(o)); return "o1"; }, Date: { now: () => now },
  });
  vm.runInContext(bundle((f) => fs.readFileSync(`${__dirname}/${f}`, "utf8")), scope);
  vm.runInContext("tip = (_v, _t, _id, _label, button) => button;", scope);
  const view = new scope.Mod();
  view.init({}, cx);
  return { view, cx, w, sidebar, shared, ran, opened, commands, tick: () => timers[0](cx), settled: () => Promise.all(tasks), later: (ms) => { now += ms; } };
}
const press = (r, b) => { const el = find(r.view.render(), "usage"); fire(el, "on_mouse_down:left", { bounds: b }, r.cx); fire(el, "on_click", {}, r.cx); };

(async () => {
  // One command at a time, and none while nobody sees the row.
  let r = row();
  assert.equal(r.ran.length, 1);
  r.tick();
  assert.equal(r.ran.length, 1, "the last sample is still running");
  await r.settled();
  r.tick();
  assert.equal(r.ran.length, 2);
  await r.settled();
  r.sidebar.hidden = true; r.tick();
  r.sidebar.hidden = false; r.w.visible = false; r.tick();
  assert.equal(r.ran.length, 2);
  r.w.visible = true; r.tick();
  assert.equal(r.ran.length, 3);

  // A failed read ends the old numbers, and the next tick tries again.
  r = row({ say: null });
  await r.settled();
  assert.match(find(r.view.render(), "usage").style.accessibility_label, /CPU unknown/);
  r.tick();
  assert.equal(r.ran.length, 2);

  // Elsewhere than macOS nothing runs and the row takes no room.
  r = row({ platform: "linux" });
  r.tick();
  assert.deepEqual([r.ran.length, r.commands], [0, [["layout.resize", { id: "sidebar-usage", px: 0 }]]]);

  // The card stands over the row, left edges together, at the zoom; the press that closed it doesn't open it again.
  r = row();
  await r.settled();
  const b = { x: 16, y: 1400, width: 480, height: 64 };
  press(r, b);
  const { at, height } = r.opened[0];
  assert.deepEqual([at.x, at.y + height * 2], [16, 1400 - 8]);
  r.later(1000);
  r.shared["t3-system.usageClosed"] = 2000;
  press(r, b);
  assert.equal(r.opened.length, 1);
  r.later(1000);
  press(r, b);
  assert.equal(r.opened.length, 2);
  console.log("row ok");
})().catch((e) => { console.error(e); process.exit(1); });
