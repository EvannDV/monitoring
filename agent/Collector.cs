using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using LibreHardwareMonitor.Hardware;

namespace PcMonitorAgent;

/// <summary>Collecte des capteurs via LibreHardwareMonitor + infos système Windows.</summary>
public sealed class Collector : IDisposable
{
    public const string Version = "1.0.0";

    private readonly Computer _computer;
    private readonly bool _sendProcesses;
    private readonly Dictionary<int, TimeSpan> _prevCpu = new();
    private DateTime _prevSample = DateTime.MinValue;

    public Collector(bool sendProcesses)
    {
        _sendProcesses = sendProcesses;
        _computer = new Computer
        {
            IsCpuEnabled = true,
            IsGpuEnabled = true,
            IsMemoryEnabled = true,
            IsMotherboardEnabled = true,
            IsControllerEnabled = true,
            IsStorageEnabled = true,
            IsNetworkEnabled = true,
            IsPsuEnabled = true,
            IsBatteryEnabled = true,
        };
        _computer.Open();
    }

    public JsonObject Collect()
    {
        _computer.Accept(new UpdateVisitor());

        var hardware = new JsonArray();
        var all = new List<(IHardware hw, ISensor s)>();
        foreach (var hw in _computer.Hardware)
        {
            AddHardware(hardware, hw, null, all);
        }

        var payload = new JsonObject
        {
            ["v"] = 1,
            ["agent_version"] = Version,
            ["collected_at"] = DateTime.UtcNow.ToString("O"),
            ["host"] = HostInfo(),
            ["summary"] = Summary(all),
            ["memory"] = MemoryInfo(),
            ["disks"] = Disks(),
            ["hardware"] = hardware,
        };
        if (_sendProcesses) payload["processes"] = TopProcesses(10);
        return payload;
    }

    // ------------------------------------------------------------------ capteurs

    private static void AddHardware(JsonArray target, IHardware hw, string? parent, List<(IHardware, ISensor)> all)
    {
        var sensors = new JsonArray();
        foreach (var s in hw.Sensors.OrderBy(s => s.SensorType).ThenBy(s => s.Index))
        {
            all.Add((hw, s));
            if (s.Value is not float v || float.IsNaN(v) || float.IsInfinity(v)) continue;
            sensors.Add(new JsonObject
            {
                ["n"] = Trunc(s.Name, 64),
                ["t"] = s.SensorType.ToString(),
                ["v"] = Math.Round(v, 2),
            });
        }
        if (sensors.Count > 0)
        {
            target.Add(new JsonObject
            {
                ["name"] = Trunc(parent is null ? hw.Name : $"{parent} › {hw.Name}", 128),
                ["type"] = hw.HardwareType.ToString(),
                ["sensors"] = sensors,
            });
        }
        foreach (var sub in hw.SubHardware) AddHardware(target, sub, hw.Name, all);
    }

    private static JsonObject Summary(List<(IHardware hw, ISensor s)> all)
    {
        static bool IsCpu(IHardware h) => h.HardwareType == HardwareType.Cpu;
        static bool IsGpu(IHardware h) => h.HardwareType is HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel;

        float? Find(Func<IHardware, bool> hwFilter, SensorType type, params string[] names)
        {
            foreach (var name in names)
            {
                var hit = all.FirstOrDefault(x => hwFilter(x.hw) && x.s.SensorType == type
                                                  && string.Equals(x.s.Name, name, StringComparison.OrdinalIgnoreCase)
                                                  && x.s.Value.HasValue);
                if (hit.s is not null) return hit.s.Value;
            }
            return null;
        }
        float? Max(Func<IHardware, bool> hwFilter, SensorType type) =>
            all.Where(x => hwFilter(x.hw) && x.s.SensorType == type && x.s.Value is > 0 and < 150)
               .Select(x => x.s.Value).DefaultIfEmpty(null).Max();
        float? Sum(Func<IHardware, bool> hwFilter, SensorType type, string name) =>
            all.Where(x => hwFilter(x.hw) && x.s.SensorType == type && x.s.Name == name && x.s.Value.HasValue)
               .Select(x => x.s.Value!.Value).DefaultIfEmpty(0f).Sum();

        // GPU dédiée en priorité (NVIDIA/AMD), sinon iGPU Intel.
        var gpu = all.Select(x => x.hw).Where(IsGpu)
                     .OrderBy(h => h.HardwareType == HardwareType.GpuIntel ? 1 : 0).FirstOrDefault();
        bool IsMainGpu(IHardware h) => gpu is not null && h == gpu;

        var mem = MemoryStatus();
        return new JsonObject
        {
            ["cpu_load"] = R(Find(IsCpu, SensorType.Load, "CPU Total")),
            ["cpu_temp"] = R(Find(IsCpu, SensorType.Temperature, "Core (Tctl/Tdie)", "CPU Package", "Package", "Core Average", "Core Max")
                             ?? Max(IsCpu, SensorType.Temperature)),
            ["cpu_power"] = R(Find(IsCpu, SensorType.Power, "Package", "CPU Package")),
            ["gpu_name"] = gpu?.Name,
            ["gpu_load"] = R(Find(IsMainGpu, SensorType.Load, "GPU Core", "D3D 3D")),
            ["gpu_temp"] = R(Find(IsMainGpu, SensorType.Temperature, "GPU Core", "GPU Hot Spot") ?? Max(IsMainGpu, SensorType.Temperature)),
            ["gpu_power"] = R(Find(IsMainGpu, SensorType.Power, "GPU Package", "GPU Power", "GPU Core")),
            ["ram_pct"] = mem.HasValue ? (double)mem.Value.dwMemoryLoad : null,
            ["net_up"] = R(Sum(h => h.HardwareType == HardwareType.Network, SensorType.Throughput, "Upload Speed")),
            ["net_down"] = R(Sum(h => h.HardwareType == HardwareType.Network, SensorType.Throughput, "Download Speed")),
        };
    }

    // ------------------------------------------------------------------ système

    private static JsonObject HostInfo() => new()
    {
        ["name"] = Environment.MachineName,
        ["os"] = RuntimeInformation.OSDescription,
        ["os_build"] = Environment.OSVersion.Version.Build,
        ["arch"] = RuntimeInformation.OSArchitecture.ToString(),
        ["logical_cores"] = Environment.ProcessorCount,
        ["uptime_s"] = Environment.TickCount64 / 1000,
    };

    private static JsonObject? MemoryInfo()
    {
        var m = MemoryStatus();
        if (m is null) return null;
        var v = m.Value;
        return new JsonObject
        {
            ["total"] = v.ullTotalPhys,
            ["available"] = v.ullAvailPhys,
            ["commit_total"] = v.ullTotalPageFile,
            ["commit_available"] = v.ullAvailPageFile,
        };
    }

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
                    ["name"] = d.Name,
                    ["label"] = Trunc(d.VolumeLabel, 64),
                    ["fs"] = d.DriveFormat,
                    ["total"] = d.TotalSize,
                    ["free"] = d.AvailableFreeSpace,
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
        var rows = new List<(string name, double cpu, long mem)>();

        foreach (var p in Process.GetProcesses())
        {
            using (p)
            {
                try
                {
                    if (p.Id == 0) continue;
                    var cpuTime = p.TotalProcessorTime;
                    current[p.Id] = cpuTime;
                    double cpu = 0;
                    if (_prevCpu.TryGetValue(p.Id, out var prev) && elapsed > 0)
                        cpu = Math.Clamp((cpuTime - prev).TotalMilliseconds / elapsed * 100.0, 0, 100);
                    rows.Add((p.ProcessName, cpu, p.WorkingSet64));
                }
                catch { /* processus protégé ou terminé */ }
            }
        }

        _prevCpu.Clear();
        foreach (var kv in current) _prevCpu[kv.Key] = kv.Value;
        _prevSample = now;

        // Regroupe par nom (ex. plusieurs chrome.exe).
        var arr = new JsonArray();
        foreach (var g in rows.GroupBy(r => r.name)
                              .Select(g => (name: g.Key, cpu: g.Sum(x => x.cpu), mem: g.Sum(x => x.mem), n: g.Count()))
                              .OrderByDescending(g => g.cpu).ThenByDescending(g => g.mem).Take(count))
        {
            arr.Add(new JsonObject
            {
                ["name"] = Trunc(g.name, 64),
                ["cpu"] = Math.Round(g.cpu, 1),
                ["mem"] = g.mem,
                ["count"] = g.n,
            });
        }
        return arr;
    }

    // ------------------------------------------------------------------ utilitaires

    private static double? R(float? v) => v is null || float.IsNaN(v.Value) ? null : Math.Round(v.Value, 2);
    private static string Trunc(string? s, int max) => s is null ? "" : s.Length <= max ? s : s[..max];

    [StructLayout(LayoutKind.Sequential)]
    private struct MEMORYSTATUSEX
    {
        public uint dwLength, dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile,
                     ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

    private static MEMORYSTATUSEX? MemoryStatus()
    {
        var m = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        return GlobalMemoryStatusEx(ref m) ? m : null;
    }

    public void Dispose() => _computer.Close();

    private sealed class UpdateVisitor : IVisitor
    {
        public void VisitComputer(IComputer computer) => computer.Traverse(this);
        public void VisitHardware(IHardware hardware)
        {
            hardware.Update();
            foreach (var sub in hardware.SubHardware) sub.Accept(this);
        }
        public void VisitSensor(ISensor sensor) { }
        public void VisitParameter(IParameter parameter) { }
    }
}
