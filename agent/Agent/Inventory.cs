using System.Globalization;
using System.Management;
using System.Text.Json.Nodes;
using Microsoft.Win32;
using PcMonitor.Core;

namespace PcMonitorAgent;

/// <summary>
/// Inventaire : jeux installés (Steam, Epic, GOG, Battle.net, EA, Ubisoft, Riot…),
/// espace disque par bibliothèque, pilotes et configuration matérielle.
/// </summary>
public sealed class Inventory
{
    private readonly ILogger _log;
    private readonly LocalState _state;
    private readonly EventQueue _events;
    private volatile IReadOnlyList<InstalledGame> _games = Array.Empty<InstalledGame>();
    private readonly Dictionary<string, bool> _steamDownloading = new();
    private bool _steamPrimed;

    public IReadOnlyList<InstalledGame> Games => _games;
    public string? GpuDriverFriendly { get; private set; }

    public Inventory(ILogger log, LocalState state, EventQueue events)
    {
        _log = log; _state = state; _events = events;
    }

    // ------------------------------------------------------------ jeux

    public void ScanGames()
    {
        var list = new List<InstalledGame>();
        try { list.AddRange(SteamGames().Select(a => a.game)); } catch (Exception ex) { _log.LogDebug("Steam : {M}", ex.Message); }
        try { list.AddRange(EpicGames()); } catch (Exception ex) { _log.LogDebug("Epic : {M}", ex.Message); }
        try { list.AddRange(GogGames()); } catch (Exception ex) { _log.LogDebug("GOG : {M}", ex.Message); }
        try { list.AddRange(UninstallRegistryGames(list)); } catch (Exception ex) { _log.LogDebug("Registre : {M}", ex.Message); }

        // Taille des jeux sans taille connue : calculée en tâche de fond, au plus une fois par semaine.
        var refresh = _state.DirSizesAtUtc is null || DateTime.UtcNow - _state.DirSizesAtUtc > TimeSpan.FromDays(7);
        for (int i = 0; i < list.Count; i++)
        {
            var g = list[i];
            if (g.SizeBytes is > 0) continue;
            if (!refresh && _state.DirSizes.TryGetValue(g.InstallPath, out var cached)) { list[i] = g with { SizeBytes = cached }; continue; }
            var size = DirSize(g.InstallPath);
            if (size > 0) { _state.DirSizes[g.InstallPath] = size; list[i] = g with { SizeBytes = size }; }
        }
        if (refresh) { _state.DirSizesAtUtc = DateTime.UtcNow; _state.Save(); }

        _games = list.GroupBy(g => g.Key).Select(g => g.First()).ToList();
    }

    private static string? SteamRoot()
    {
        foreach (var key in new[] { @"SOFTWARE\WOW6432Node\Valve\Steam", @"SOFTWARE\Valve\Steam" })
        {
            using var k = Registry.LocalMachine.OpenSubKey(key);
            if (k?.GetValue("InstallPath") is string p && Directory.Exists(p)) return p;
        }
        return null;
    }

    private static IEnumerable<(InstalledGame game, SteamApp app)> SteamGames()
    {
        var root = SteamRoot();
        if (root is null) yield break;
        var vdf = Path.Combine(root, "steamapps", "libraryfolders.vdf");
        var libs = File.Exists(vdf) ? SteamLibrary.LibraryPaths(File.ReadAllText(vdf)).ToList() : new List<string>();
        if (!libs.Contains(root, StringComparer.OrdinalIgnoreCase)) libs.Insert(0, root);
        foreach (var lib in libs)
        {
            var dir = Path.Combine(lib, "steamapps");
            if (!Directory.Exists(dir)) continue;
            foreach (var acf in Directory.EnumerateFiles(dir, "appmanifest_*.acf"))
            {
                SteamApp? app;
                try { app = SteamLibrary.ParseManifest(File.ReadAllText(acf), lib); } catch { continue; }
                if (app is null || SteamLibrary.IsTool(app)) continue;
                yield return (new InstalledGame("steam:" + app.AppId, app.Name, "steam", app.FullPath, app.SizeOnDisk, app.LastPlayed, app.AppId), app);
            }
        }
    }

    private static IEnumerable<InstalledGame> EpicGames()
    {
        var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Epic", "EpicGamesLauncher", "Data", "Manifests");
        if (!Directory.Exists(dir)) yield break;
        foreach (var f in Directory.EnumerateFiles(dir, "*.item"))
        {
            EpicGame? g;
            try { g = EpicLibrary.ParseManifest(File.ReadAllText(f)); } catch { continue; }
            if (g is null) continue;
            yield return new InstalledGame("epic:" + g.AppName, g.DisplayName, "epic", g.InstallLocation, g.InstallSize);
        }
    }

    private static IEnumerable<InstalledGame> GogGames()
    {
        using var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\WOW6432Node\GOG.com\Games");
        if (k is null) yield break;
        foreach (var id in k.GetSubKeyNames())
        {
            using var g = k.OpenSubKey(id);
            if (g?.GetValue("gameName") is string name && g.GetValue("path") is string path)
                yield return new InstalledGame("gog:" + id, name, "gog", path);
        }
    }

    private static readonly (string publisher, string launcher)[] Publishers =
    {
        ("Blizzard Entertainment", "battlenet"), ("Electronic Arts", "ea"), ("Ubisoft", "ubisoft"),
        ("Riot Games", "riot"), ("Rockstar Games", "rockstar"), ("Bethesda Softworks", "bethesda"),
        ("Mojang", "minecraft"), ("Epic Games", "epic"), ("Activision", "battlenet"),
    };

    private static IEnumerable<InstalledGame> UninstallRegistryGames(List<InstalledGame> known)
    {
        var views = new[] { RegistryView.Registry64, RegistryView.Registry32 };
        var seen = new HashSet<string>(known.Select(g => g.InstallPath.TrimEnd('\\')), StringComparer.OrdinalIgnoreCase);
        foreach (var view in views)
        {
            using var hk = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view);
            using var un = hk.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall");
            if (un is null) continue;
            foreach (var sub in un.GetSubKeyNames())
            {
                using var k = un.OpenSubKey(sub);
                if (k is null) continue;
                var publisher = k.GetValue("Publisher") as string;
                var name = k.GetValue("DisplayName") as string;
                var loc = (k.GetValue("InstallLocation") as string)?.Trim('"');
                if (publisher is null || name is null || string.IsNullOrWhiteSpace(loc) || !Directory.Exists(loc)) continue;
                var match = Publishers.FirstOrDefault(p => publisher.StartsWith(p.publisher, StringComparison.OrdinalIgnoreCase));
                if (match.publisher is null) continue;
                if (name.Contains("Launcher", StringComparison.OrdinalIgnoreCase) || name.Contains("Battle.net", StringComparison.OrdinalIgnoreCase)
                    || name.Contains("EA app", StringComparison.OrdinalIgnoreCase) || name.Contains("Connect", StringComparison.OrdinalIgnoreCase)
                    || name.Contains("Redistributable", StringComparison.OrdinalIgnoreCase)) continue;
                if (!seen.Add(loc.TrimEnd('\\'))) continue;
                long? size = k.GetValue("EstimatedSize") is int kb && kb > 0 ? kb * 1024L : null;
                yield return new InstalledGame($"{match.launcher}:{sub.ToLowerInvariant()}", name, match.launcher, loc, size);
            }
        }
    }

    private static long DirSize(string dir)
    {
        try
        {
            if (!Directory.Exists(dir)) return 0;
            long total = 0;
            var opts = new System.IO.EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true, AttributesToSkip = FileAttributes.ReparsePoint };
            foreach (var f in new DirectoryInfo(dir).EnumerateFiles("*", opts)) total += f.Length;
            return total;
        }
        catch { return 0; }
    }

    /// <summary>Alerte « téléchargement terminé » pour Steam (toutes les ~60 s).</summary>
    public void CheckSteamDownloads()
    {
        try
        {
            foreach (var (game, app) in SteamGames())
            {
                bool downloading = app.Downloading || (app.StateFlags & 0x400) != 0 /* mise à jour en cours */;
                if (_steamDownloading.TryGetValue(app.AppId, out var was) && was && !downloading && app.FullyInstalled && _steamPrimed)
                    _events.Raise("download_complete", "info", $"Téléchargement terminé : {game.Name}",
                        $"{game.Name} est prêt à jouer ({FormatBytes(app.SizeOnDisk)}).");
                _steamDownloading[app.AppId] = downloading;
            }
            _steamPrimed = true;
        }
        catch (Exception ex) { _log.LogDebug("Suivi Steam : {M}", ex.Message); }
    }

    private static string FormatBytes(long? b) => b is null ? "?" : b >= 1L << 30 ? $"{b / (double)(1L << 30):F1} Go" : $"{b / (double)(1L << 20):F0} Mo";

    // ------------------------------------------------------------ inventaire complet

    public JsonObject Build()
    {
        var games = _games;
        var now = DateTimeOffset.UtcNow;
        var cleanup = CleanupAdvisor.Suggest(games, now, _state.LastPlayed).OrderByDescending(g => g.SizeBytes).Take(15).ToList();

        var gamesJson = new JsonArray(games.OrderBy(g => g.Name).Take(500).Select(g =>
        {
            DateTimeOffset? last = g.LastPlayed;
            if (_state.LastPlayed.TryGetValue(g.Key, out var o) && (last is null || o > last)) last = o;
            return (JsonNode)new JsonObject
            {
                ["key"] = g.Key, ["name"] = Collector.Trunc(g.Name, 120), ["launcher"] = g.Launcher, ["appid"] = g.AppId,
                ["path"] = Collector.Trunc(g.InstallPath, 260), ["drive"] = SafeRoot(g.InstallPath),
                ["size"] = g.SizeBytes, ["last_played"] = last?.ToString("O"),
            };
        }).ToArray());

        var libraries = new JsonArray(games.GroupBy(g => (g.Launcher, drive: SafeRoot(g.InstallPath)))
            .Select(gr => (JsonNode)new JsonObject
            {
                ["launcher"] = gr.Key.Launcher, ["drive"] = gr.Key.drive, ["games"] = gr.Count(),
                ["size"] = gr.Sum(x => x.SizeBytes ?? 0),
            }).ToArray());

        var drivers = Drivers();
        return new JsonObject
        {
            ["v"] = 2,
            ["agent_version"] = Program.Version,
            ["remote_actions"] = Program.Config?.AllowRemoteActions ?? false,
            ["driver_updates"] = Program.Config?.AllowDriverUpdates ?? false,
            ["presentmon"] = FrameMonitor.PresentMonPath() is not null,
            ["hardware"] = Hardware(),
            ["drivers"] = drivers,
            ["games"] = gamesJson,
            ["libraries"] = libraries,
            ["cleanup"] = new JsonArray(cleanup.Select(g => (JsonNode)new JsonObject
            {
                ["key"] = g.Key, ["name"] = g.Name, ["launcher"] = g.Launcher, ["size"] = g.SizeBytes, ["last_played"] = g.LastPlayed?.ToString("O"),
            }).ToArray()),
        };
    }

    private static string? SafeRoot(string p) { try { return Path.GetPathRoot(p); } catch { return null; } }

    // ------------------------------------------------------------ WMI

    private static IEnumerable<ManagementBaseObject> Wmi(string query, string scope = @"root\cimv2")
    {
        using var s = new ManagementObjectSearcher(scope, query);
        using var r = s.Get();
        foreach (var o in r) yield return o;
    }

    private static string? Str(ManagementBaseObject o, string p) { try { return o[p]?.ToString()?.Trim(); } catch { return null; } }

    private static string? WmiDate(string? s) =>
        s is { Length: >= 8 } && DateTime.TryParseExact(s[..8], "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)
            ? d.ToString("yyyy-MM-dd") : null;

    private JsonArray Drivers()
    {
        var arr = new JsonArray();
        try
        {
            var seen = new HashSet<string>();
            foreach (var o in Wmi("SELECT DeviceName, DeviceClass, DriverVersion, DriverDate, DriverProviderName, Manufacturer FROM Win32_PnPSignedDriver WHERE DeviceClass='DISPLAY' OR DeviceClass='MEDIA' OR DeviceClass='SYSTEM' OR DeviceClass='NET'"))
            {
                var name = Str(o, "DeviceName"); var cls = Str(o, "DeviceClass"); var ver = Str(o, "DriverVersion");
                var maker = Str(o, "Manufacturer") ?? ""; var provider = Str(o, "DriverProviderName") ?? "";
                if (name is null || ver is null) continue;
                string? kind = cls switch
                {
                    "DISPLAY" when !name.Contains("Basic", StringComparison.OrdinalIgnoreCase) => "gpu",
                    "MEDIA" when name.Contains("Audio", StringComparison.OrdinalIgnoreCase) && !name.Contains("Virtual", StringComparison.OrdinalIgnoreCase) => "audio",
                    "SYSTEM" when (maker.Contains("AMD") || maker.Contains("Advanced Micro") || maker.Contains("Intel"))
                                  && (name.Contains("Chipset") || name.Contains("SMBus") || name.Contains("PSP") || name.Contains("GPIO")
                                      || name.Contains("Management Engine") || name.Contains("Serial IO") || name.Contains("PPM")) => "chipset",
                    "NET" when (name.Contains("Ethernet") || name.Contains("Wi-Fi") || name.Contains("Wireless") || name.Contains("WLAN"))
                               && !name.Contains("Virtual") && !name.Contains("Miniport") => "network",
                    _ => null,
                };
                if (kind is null || !seen.Add(kind + name)) continue;
                string? friendly = null;
                if (kind == "gpu" && (provider.Contains("NVIDIA") || name.Contains("NVIDIA")))
                {
                    friendly = DriverVersions.NvidiaFriendly(ver);
                    GpuDriverFriendly = friendly is null ? ver : "NVIDIA " + friendly;
                }
                else if (kind == "gpu" && GpuDriverFriendly is null) GpuDriverFriendly = $"{provider} {ver}".Trim();

                arr.Add(new JsonObject
                {
                    ["kind"] = kind, ["name"] = Collector.Trunc(name, 120), ["provider"] = Collector.Trunc(provider, 60),
                    ["version"] = ver, ["friendly"] = friendly, ["date"] = WmiDate(Str(o, "DriverDate")),
                });
            }
        }
        catch (Exception ex) { _log.LogDebug("Pilotes : {M}", ex.Message); }
        return arr;
    }

    private JsonObject Hardware()
    {
        var hw = new JsonObject();
        try
        {
            foreach (var o in Wmi("SELECT Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed FROM Win32_Processor"))
            {
                hw["cpu"] = Str(o, "Name"); hw["cores"] = Str(o, "NumberOfCores"); hw["threads"] = Str(o, "NumberOfLogicalProcessors");
                hw["cpu_max_mhz"] = Str(o, "MaxClockSpeed");
                break;
            }
            hw["gpus"] = new JsonArray(Wmi("SELECT Name, CurrentHorizontalResolution, CurrentVerticalResolution, CurrentRefreshRate FROM Win32_VideoController")
                .Select(o => (JsonNode)new JsonObject
                {
                    ["name"] = Str(o, "Name"),
                    ["resolution"] = Str(o, "CurrentHorizontalResolution") is string w && w.Length > 0 ? $"{w}×{Str(o, "CurrentVerticalResolution")}" : null,
                    ["refresh"] = Str(o, "CurrentRefreshRate"),
                }).ToArray());
            long ram = 0; string? speed = null; int sticks = 0;
            foreach (var o in Wmi("SELECT Capacity, ConfiguredClockSpeed, Speed FROM Win32_PhysicalMemory"))
            {
                if (long.TryParse(Str(o, "Capacity"), out var c)) ram += c;
                speed ??= Str(o, "ConfiguredClockSpeed") ?? Str(o, "Speed");
                sticks++;
            }
            hw["ram_bytes"] = ram; hw["ram_mts"] = speed; hw["ram_sticks"] = sticks;
            foreach (var o in Wmi("SELECT Manufacturer, Product FROM Win32_BaseBoard")) { hw["board"] = $"{Str(o, "Manufacturer")} {Str(o, "Product")}".Trim(); break; }
            foreach (var o in Wmi("SELECT SMBIOSBIOSVersion, ReleaseDate FROM Win32_BIOS")) { hw["bios"] = Str(o, "SMBIOSBIOSVersion"); hw["bios_date"] = WmiDate(Str(o, "ReleaseDate")); break; }
            foreach (var o in Wmi("SELECT Caption, BuildNumber, Version FROM Win32_OperatingSystem")) { hw["os"] = Str(o, "Caption"); hw["os_build"] = Str(o, "BuildNumber"); break; }
            try
            {
                hw["disks"] = new JsonArray(Wmi("SELECT FriendlyName, MediaType, BusType, Size FROM MSFT_PhysicalDisk", @"root\Microsoft\Windows\Storage")
                    .Select(o => (JsonNode)new JsonObject
                    {
                        ["name"] = Str(o, "FriendlyName"),
                        ["type"] = Str(o, "MediaType") switch { "4" => "SSD", "3" => "HDD", _ => null },
                        ["bus"] = Str(o, "BusType") switch { "17" => "NVMe", "11" => "SATA", "7" => "USB", _ => null },
                        ["size"] = long.TryParse(Str(o, "Size"), out var sz) ? sz : null,
                    }).ToArray());
            }
            catch { }
        }
        catch (Exception ex) { _log.LogDebug("Matériel : {M}", ex.Message); }
        return hw;
    }
}
