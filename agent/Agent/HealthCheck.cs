using System.Globalization;
using System.Management;
using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>
/// Bilan de santé pour le certificat de revente : identité du PC, Windows, santé des disques (compteurs
/// de fiabilité Windows), usure de la batterie, températures au repos et pendant un test de charge, benchmark.
/// Lecture seule (à part le fichier temporaire du test disque) ; aucune donnée personnelle (fichiers, comptes).
/// </summary>
public static class HealthCheck
{
    public static JsonObject Run(Func<HardwareSnapshot> sensors, CancellationToken ct)
    {
        var idle = sensors();
        var report = new JsonObject
        {
            ["version"] = 1,
            ["agent_version"] = Program.Version,
            ["at"] = DateTimeOffset.UtcNow.ToString("O"),
            ["system"] = SystemInfo(),
            ["disks"] = Disks(),
            ["battery"] = Battery(),
        };

        // Test de charge : benchmark pendant que l'on relève les températures chaque seconde.
        double? maxCpu = null, maxGpu = null;
        bool cpuThrottle = false;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var sampler = Task.Run(async () =>
        {
            while (!stop.IsCancellationRequested)
            {
                var s = sensors();
                if (s.CpuTemp is double c) maxCpu = Math.Max(maxCpu ?? c, c);
                if (s.GpuTemp is double g) maxGpu = Math.Max(maxGpu ?? g, g);
                if (s.CpuThrottle.HasFlag(PcMonitor.Core.ThrottleReason.Thermal)) cpuThrottle = true;
                try { await Task.Delay(1000, stop.Token); } catch { break; }
            }
        });
        JsonObject? bench = null;
        try { bench = BenchmarkRunner.Run(ct); } catch { /* le reste du bilan reste valable */ }
        stop.Cancel();
        try { sampler.Wait(3000); } catch { }

        report["temps"] = new JsonObject
        {
            ["idle_cpu"] = Round(idle.CpuTemp),
            ["idle_gpu"] = Round(idle.GpuTemp),
            ["load_cpu_max"] = Round(maxCpu),
            ["load_gpu_max"] = Round(maxGpu),
            ["cpu_thermal_throttle"] = cpuThrottle,
        };
        if (bench is not null)
        {
            bench.Remove("details");
            report["benchmark"] = bench;
        }
        return report;
    }

    private static double? Round(double? v) => v is double d ? Math.Round(d, 1) : null;

    // ------------------------------------------------------------ identité, Windows

    private static JsonObject SystemInfo()
    {
        var o = new JsonObject();
        Try(() =>
        {
            foreach (var x in Wmi("SELECT Manufacturer, Model, PCSystemType FROM Win32_ComputerSystem"))
            {
                o["manufacturer"] = Str(x, "Manufacturer"); o["model"] = Str(x, "Model");
                o["laptop"] = Str(x, "PCSystemType") == "2";   // 2 = mobile
                break;
            }
        });
        Try(() =>
        {
            foreach (var x in Wmi("SELECT ChassisTypes FROM Win32_SystemEnclosure"))
            {
                if (x["ChassisTypes"] is ushort[] types && types.Any(t => t is 8 or 9 or 10 or 14 or 30 or 31 or 32)) o["laptop"] = true;
                break;
            }
        });
        Try(() =>
        {
            foreach (var x in Wmi("SELECT SerialNumber FROM Win32_BIOS"))
            {
                var sn = Str(x, "SerialNumber");
                // Numéros génériques des PC montés : sans intérêt pour la garantie.
                if (!string.IsNullOrWhiteSpace(sn) && !sn.Contains("O.E.M", StringComparison.OrdinalIgnoreCase)
                    && !sn.Contains("Default", StringComparison.OrdinalIgnoreCase) && !sn.Contains("To be filled", StringComparison.OrdinalIgnoreCase))
                    o["serial"] = sn.Length > 40 ? sn[..40] : sn;
                break;
            }
        });
        Try(() =>
        {
            foreach (var x in Wmi("SELECT Caption, InstallDate FROM Win32_OperatingSystem"))
            {
                o["windows"] = Str(x, "Caption")?.Replace("Microsoft ", "");
                o["windows_installed"] = WmiDate(Str(x, "InstallDate"));
                break;
            }
        });
        Try(() =>
        {
            // Licence Windows activée (LicenseStatus = 1).
            const string windowsApp = "55c92734-d682-4d71-983e-d6ec3f16059f";
            bool? activated = null;
            foreach (var x in Wmi($"SELECT LicenseStatus FROM SoftwareLicensingProduct WHERE ApplicationID = '{windowsApp}' AND PartialProductKey IS NOT NULL"))
            {
                activated = (activated ?? false) || Str(x, "LicenseStatus") == "1";
            }
            o["windows_activated"] = activated;
        });
        return o;
    }

    // ------------------------------------------------------------ disques

    private static JsonArray Disks()
    {
        var arr = new JsonArray();
        Try(() =>
        {
            const string scope = @"root\Microsoft\Windows\Storage";
            foreach (var d in Wmi("SELECT ObjectId, DeviceId, FriendlyName, MediaType, BusType, Size, HealthStatus FROM MSFT_PhysicalDisk", scope))
            {
                var bus = Str(d, "BusType") switch { "17" => "NVMe", "11" => "SATA", "7" => "USB", "8" => "RAID", _ => null };
                if (bus == "USB") continue;   // clés et disques externes : pas vendus avec le PC
                var disk = new JsonObject
                {
                    ["name"] = Str(d, "FriendlyName"),
                    ["type"] = Str(d, "MediaType") switch { "4" => "SSD", "3" => "HDD", _ => null },
                    ["bus"] = bus,
                    ["size"] = long.TryParse(Str(d, "Size"), out var sz) ? sz : null,
                    ["health"] = Str(d, "HealthStatus") switch { "0" => "ok", "1" => "warning", "2" => "unhealthy", _ => null },
                };
                Try(() =>
                {
                    var id = Str(d, "ObjectId")?.Replace("\\", "\\\\").Replace("\"", "\\\"");
                    if (id is null) return;
                    using var s = new ManagementObjectSearcher(scope,
                        $"ASSOCIATORS OF {{MSFT_PhysicalDisk.ObjectId=\"{id}\"}} WHERE AssocClass = MSFT_PhysicalDiskToStorageReliabilityCounter");
                    foreach (var r in s.Get())
                    {
                        disk["wear_pct"] = Num(r, "Wear");                       // 0 = neuf, 100 = durée de vie atteinte
                        disk["power_on_hours"] = Num(r, "PowerOnHours");
                        disk["temp"] = Num(r, "Temperature");
                        disk["temp_max"] = Num(r, "TemperatureMax");
                        disk["read_errors"] = Num(r, "ReadErrorsUncorrected");
                        disk["write_errors"] = Num(r, "WriteErrorsUncorrected");
                        break;
                    }
                });
                arr.Add(disk);
            }
        });
        return arr;
    }

    // ------------------------------------------------------------ batterie (portables)

    private static JsonObject? Battery()
    {
        JsonObject? b = null;
        Try(() =>
        {
            double? design = null, full = null, cycles = null;
            foreach (var x in Wmi("SELECT DesignedCapacity FROM BatteryStaticData", @"root\wmi")) { design = Num(x, "DesignedCapacity"); break; }
            foreach (var x in Wmi("SELECT FullChargedCapacity FROM BatteryFullChargedCapacity", @"root\wmi")) { full = Num(x, "FullChargedCapacity"); break; }
            Try(() => { foreach (var x in Wmi("SELECT CycleCount FROM BatteryCycleCount", @"root\wmi")) { cycles = Num(x, "CycleCount"); break; } });
            if (design is > 0 && full is > 0)
            {
                b = new JsonObject
                {
                    ["design_mwh"] = design,
                    ["full_mwh"] = full,
                    ["wear_pct"] = Math.Round(Math.Clamp(100 - full.Value / design.Value * 100, 0, 100), 1),
                    ["cycles"] = cycles is > 0 ? cycles : null,
                };
            }
        });
        return b;
    }

    // ------------------------------------------------------------ WMI

    private static IEnumerable<ManagementBaseObject> Wmi(string query, string scope = @"root\cimv2")
    {
        using var s = new ManagementObjectSearcher(scope, query);
        using var r = s.Get();
        foreach (var o in r) yield return o;
    }

    private static string? Str(ManagementBaseObject o, string p) { try { return o[p]?.ToString()?.Trim(); } catch { return null; } }

    private static double? Num(ManagementBaseObject o, string p) =>
        double.TryParse(Str(o, p), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : null;

    private static string? WmiDate(string? s) =>
        s is { Length: >= 8 } && DateTime.TryParseExact(s[..8], "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)
            ? d.ToString("yyyy-MM-dd") : null;

    private static void Try(Action a) { try { a(); } catch { /* information absente sur ce PC */ } }
}
