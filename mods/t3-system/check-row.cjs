const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { elements, find, fire, bundle, plain } = require("./check-kit.js");

// One copy of the row. `say` is what the Mac answers (null: the command fails; assign `r.say` to change it), `files` what is on
// disk for Windows (path → text), where the helper's start is a `powershell.exe` exec.
function row({ platform = "macos", visible = true, hidden = false, say = "cpu 10 5 85 1 1 1\n", files = {}, checks = false } = {}) {
  const el = elements(), shared = {}, ran = [], opened = [], commands = [], timers = [], tasks = [], writes = [];
  const w = { platform, visible }, sidebar = { id: "sidebar", hidden }, block = { id: "sidebar-usage", hidden: false };
  const r = { say };
  let now = 100000;
  const cx = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {}, is_focused: () => false }),
    timer: { every: (ms, fn) => timers.push(fn) }, spawn: (fn) => tasks.push(fn(cx)) };
  const scope = vm.createContext({
    View: class {}, div: el, h_flex: el, v_flex: el, svg: el, theme: () => ({ chrome: "#111111", foreground: "#ffffff", ansi1: "RED", ansi3: "AMBER" }),
    props: () => ({ block: "sidebar-usage" }), settings: () => ({ zoom: 2 }), window: () => w, layout: () => ({ children: [sidebar, block] }), checking: () => checks,
    appHome: () => "/home", readTextFile: async (p) => files[p] ?? null,
    writeTextFile: async (p, text, expected) => { if ((files[p] ?? null) !== expected) throw new Error("stale"); writes.push(p); files[p] = text; }, keys: () => [],
    shared: (k) => shared[k], setShared: (k, v) => { shared[k] = v; }, run: (name, args) => commands.push([name, plain(args)]),
    exec: async (...a) => { ran.push(a); if (r.say == null) throw new Error("no"); return { stdout: r.say }; },
    openOverlay: (o) => { opened.push(plain(o)); return "o1"; }, Date: { now: () => now },
  });
  vm.runInContext(bundle((f) => fs.readFileSync(`${__dirname}/${f}`, "utf8")), scope);
  vm.runInContext("tip = (_v, _t, _id, _label, button) => button;", scope);
  const view = new scope.Mod();
  view.init({}, cx);
  return Object.assign(r, { view, cx, w, sidebar, block, files, writes, shared, ran, opened, commands, tick: () => timers[0](cx), settled: () => Promise.all(tasks), later: (ms) => { now += ms; }, now: () => now, timers });
}
const GIB = 1024 ** 3;
// What usage-windows.ps1 writes, at the row's clock.
const helper = (r, o = {}) => JSON.stringify({ at: r.now(), cpu: 12.3, gpu: 40, ram: { used: 8 * GIB, total: 16 * GIB }, commit: { used: 10 * GIB, limit: 20 * GIB },
  disk: { used: 100 * GIB, total: 500 * GIB, drive: "C:" }, ...o });
const FILE = "/home/data/t3-system/usage.json", LEASE = "/home/data/t3-system/lease";
const starts = (r) => r.ran.filter(([c]) => c === "powershell.exe");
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

  // One failed read keeps the numbers (and the GPU cell); the third in a row ends them; the next good one brings them back.
  const label = (r) => find(r.view.render(), "usage").style.accessibility_label;
  r = row();
  await r.settled();
  assert.match(label(r), /CPU 15%/);
  r.say = null;
  for (const n of [1, 2]) { r.tick(); await r.settled(); assert.match(label(r), /CPU 15%/, `failure ${n} keeps them`); }
  r.tick(); await r.settled();
  assert.match(label(r), /CPU unknown/);
  r.say = "cpu 10 5 85 1 1 1\n";
  r.tick(); await r.settled();
  assert.match(label(r), /CPU 15%/);
  // Never read at all: nothing to keep, and the next tick tries again.
  r = row({ say: null });
  await r.settled();
  assert.match(label(r), /CPU unknown/);
  r.tick();
  assert.equal(r.ran.length, 2);

  // Where there is nothing to read the block is hidden, never resized: no sample, no key stop, an empty render. A layout file that
  // brings the block back is hidden again at the next slow tick; one still hidden isn't asked twice.
  r = row({ platform: "linux" });
  assert.deepEqual(r.commands, [["layout.hide", { id: "sidebar-usage" }]]);
  assert.equal(r.timers.length, 1);
  assert.equal(r.view.render().kind, "div");
  assert.equal(find(r.view.render(), "usage"), null);
  r.block.hidden = true; r.tick();
  assert.equal(r.commands.length, 1);
  r.block.hidden = false; r.tick();
  assert.deepEqual([r.commands.length, r.ran.length, r.opened.length], [2, 0, 0]);

  // Windows reads the helper's file; one exec starts the helper, never one a sample.
  r = row({ platform: "windows", files: {} });
  await r.settled();
  assert.deepEqual(starts(r).length, 1);
  const [cmd, args] = starts(r)[0];
  assert.deepEqual(plain([cmd, args.slice(0, 5)]), ["powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command"]]);
  assert.ok(args[5].includes("'/home/mods/t3-system/usage-windows.ps1'") && args[5].includes("'/home/data/t3-system'") && !args[5].includes('"'), args[5]);
  assert.equal(r.ran.length, 1, "no sh, no second command");
  assert.match(label(r), /CPU unknown/);
  // Not again while it comes up (10 s apart), but again if there's still nothing after that.
  r.tick(); await r.settled(); r.later(5000); r.tick(); await r.settled();
  assert.equal(starts(r).length, 1);
  r.later(6000); r.tick(); await r.settled();
  assert.equal(starts(r).length, 2);
  // Still nothing: each start doubles the wait (10 s, 20 s, …), so a helper that can't run isn't started every 10 s.
  r.later(11000); r.tick(); await r.settled();
  assert.equal(starts(r).length, 2, "the third start waits 20 s");
  r.later(10000); r.tick(); await r.settled();
  assert.equal(starts(r).length, 3);
  // A sample resets it: the next start after the helper goes is back to 10 s.
  r.files[FILE] = helper(r); r.tick(); await r.settled();
  r.later(10001); delete r.files[FILE]; r.tick(); await r.settled();
  assert.equal(starts(r).length, 4);
  // A file older than 10 s is nothing sampling, as a missing one.
  r = row({ platform: "windows" });
  r.files[FILE] = helper(r, { at: r.now() - 10001 });
  r.tick(); await r.settled();
  assert.equal(starts(r).length, 1);

  // A fresh file shows, colors by commit charge, and starts nothing. The lease is written once, not again within a tick's half.
  r = row({ platform: "windows" });
  r.files[FILE] = helper(r);
  r.tick(); await r.settled();
  assert.equal(starts(r).length, 0);
  assert.match(label(r), /CPU 12%, GPU 40%, RAM 50%, Disk 20%/);
  assert.deepEqual(r.writes, [LEASE]);
  r.tick(); await r.settled();
  assert.equal(r.writes.length, 1);
  r.later(3000); r.files[FILE] = helper(r); r.tick(); await r.settled();
  assert.deepEqual(r.writes, [LEASE, LEASE]);
  const tones = (r) => find(r.view.render(), "usage-ram").items[0].items[1].style.text_color;
  assert.equal(tones(r), "#ffffff");
  r.files[FILE] = helper(r, { commit: { used: 18 * GIB, limit: 20 * GIB } }); r.later(3000); r.tick(); await r.settled();
  assert.equal(tones(r), "AMBER");
  r.files[FILE] = helper(r, { commit: { used: 19 * GIB, limit: 20 * GIB } }); r.later(3000); r.tick(); await r.settled();
  assert.equal(tones(r), "RED");
  // Another window wrote the lease between our read and write: ignored.
  r.later(3000); r.files[FILE] = helper(r);
  const read = r.files[LEASE]; r.files[LEASE] = undefined; Object.defineProperty(r.files, LEASE, { get: () => read, set() {}, configurable: true });
  r.tick(); await r.settled();
  assert.match(label(r), /CPU 12%/);

  // Nothing is read, written or started while nobody sees the row, and none of it runs under `herdr-app check`.
  r = row({ platform: "windows", visible: false });
  r.tick(); await r.settled();
  r.w.visible = true; r.sidebar.hidden = true; r.tick(); await r.settled();
  assert.deepEqual([r.ran.length, r.writes.length], [0, 0]);
  r = row({ platform: "windows", checks: true });
  await r.settled();
  assert.deepEqual([r.ran.length, r.writes.length, r.timers.length], [0, 0, 0]);

  // The card stands over the row, left edges together, at the zoom; the press that closed it doesn't open it again.
  r = row();
  await r.settled();
  const b = { x: 16, y: 1400, width: 480, height: 64 };
  press(r, b);
  const { at, height } = r.opened[0];
  assert.deepEqual([at.x, at.y + height * 2], [16, 1400 - 8]);
  // It is as high as the platform's longest card, so lines that arrive after it opened (or before its first sample) aren't clipped.
  assert.equal(height, 12 * 2 + 2 + 22 * 7);
  r.later(1000);
  r.shared["t3-system.usageClosed"] = r.now();
  press(r, b);
  assert.equal(r.opened.length, 1);
  r.later(1000);
  press(r, b);
  assert.equal(r.opened.length, 2);
  const win = row({ platform: "windows" });
  press(win, b);
  assert.equal(win.opened[0].height, 12 * 2 + 2 + 22 * 6);
  console.log("row ok");
})().catch((e) => { console.error(e); process.exit(1); });
