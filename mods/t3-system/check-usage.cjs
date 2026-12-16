const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { strip, plain } = require("./check-kit.js");

const scope = vm.createContext({});
vm.runInContext(strip(fs.readFileSync(__dirname + "/usage.js", "utf8")) + "\nObject.assign(globalThis, { parseUsage, parseWindows, settle, toneOf, items, details, SAMPLE });", scope);
const { parseUsage, parseWindows, settle, toneOf, SAMPLE } = scope, items = (u) => plain(scope.items(u)), details = (u) => plain(scope.details(u));

// A 16 GB Mac's own output.
const out = ({ level = 1, gpu = "14 9", free = 70790968 } = {}) => `cpu 13 7 80 2.07 2.54 2.77
memory 17179869184 16384 ${level} total = 10240.00M used = 8600.44M free = 1639.56M (encrypted)
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    13133.
Pages wired down:                             166436.
Pages purgeable:                                5164.
File-backed pages:                            161891.
Anonymous pages:                              338813.
Pages stored in compressor:                   739477.
Pages occupied by compressor:                 333810.
gpu ${gpu}
disk /dev/disk3s5 482797652 375815144 ${free} 85% 8739406 707909680 1% /System/Volumes/Data
`;
const at = (o) => parseUsage(out(o));

assert.deepEqual(items(at()).map((i) => [i.name, i.percent, i.tone]), [["CPU", 20, null], ["GPU", 14, null], ["RAM", 80, null], ["Disk", 85, null]]);
assert.deepEqual(details(at()), [["CPU", "20% · load 2.1", null], ["GPU", "14%", null], ["RAM", "12.7 of 16 GB", null],
  ["Memory pressure", "Normal", null], ["Swap", "8.4 GB", null], ["Disk", "72.5 of 494 GB free", null]]);

// RAM goes by macOS's pressure, however full it is; a busy CPU or GPU never lights.
assert.equal(toneOf("ram", at({ level: 2 })), "warn");
assert.equal(toneOf("ram", at({ level: 4 })), "full");
assert.equal(toneOf("ram", { ram: { percent: 99, pressure: "Normal" } }), null);
assert.equal(toneOf("cpu", { cpu: { percent: 100 } }), null);
assert.equal(toneOf("gpu", { gpu: { percent: 100 } }), null);

// The disk lights by the number shown: 90% is amber, 95% red.
assert.deepEqual([89, 90, 94, 95].map((percent) => toneOf("disk", { disk: { percent } })), [null, "warn", "warn", "full"]);
assert.equal(items(at({ free: 10000000 })).at(-1).tone, "full");

// No GPU reported: the item goes. Nothing read: no number, never 0. Before the first sample all four wait.
assert.deepEqual(items(at({ gpu: "" })).map((i) => i.id), ["cpu", "ram", "disk"]);
assert.ok(!details(at({ gpu: "" })).some(([name]) => name === "GPU"));
assert.deepEqual(items(parseUsage("")).map((i) => i.percent), [null, null, null]);
assert.deepEqual(details(parseUsage("")).map((l) => l[1]), ["Can't read", "Can't read", "Can't read"]);
assert.deepEqual(items(null).map((i) => [i.id, i.percent]), [["cpu", null], ["gpu", null], ["ram", null], ["disk", null]]);

// Before 10.15 there is no Data volume: the disk line falls back to the root. Run on whatever `sh` and `df` this machine has.
const disk = SAMPLE.slice(SAMPLE.indexOf("d=$(df"));
const line = require("node:child_process").spawnSync("sh", ["-c", disk], { encoding: "utf8" }).stdout;
assert.match(line, /^disk .* \d+ \d+ \d+ \d+% /, line);

// One failed sample keeps what was read; the third in a row ends it; any read starts the count again.
const good = at(), none = parseUsage("");
let st = { usage: null, fails: 0 };
const feed = (next) => { st = settle(st.usage, next, st.fails); };
feed(good); feed(none); feed(none);
assert.equal(st.usage, good);
feed(good); feed(none); feed(none);
assert.equal(st.usage, good, "the count began again");
feed(none);
assert.deepEqual([st.usage === none, st.fails], [true, 3]);
feed(null); assert.equal(st.usage, null, "null is a failure too");

// Windows: the helper's JSON, in the same numbers. RAM's share is Task Manager's; its color is the commit charge.
const GIB = 1024 ** 3, NOW = 1e12;
const win = (o = {}, now = NOW) => parseWindows(JSON.stringify({ at: NOW - 500, cpu: 12.3, gpu: 40.4, ram: { used: 8 * GIB, total: 16 * GIB },
  commit: { used: 10 * GIB, limit: 20 * GIB }, disk: { used: 100 * GIB, total: 500 * GIB, drive: "C:" }, ...o }), now);
assert.deepEqual(items(win()).map((i) => [i.name, i.percent, i.tone]), [["CPU", 12], ["GPU", 40], ["RAM", 50], ["Disk", 20]].map((l) => [...l, null]));
assert.deepEqual(details(win()), [["CPU", "12%", null], ["GPU", "40%", null], ["RAM", "8 of 16 GB", null], ["Commit", "10 of 20 GB", null], ["Disk C:", "400 of 500 GB free", null]]);
assert.deepEqual([89, 90, 94, 95].map((p) => items(win({ commit: { used: p, limit: 100 } })).find((i) => i.id === "ram").tone), [null, "warn", "warn", "full"]);
assert.equal(items(win({ ram: { used: 15.9 * GIB, total: 16 * GIB } })).find((i) => i.id === "ram").tone, null, "a full RAM with room in commit is fine");
assert.equal(items(win({ disk: { used: 96, total: 100, drive: "C:" } })).at(-1).tone, "full");
assert.equal(toneOf("cpu", win({ cpu: 100 })), null);
// No GPU in the file: the item goes. A part missing is null, not 0; nothing sampling (missing, broken, 10 s old) is no usage at all.
assert.deepEqual(items(win({ gpu: undefined })).map((i) => i.id), ["cpu", "ram", "disk"]);
assert.deepEqual(items(win({ disk: undefined })).map((i) => i.percent), [12, 40, 50, null]);
assert.equal(win({ commit: undefined }).ram.commit, null);
assert.equal(win({}, NOW + 10000 - 500 + 1), null);
assert.ok(win({}, NOW + 10000 - 500));
assert.deepEqual([parseWindows(null, NOW), parseWindows("", NOW), parseWindows("{", NOW), parseWindows("[]", NOW), parseWindows("{}", NOW)], [null, null, null, null, null]);
console.log("usage ok");
