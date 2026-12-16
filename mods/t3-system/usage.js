// What this Mac is using: the command that reads it, and what its output means. No root, and one `sh` a sample: each command
// Herdr starts forks the whole app. `iostat` measures over its 2s and costs next to nothing; `top` takes about a second of CPU.
export const SAMPLE = `export LC_ALL=C PATH=/usr/bin:/bin:/usr/sbin:/sbin
echo cpu $(iostat -n 0 -c 2 -w 2 | tail -1)
echo memory $(sysctl -n hw.memsize hw.pagesize kern.memorystatus_vm_pressure_level vm.swapusage)
vm_stat
echo gpu $(ioreg -r -d 1 -w 0 -c IOAccelerator | grep -oE '"Device Utilization %"=[0-9]+' | cut -d= -f2)
echo disk $(df -k /System/Volumes/Data | tail -1)`;

const GIB = 1024 ** 3;
const PRESSURE = { 1: "Normal", 2: "Warning", 4: "Critical" };
const share = (part, whole) => Math.round(100 * Math.min(1, Math.max(0, part / whole)));

/** SAMPLE's output as numbers. What couldn't be read is null, never 0.
 *  @param {string} text */
export function parseUsage(text) {
  const words = (tag) => text.match(new RegExp(`^${tag} +(\\S.*)$`, "m"))?.[1].split(/\s+/) ?? [];
  const pages = (name) => Number(text.match(new RegExp(`^${name}: +(\\d+)`, "m"))?.[1] ?? NaN);
  const all = (...n) => n.every(Number.isFinite);

  const [, , idle, load] = words("cpu").map(Number);
  // A Mac with two GPUs lists both: the busier.
  const gpus = words("gpu").map(Number).filter(Number.isFinite);

  const memory = words("memory"), [size, page, level] = memory.map(Number);
  // Activity Monitor's Memory Used: apps, wired and compressed. Cached files don't count.
  const used = page * (pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") + pages("Pages occupied by compressor"));
  const swap = Number(memory.join(" ").match(/used = ([\d.]+)M/)?.[1] ?? NaN);

  // The volumes of an APFS container share its free space, so what's used is all that isn't free, not this volume's own.
  const disk = words("disk"), blocks = Number(disk[1]), free = Number(disk[3]);
  return {
    cpu: all(idle) ? { percent: share(100 - idle, 100), load: all(load) ? load : null } : null,
    gpu: gpus.length ? { percent: Math.max(...gpus) } : null,
    ram: all(size, used) && size > 0 ? { percent: share(used, size), used: used / GIB, size: size / GIB, pressure: PRESSURE[level] ?? null, swap: all(swap) ? swap / 1024 : null } : null,
    // Decimal, as Finder counts a disk.
    disk: all(blocks, free) && blocks > 0 ? { percent: share(blocks - free, blocks), free: free * 1024 / 1e9, size: blocks * 1024 / 1e9 } : null,
  };
}

export const DISK_WARN = 90, DISK_FULL = 95;
/** Only what the person has to act on gets a color. A busy CPU or GPU is agents at work, and a Mac fills its memory on purpose:
 *  there it's the pressure macOS reports that counts, not the share.
 *  @returns {"warn" | "full" | null} */
export function toneOf(id, usage) {
  const u = usage?.[id];
  if (id === "ram") return u?.pressure === "Critical" ? "full" : u?.pressure === "Warning" ? "warn" : null;
  if (id === "disk") return u?.percent >= DISK_FULL ? "full" : u?.percent >= DISK_WARN ? "warn" : null;
  return null;
}

const NAMES = { cpu: "CPU", gpu: "GPU", ram: "RAM", disk: "Disk" };
/** The row's items. Before the first sample all four with no number; after it, no GPU where none reports. */
export const items = (usage) => Object.entries(NAMES).filter(([id]) => id !== "gpu" || !usage || usage.gpu)
  .map(([id, name]) => ({ id, name, percent: usage?.[id]?.percent ?? null, tone: toneOf(id, usage) }));

const gb = (n) => n >= 100 ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, "");
/** The card's lines: [name, value, tone]. */
export function details(usage) {
  if (!usage) return [["Reading…", "", null]];
  const { cpu, gpu, ram, disk } = usage, unread = "Can't read";
  return [
    ["CPU", cpu ? `${cpu.percent}%${cpu.load == null ? "" : ` · load ${cpu.load.toFixed(1)}`}` : unread, null],
    ...(gpu ? [["GPU", `${gpu.percent}%`, null]] : []),
    ["RAM", ram ? `${gb(ram.used)} of ${gb(ram.size)} GB` : unread, null],
    ...(ram?.pressure ? [["Memory pressure", ram.pressure, toneOf("ram", usage)]] : []),
    ...(ram?.swap == null ? [] : [["Swap", `${gb(ram.swap)} GB`, null]]),
    ["Disk", disk ? `${gb(disk.free)} of ${gb(disk.size)} GB free` : unread, toneOf("disk", usage)],
  ];
}
