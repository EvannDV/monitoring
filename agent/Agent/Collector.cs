using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using LibreHardwareMonitor.Hardware;
using PcMonitor.Core;

namespace PcMonitorAgent;

/// <summary>Instantané matériel exploité par les autres modules (alertes, sessions, RGB, overlay).</summary>
public sealed record HardwareSnapshot(
    double? CpuLoad, double? CpuTemp, double? CpuPower, double? CpuClock,
    double? GpuLoad, double? GpuTemp, double? GpuHotspot, double? GpuPower, double? GpuClock,
    double? VramUsedMb, double? VramTotalMb, double? RamPct, double? SsdTemp, double? MbTemp,
    ThrottleReason CpuThrottle, ThrottleReason GpuThrottle, string? GpuName)
{
    public static readonly HardwareSnapshot Empty = new(null, null, null, null, null, null, null, null, null, null, null, null, null, null, ThrottleReason.None, ThrottleReason.None, null);
}

/// <summary>Collecte des capteurs via LibreHardwareMonitor + compteurs Windows + NVML.</summary>
public sealed class Collector : IDisposable
{
    private readonly Computer _computer;
    private readonly PdhCounter _perfLimit = new(@"\Processor Information(_Total)\% Performance Limit");
    private readonly Dictionary<int, TimeSpan> _prevCpu = new();
    private DateTime _prevSample = DateTime.MinValue;
    private double _maxGpuClock;

    public HardwareSnapshot Last { get; private set; } = HardwareSnapshot.Empty;
    /// <summary>Utilisation CPU des processus au dernier relevé (pour le mode jeu / l'analyse de session).</summary>
    public IReadOnlyList<(string Name, int Pid, double Cpu, long Mem)> LastProcesses { get; private set; } = Array.Empty<(string, int, double, long)>();

    public Collector()
    {
        _computer = new Computer
        {
            IsCpuEnabled = true, IsGpuEnabled = true, IsMemoryEnabled = true, IsMotherboardEnabled = true,
            IsControllerEnabled = true, IsStorageEnabled = true, IsNetworkEnabled = false, IsPsuEnabled = true,
            IsBatteryEnabled = true,
        };
        _computer.Open();
    }

    private sealed record S(IHardware Hw, ISensor Sensor)
    {
        public float? V => Sensor.Value is float f && !float.IsNaN(f) && !float.IsInfinity(f) ? f : null;
        public string N => Sensor.Name;
        public SensorType T => Sensor.SensorType;
    }

    /// <summary>Met à jour les capteurs et renvoie les blocs JSON de la charge utile.</summary>
    public JsonObject Collect(bool includeSensors, bool includeProcesses)
    {
        _computer.Accept(new UpdateVisitor());
        var all = new List<S>();
        foreach (var hw in _computer.Hardware) Walk(hw, all);

        static bool IsCpu(IHardware h) => h.HardwareType == HardwareType.Cpu;
        static bool IsGpu(IHardware h) => h.HardwareType is HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel;
        var gpu = all.Select(x => x.Hw).Where(IsGpu).Distinct()
                     .OrderBy(h => h.HardwareType == HardwareType.GpuIntel ? 1 : 0).FirstOrDefault();
        bool MainGpu(IHardware h) => gpu is not null && h == gpu;

        float? Find(Func<IHardware, bool> f, SensorType t, params string[] names)
        {
            foreach (var n in names)
            {
                var hit = all.FirstOrDefault(x => f(x.Hw) && x.T == t && x.V is not null && string.Equals(x.N, n, StringComparison.OrdinalIgnoreCase));
                if (hit is not null) return hit.V;
            }
            return null;
        }

        // ---------------- CPU
        var cpuHw = all.FirstOrDefault(x => IsCpu(x.Hw))?.Hw;
        var coreLoads = all.Where(x => IsCpu(x.Hw) && x.T == SensorType.Load && x.N.Contains("Core #") && !x.N.Contains("Max") && x.V is not null).ToList();
        var coreClocks = all.Where(x => IsCpu(x.Hw) && x.T == SensorType.Clock && x.N.Contains("Core #") && !x.N.Contains("Effective") && x.V is > 0).ToList();
        var coreTemps = all.Where(x => IsCpu(x.Hw) && x.T == SensorType.Temperature && x.N.Contains("Core #") && !x.N.Contains("Distance") && x.V is > 0).ToList();
        var cores = new JsonArray();
        for (int i = 0; i < coreLoads.Count; i++)
        {
            cores.Add(new JsonObject
            {
                ["n"] = coreLoads[i].N.Replace("CPU ", ""),
                ["load"] = R(coreLoads[i].V),
                ["clock"] = i < coreClocks.Count ? R(coreClocks[i].V, 0) : null,
                ["temp"] = i < coreTemps.Count ? R(coreTemps[i].V, 0) : null,
            });
        }
        double? cpuLoad = Find(IsCpu, SensorType.Load, "CPU Total");
        double? cpuTemp = Find(IsCpu, SensorType.Temperature, "Core (Tctl/Tdie)", "CPU Package", "Package", "Core Average", "Core Max")
                          ?? all.Where(x => IsCpu(x.Hw) && x.T == SensorType.Temperature && x.V is > 0 and < 130).Select(x => x.V).Max();
        double? cpuPower = Find(IsCpu, SensorType.Power, "Package", "CPU Package");
        double? cpuClock = coreClocks.Count > 0 ? coreClocks.Average(x => (double)x.V!.Value) : null;
        double? distTj = all.Where(x => IsCpu(x.Hw) && x.T == SensorType.Temperature && x.N.Contains("Distance to TjMax") && x.V is not null)
                            .Select(x => (double?)x.V).Min();
        var cpuThrottle = Throttling.Cpu(_perfLimit.Read(), cpuLoad, cpuTemp, distTj);

        // ---------------- GPU
        double? gpuLoad = Find(MainGpu, SensorType.Load, "GPU Core", "D3D 3D");
        double? gpuTemp = Find(MainGpu, SensorType.Temperature, "GPU Core");
        double? gpuHot = Find(MainGpu, SensorType.Temperature, "GPU Hot Spot");
        double? gpuMemTemp = Find(MainGpu, SensorType.Temperature, "GPU Memory Junction", "GPU Memory");
        double? gpuPower = Find(MainGpu, SensorType.Power, "GPU Package", "GPU Power", "GPU Core", "GPU Total");
        double? gpuClock = Find(MainGpu, SensorType.Clock, "GPU Core");
        double? gpuMemClock = Find(MainGpu, SensorType.Clock, "GPU Memory");
        double? vramUsed = Find(MainGpu, SensorType.SmallData, "GPU Memory Used", "D3D Dedicated Memory Used");
        double? vramTotal = Find(MainGpu, SensorType.SmallData, "GPU Memory Total", "D3D Dedicated Memory Total");
        double? gpuFanRpm = Find(MainGpu, SensorType.Fan, "GPU Fan", "GPU Fan 1");
        double? gpuFanPct = Find(MainGpu, SensorType.Control, "GPU Fan", "GPU Fan 1");
        if (gpuClock is > 0 && (gpuLoad ?? 0) > 80) _maxGpuClock = Math.Max(_maxGpuClock, gpuClock.Value);

        var gpuThrottle = ThrottleReason.None;
        if (gpu?.HardwareType == HardwareType.GpuNvidia && Nvml.ThrottleReasons() is ulong mask)
            gpuThrottle = Throttling.NvidiaReasons(mask, gpuLoad);
        else
            gpuThrottle = Throttling.GpuHeuristic(gpuLoad, gpuTemp, gpuHot, gpuClock, _maxGpuClock);

        // ---------------- Stockage / carte mère / ventilateurs
        var ssd = new JsonArray();
        double? ssdMax = null;
        foreach (var g in all.Where(x => x.Hw.HardwareType == HardwareType.Storage && x.T == SensorType.Temperature && x.V is > 0 and < 120)
                             .GroupBy(x => x.Hw))
        {
            var t = g.Max(x => x.V!.Value);
            ssdMax = Math.Max(ssdMax ?? 0, t);
            ssd.Add(new JsonObject { ["name"] = Trunc(g.Key.Name, 64), ["temp"] = R(t, 0) });
        }

        bool IsBoard(IHardware h) => h.HardwareType is HardwareType.Motherboard or HardwareType.SuperIO
                                     || h.Parent?.HardwareType == HardwareType.Motherboard;
        var mbTemps = all.Where(x => IsBoard(x.Hw) && x.T == SensorType.Temperature && x.V is > 5 and < 115).ToList();
        double? mbTemp = mbTemps.FirstOrDefault(x => x.N is "System" or "Motherboard" or "System 1")?.V
                         ?? mbTemps.FirstOrDefault(x => x.N.Contains("PCH") || x.N.Contains("Chipset"))?.V
                         ?? mbTemps.Select(x => x.V).Min();
        var mb = new JsonArray(mbTemps.Take(12).Select(x => (JsonNode)new JsonObject { ["name"] = Trunc(x.N, 40), ["temp"] = R(x.V, 0) }).ToArray());

        var fans = new JsonArray();
        foreach (var f in all.Where(x => x.T == SensorType.Fan && x.V is > 0 && x.V < 20000).Take(16))
            fans.Add(new JsonObject { ["name"] = Trunc(IsGpu(f.Hw) ? "GPU · " + f.N : f.N, 40), ["rpm"] = R(f.V, 0) });

        var mem = MemoryStatus();
        double? ramPct = mem?.dwMemoryLoad;

        Last = new HardwareSnapshot(cpuLoad, cpuTemp, cpuPower, cpuClock, gpuLoad, gpuTemp, gpuHot, gpuPower, gpuClock,
            vramUsed, vramTotal, ramPct, ssdMax, mbTemp, cpuThrottle, gpuThrottle, gpu?.Name);

        var result = new JsonObject
        {
            ["host"] = HostInfo(),
            ["summary"] = new JsonObject
            {
                ["cpu_load"] = R(cpuLoad), ["cpu_temp"] = R(cpuTemp), ["cpu_power"] = R(cpuPower), ["cpu_clock"] = R(cpuClock, 0),
                ["gpu_name"] = gpu?.Name, ["gpu_load"] = R(gpuLoad), ["gpu_temp"] = R(gpuTemp), ["gpu_hotspot"] = R(gpuHot),
                ["gpu_power"] = R(gpuPower), ["gpu_clock"] = R(gpuClock, 0),
                ["vram_used"] = R(vramUsed, 0), ["vram_total"] = R(vramTotal, 0),
                ["vram_pct"] = vramUsed is > 0 && vramTotal is > 0 ? R(vramUsed / vramTotal * 100) : null,
                ["ram_pct"] = ramPct, ["ssd_temp"] = R(ssdMax), ["mb_temp"] = R(mbTemp),
                ["cpu_throttle"] = (int)cpuThrottle, ["gpu_throttle"] = (int)gpuThrottle,
            },
            ["cpu"] = new JsonObject
            {
                ["name"] = cpuHw?.Name, ["cores"] = cores, ["distance_tjmax"] = R(distTj, 0),
                ["throttle"] = Throttling.Describe(cpuThrottle),
            },
            ["gpu"] = gpu is null ? null : new JsonObject
            {
                ["name"] = gpu.Name, ["load"] = R(gpuLoad), ["temp"] = R(gpuTemp), ["hotspot"] = R(gpuHot), ["mem_temp"] = R(gpuMemTemp),
                ["power"] = R(gpuPower), ["clock"] = R(gpuClock, 0), ["mem_clock"] = R(gpuMemClock, 0),
                ["vram_used"] = R(vramUsed, 0), ["vram_total"] = R(vramTotal, 0), ["fan_rpm"] = R(gpuFanRpm, 0), ["fan_pct"] = R(gpuFanPct, 0),
                ["throttle"] = Throttling.Describe(gpuThrottle),
            },
            ["storage"] = ssd,
            ["board"] = mb,
            ["fans"] = fans,
            ["memory"] = mem is null ? null : new JsonObject
            {
                ["total"] = mem.Value.ullTotalPhys, ["available"] = mem.Value.ullAvailPhys,
                ["commit_total"] = mem.Value.ullTotalPageFile, ["commit_available"] = mem.Value.ullAvailPageFile,
            },
            ["disks"] = Disks(),
        };
        var procs = TopProcesses(12);
        if (includeProcesses) result["processes"] = procs;
        if (includeSensors) result["sensors"] = SensorDump();
        return result;
    }

    private static void Walk(IHardware hw, List<S> all)
    {
        foreach (var s in hw.Sensors) all.Add(new S(hw, s));
        foreach (var sub in hw.SubHardware) Walk(sub, all);
    }

    private JsonArray SensorDump()
    {
        var arr = new JsonArray();
        void Add(IHardware hw, string? parent)
        {
            var sensors = new JsonArray();
            foreach (var s in hw.Sensors.OrderBy(s => s.SensorType).ThenBy(s => s.Index))
            {
                if (s.Value is not float v || float.IsNaN(v) || float.IsInfinity(v)) continue;
                sensors.Add(new JsonObject { ["n"] = Trunc(s.Name, 64), ["t"] = s.SensorType.ToString(), ["v"] = Math.Round(v, 2) });
            }
            if (sensors.Count > 0)
                arr.Add(new JsonObject { ["name"] = Trunc(parent is null ? hw.Name : $"{parent} › {hw.Name}", 128), ["type"] = hw.HardwareType.ToString(), ["sensors"] = sensors });
            foreach (var sub in hw.SubHardware) Add(sub, hw.Name);
        }
        foreach (var hw in _computer.Hardware) Add(hw, null);
        return arr;
    }

    private static JsonObject HostInfo() => new()
    {
        ["name"] = Environment.MachineName,
        ["os"] = RuntimeInformation.OSDescription,
        ["os_build"] = Environment.OSVersion.Version.Build,
        ["logical_cores"] = Environment.ProcessorCount,
        ["uptime_s"] = Environment.TickCount64 / 1000,
    };

    private static JsonArray Disks()
    {
        var arr = new JsonArray();
        foreach (var d in DriveInfo.GetDrives())
        {
            try
            {
                if (!d.IsReady || d.DriveType is not (DriveType.Fixed or DriveType.Removable)) continue;
                arr.Add(new JsonObject
                {
                    ["name"] = d.Name, ["label"] = Trunc(d.VolumeLabel, 64), ["fs"] = d.DriveFormat,
                    ["total"] = d.TotalSize, ["free"] = d.AvailableFreeSpace,
                });
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        return arr;
    }

    private JsonArray TopProcesses(int count)
    {
        var now = DateTime.UtcNow;
        var elapsed = (now - _prevSample).TotalMilliseconds * Environment.ProcessorCount;
        var current = new Dictionary<int, TimeSpan>();
        var rows = new List<(string name, int pid, double cpu, long mem)>();
        foreach (var p in Process.GetProcesses())
        {
            using (p)
            {
                try
                {
                    if (p.Id <= 4) continue;
                    var t = p.TotalProcessorTime;
                    current[p.Id] = t;
                    double cpu = 0;
                    if (_prevCpu.TryGetValue(p.Id, out var prev) && elapsed > 0)
                        cpu = Math.Clamp((t - prev).TotalMilliseconds / elapsed * 100.0, 0, 100);
                    rows.Add((p.ProcessName, p.Id, cpu, p.WorkingSet64));
                }
                catch { }
            }
        }
        _prevCpu.Clear();
        foreach (var kv in current) _prevCpu[kv.Key] = kv.Value;
        _prevSample = now;
        LastProcesses = rows;

        var arr = new JsonArray();
        foreach (var g in rows.GroupBy(r => r.name)
                              .Select(g => (name: g.Key, cpu: g.Sum(x => x.cpu), mem: g.Sum(x => x.mem), n: g.Count()))
                              .OrderByDescending(g => g.cpu).ThenByDescending(g => g.mem).Take(count))
            arr.Add(new JsonObject { ["name"] = Trunc(g.name, 64), ["cpu"] = Math.Round(g.cpu, 1), ["mem"] = g.mem, ["count"] = g.n });
        return arr;
    }

    internal static double? R(double? v, int digits = 1) => v is null || double.IsNaN(v.Value) ? null : Math.Round(v.Value, digits);
    internal static double? R(float? v, int digits = 1) => R((double?)v, digits);
    internal static string Trunc(string? s, int max) => s is null ? "" : s.Length <= max ? s : s[..max];

    [StructLayout(LayoutKind.Sequential)]
    internal struct MEMORYSTATUSEX
    {
        public uint dwLength, dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

    internal static MEMORYSTATUSEX? MemoryStatus()
    {
        var m = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        return GlobalMemoryStatusEx(ref m) ? m : null;
    }

    public void Dispose()
    {
        _perfLimit.Dispose();
        _computer.Close();
    }

    private sealed class UpdateVisitor : IVisitor
    {
        public void VisitComputer(IComputer computer) => computer.Traverse(this);
        public void VisitHardware(IHardware hardware) { hardware.Update(); foreach (var s in hardware.SubHardware) s.Accept(this); }
        public void VisitSensor(ISensor sensor) { }
        public void VisitParameter(IParameter parameter) { }
    }
}
