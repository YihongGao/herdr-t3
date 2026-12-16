// What this machine is using. macOS: the command that reads it and what its output means. No root, and one `sh` a sample: each
// command Herdr starts forks the whole app. `iostat` measures over its 2s and costs next to nothing; `top` takes about a second of CPU.
// Windows: usage-windows.ps1 keeps one JSON file fresh and `parseWindows` reads it. Elsewhere the row hides.
export const SUPPORTED = ["macos", "windows"];
export const SAMPLE = `export LC_ALL=C PATH=/usr/bin:/bin:/usr/sbin:/sbin
echo cpu $(iostat -n 0 -c 2 -w 2 | tail -1)
echo memory $(sysctl -n hw.memsize hw.pagesize kern.memorystatus_vm_pressure_level vm.swapusage)
vm_stat
echo gpu $(ioreg -r -d 1 -w 0 -c IOAccelerator | grep -oE '"Device Utilization %"=[0-9]+' | cut -d= -f2)
# Before 10.15 there is no Data volume: the root is the disk.
d=$(df -k /System/Volumes/Data 2>/dev/null | tail -1); [ -n "$d" ] || d=$(df -k / | tail -1)
echo disk $d`;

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
    ram: all(size, used) && size > 0 ? { percent: share(used, size), used: used / GIB, size: size / GIB, pressure: PRESSURE[level] ?? null, swap: all(swap) ? swap / 1024 : null, commit: null } : null,
    // Decimal, as Finder counts a disk.
    disk: all(blocks, free) && blocks > 0 ? { percent: share(blocks - free, blocks), free: free * 1024 / 1e9, size: blocks * 1024 / 1e9, drive: null } : null,
  };
}

export const STALE = 10000;
/** The arguments that start usage-windows.ps1 hidden and detached: a launcher PowerShell reads its own parent (this Herdr, which
 *  the helper then watches) and starts the helper, so `exec` returns at once instead of when the helper ends.
 *  Single quotes only: no double quote has to survive the command line. */
export function helperLaunch(script, dir) {
  const q = (s) => `'${s.replaceAll("'", "''")}'`;
  const command = `$d = [string][char]34; $p = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $PID)).ParentProcessId; `
    + `Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',($d + ${q(script)} + $d),'-Out',($d + ${q(dir)} + $d),'-ParentPid',$p`;
  return ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", command];
}
/** What usage-windows.ps1 wrote, as the same numbers; null when it's missing, broken or older than STALE (nothing is sampling).
 *  RAM's share is Task Manager's, its color goes by commit charge: on Windows an allocation fails when commit reaches its limit.
 *  @param {string | null} text @param {number} now */
export function parseWindows(text, now) {
  let j;
  try { j = JSON.parse(text ?? ""); } catch { return null; }
  if (!j || typeof j !== "object" || !(now - j.at <= STALE)) return null;
  const pair = (o, a, b) => o && Number(o[b]) > 0 && Number.isFinite(Number(o[a])) ? [Number(o[a]), Number(o[b])] : null;
  const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : null;
  const ram = pair(j.ram, "used", "total"), commit = pair(j.commit, "used", "limit"), disk = pair(j.disk, "used", "total");
  const cpu = num(j.cpu), gpu = num(j.gpu);
  return {
    cpu: cpu == null ? null : { percent: share(cpu, 100), load: null },
    gpu: gpu == null ? null : { percent: share(gpu, 100) },
    ram: ram ? { percent: share(...ram), used: ram[0] / GIB, size: ram[1] / GIB, pressure: null, swap: null,
      commit: commit ? { percent: share(...commit), used: commit[0] / GIB, limit: commit[1] / GIB } : null } : null,
    // Explorer's GB are binary.
    disk: disk ? { percent: share(...disk), free: (disk[1] - disk[0]) / GIB, size: disk[1] / GIB, drive: String(j.disk.drive ?? "") } : null,
  };
}

/** A sample that read nothing at all failed. @param {ReturnType<typeof parseUsage> | null} u */
const read = (u) => Boolean(u && (u.cpu || u.gpu || u.ram || u.disk));
export const FAILS = 3;
/** One failed sample keeps the last numbers; FAILS in a row end them, so the row doesn't flicker over a command that missed once.
 *  @param {ReturnType<typeof parseUsage> | null} was @param {ReturnType<typeof parseUsage> | null} next @param {number} fails */
export function settle(was, next, fails) {
  if (read(next)) return { usage: next, fails: 0 };
  return { usage: fails + 1 >= FAILS ? next : was, fails: fails + 1 };
}

export const DISK_WARN = 90, DISK_FULL = 95;
/** Only what the person has to act on gets a color. A busy CPU or GPU is agents at work, and a Mac fills its memory on purpose:
 *  there it's the pressure macOS reports that counts, not the share; on Windows it's the commit charge.
 *  @returns {"warn" | "full" | null} */
export function toneOf(id, usage) {
  const u = usage?.[id];
  if (id === "ram" && u?.commit) return u.commit.percent >= DISK_FULL ? "full" : u.commit.percent >= DISK_WARN ? "warn" : null;
  if (id === "ram") return u?.pressure === "Critical" ? "full" : u?.pressure === "Warning" ? "warn" : null;
  if (id === "disk") return u?.percent >= DISK_FULL ? "full" : u?.percent >= DISK_WARN ? "warn" : null;
  return null;
}

const NAMES = { cpu: "CPU", gpu: "GPU", ram: "RAM", disk: "Disk" };
/** The row's items. Before the first sample all four with no number; after it, no GPU where none reports. */
export const items = (usage) => Object.entries(NAMES).filter(([id]) => id !== "gpu" || !usage || usage.gpu)
  .map(([id, name]) => ({ id, name, percent: usage?.[id]?.percent ?? null, tone: toneOf(id, usage) }));

const gb = (n) => n >= 100 ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, "");
/** Most lines the card ever shows, for the platform: it opens at that height, before the first sample says which lines come. */
export const MAX_LINES = { macos: 6, windows: 5 };
export const heading = (platform) => platform === "windows" ? "This PC" : "This Mac";
/** The card's lines: [name, value, tone]. */
export function details(usage) {
  if (!usage) return [["Reading…", "", null]];
  const { cpu, gpu, ram, disk } = usage, unread = "Can't read";
  return [
    ["CPU", cpu ? `${cpu.percent}%${cpu.load == null ? "" : ` · load ${cpu.load.toFixed(1)}`}` : unread, null],
    ...(gpu ? [["GPU", `${gpu.percent}%`, null]] : []),
    ["RAM", ram ? `${gb(ram.used)} of ${gb(ram.size)} GB` : unread, null],
    ...(ram?.commit ? [["Commit", `${gb(ram.commit.used)} of ${gb(ram.commit.limit)} GB`, toneOf("ram", usage)]] : []),
    ...(ram?.pressure ? [["Memory pressure", ram.pressure, toneOf("ram", usage)]] : []),
    ...(ram?.swap == null ? [] : [["Swap", `${gb(ram.swap)} GB`, null]]),
    [disk?.drive ? `Disk ${disk.drive}` : "Disk", disk ? `${gb(disk.free)} of ${gb(disk.size)} GB free` : unread, toneOf("disk", usage)],
  ];
}
