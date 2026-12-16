# Windows: samples CPU, GPU, memory, commit and the system drive every 3 s, in this one process, and writes one JSON file
# (temp file, then a move) into -Out. A PowerShell per sample costs ~0.4 s of CPU to start; this reads with Win32 calls and
# holds ~6 ms of CPU a sample. Started by mods/t3-system/main.js, which keeps `lease` fresh while the row is on screen.
# Ends when the lease is 10 s old, when the Herdr that started it is gone, or at once if another copy runs for this -Out.
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$ParentPid = 0,
  [int]$Every = 3000,
  [int]$LeaseMs = 10000
)
$ErrorActionPreference = 'Stop'

$Out = [IO.Path]::GetFullPath($Out)
# One helper per output folder: an isolated Herdr home doesn't hold another's.
$key = [BitConverter]::ToString([Security.Cryptography.SHA1]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($Out.ToLowerInvariant()))).Replace('-', '').Substring(0, 16)
$mutex = New-Object Threading.Mutex($false, "Local\herdr-t3-system-$key")
if (-not $mutex.WaitOne(0)) { exit 0 }

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;

public static class T3Usage {
  [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
  [StructLayout(LayoutKind.Sequential)] struct MemoryStatus {
    public uint Length, Load;
    public ulong TotalPhys, AvailPhys, TotalPageFile, AvailPageFile, TotalVirtual, AvailVirtual, AvailExtended;
  }
  [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MemoryStatus m);

  [StructLayout(LayoutKind.Sequential)] struct CounterItem { public IntPtr Name; public uint Status; public double Value; }
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, ref uint count, IntPtr buffer);
  const uint PDH_FMT_DOUBLE = 0x200, PDH_MORE_DATA = 0x800007D2;

  static long idle0, kernel0, user0;
  static IntPtr query, counter;
  static bool gpuOk;

  // The GPU's engine counters are rates: the first collection only sets the start.
  public static void Start() {
    GetSystemTimes(out idle0, out kernel0, out user0);
    try {
      gpuOk = PdhOpenQueryW(null, IntPtr.Zero, out query) == 0
        && PdhAddEnglishCounterW(query, "\\GPU Engine(*)\\Utilization Percentage", IntPtr.Zero, out counter) == 0
        && PdhCollectQueryData(query) == 0;
    } catch { gpuOk = false; }
  }

  // Task Manager's GPU: per engine (adapter + engine index), the 3D instances of every process added up; the busiest engine.
  static double? Gpu() {
    if (!gpuOk || PdhCollectQueryData(query) != 0) return null;
    uint size = 0, count = 0;
    if (PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, ref size, ref count, IntPtr.Zero) != PDH_MORE_DATA) return null;
    IntPtr buf = Marshal.AllocHGlobal((int)size);
    try {
      if (PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, ref size, ref count, buf) != 0) return null;
      var engines = new Dictionary<string, double>();
      int step = Marshal.SizeOf(typeof(CounterItem));
      for (int i = 0; i < count; i++) {
        var item = (CounterItem)Marshal.PtrToStructure(IntPtr.Add(buf, i * step), typeof(CounterItem));
        if (item.Status > 1) continue;
        string name = Marshal.PtrToStringUni(item.Name) ?? "";
        int luid = name.IndexOf("luid_", StringComparison.Ordinal), type = name.IndexOf("_engtype_", StringComparison.Ordinal);
        if (luid < 0 || type < 0 || name.Substring(type + 9) != "3D") continue;
        string engine = name.Substring(luid, type - luid);
        double sum; engines.TryGetValue(engine, out sum);
        engines[engine] = sum + item.Value;
      }
      if (engines.Count == 0) return null;
      double max = 0;
      foreach (var v in engines.Values) if (v > max) max = v;
      return Math.Min(100, Math.Max(0, max));
    } finally { Marshal.FreeHGlobal(buf); }
  }

  static string N(double v) { return v.ToString("0.#", CultureInfo.InvariantCulture); }

  public static string Read(string drive) {
    long idle, kernel, user;
    GetSystemTimes(out idle, out kernel, out user);
    double total = (kernel - kernel0) + (user - user0), busy = total - (idle - idle0);
    idle0 = idle; kernel0 = kernel; user0 = user;
    double cpu = total > 0 ? Math.Min(100, Math.Max(0, 100 * busy / total)) : 0;

    var m = new MemoryStatus(); m.Length = (uint)Marshal.SizeOf(typeof(MemoryStatus));
    if (!GlobalMemoryStatusEx(ref m)) throw new InvalidOperationException("GlobalMemoryStatusEx");

    var json = new System.Text.StringBuilder("{");
    json.Append("\"at\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    json.Append(",\"cpu\":" + N(cpu));
    double? gpu = Gpu();
    if (gpu.HasValue) json.Append(",\"gpu\":" + N(gpu.Value));
    json.Append(",\"ram\":{\"used\":" + (m.TotalPhys - m.AvailPhys) + ",\"total\":" + m.TotalPhys + "}");
    json.Append(",\"commit\":{\"used\":" + (m.TotalPageFile - m.AvailPageFile) + ",\"limit\":" + m.TotalPageFile + "}");
    try {
      var d = new System.IO.DriveInfo(drive);
      json.Append(",\"disk\":{\"used\":" + (d.TotalSize - d.AvailableFreeSpace) + ",\"total\":" + d.TotalSize + ",\"drive\":\"" + drive.TrimEnd('\\') + "\"}");
    } catch { }
    return json.Append("}").ToString();
  }
}
'@

$null = New-Item -ItemType Directory -Force -Path $Out
$usage = Join-Path $Out 'usage.json'
$temp = Join-Path $Out 'usage.json.tmp'
$lease = Join-Path $Out 'lease'
$drive = if ($env:SystemDrive) { "$env:SystemDrive\" } else { 'C:\' }
$parent = $null
if ($ParentPid -gt 0) { try { $parent = [Diagnostics.Process]::GetProcessById($ParentPid) } catch { exit 0 } }
$began = [DateTime]::UtcNow

[T3Usage]::Start()
Start-Sleep -Milliseconds 1000
while ($true) {
  if ($parent -and $parent.HasExited) { break }
  $seen = $began
  if (Test-Path -LiteralPath $lease) { $seen = (Get-Item -LiteralPath $lease).LastWriteTimeUtc }
  if ($seen -lt $began) { $seen = $began }
  if (([DateTime]::UtcNow - $seen).TotalMilliseconds -gt $LeaseMs) { break }
  try {
    [IO.File]::WriteAllText($temp, [T3Usage]::Read($drive))
    if (Test-Path -LiteralPath $usage) { [IO.File]::Replace($temp, $usage, [NullString]::Value) } else { [IO.File]::Move($temp, $usage) }
  } catch { }
  Start-Sleep -Milliseconds $Every
}
# The last numbers go with it: a reader sees "nothing sampling", not a stale value.
Remove-Item -LiteralPath $usage -ErrorAction SilentlyContinue
$mutex.ReleaseMutex()
