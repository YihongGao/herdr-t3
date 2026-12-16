const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { strip, plain } = require("./check-kit.js");

const scope = vm.createContext({});
vm.runInContext(strip(fs.readFileSync(__dirname + "/usage.js", "utf8")) + "\nObject.assign(globalThis, { parseUsage, toneOf, items, details });", scope);
const { parseUsage, toneOf } = scope, items = (u) => plain(scope.items(u)), details = (u) => plain(scope.details(u));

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
console.log("usage ok");
