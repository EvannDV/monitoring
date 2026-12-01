using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace PcMonitorAgent;

/// <summary>
/// Boost : le PC se consacre au jeu. Tout ce qui est modifié est noté puis restauré à l'arrêt
/// (fin de partie, bouton, 4 h sans jeu, arrêt du service).
///  1. Jeu : priorité haute + bridage d'énergie Windows (EcoQoS) désactivé.
///  2. Toutes les autres applis de la session : priorité basse + mode éco (cœurs efficaces sur CPU hybride)
///     + mémoire de travail libérée.
///  3. Applis de synchro / mise à jour mises en pause (OneDrive, Dropbox, Teams, Adobe…).
///  4. Services de fond en pause : indexation, Windows Update, optimisation de distribution, BITS, SysMain.
///  5. Plan d'alimentation « Performances ultimes » (sinon « Performances élevées »).
///  6. Cache mémoire vidé une fois la mémoire des applis libérée.
/// Jamais touchés : processus système, son, vocal (Discord…), streaming, overlays, anti-triches.
/// </summary>
public sealed partial class BoostEngine : IDisposable
{
    private const string UltimateTemplate = "e9a42b02-d5df-448d-aa00-03f14749eb61";
    private const string HighPerformance = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

    private static readonly string[] Services = { "WSearch", "wuauserv", "UsoSvc", "DoSvc", "BITS", "SysMain" };

    private static readonly string[] PauseApps =
    {
        "OneDrive", "Dropbox", "GoogleDriveFS", "iCloudDrive", "iCloudServices", "MEGAsync", "pCloud", "Box",
        "Teams", "ms-teams", "AdobeARM", "AdobeCollabSync", "CCXProcess", "CCLibrary", "AdobeIPCBroker",
        "msedgewebview2_update", "GoogleUpdate", "MicrosoftEdgeUpdate", "OfficeClickToRun",
    };

    /// <summary>Jamais ralentis ni vidés : le jeu en dépend ou l'utilisateur les entend / les voit.</summary>
    private static readonly HashSet<string> Keep = new(StringComparer.OrdinalIgnoreCase)
    {
        "discord", "discordptb", "discordcanary", "ts3client_win64", "teamspeak", "mumble", "voicemeeter", "voicemeeterpro",
        "voicemeeter8", "voicemeeter8x64", "obs64", "obs32", "streamlabs obs", "streamlabs", "nvcontainer", "nvidia share",
        "nvidia overlay", "nvsphelper64", "rtss", "rtsshooksloader64", "msiafterburner", "steamwebhelper", "gameoverlayui",
        "textinputhost", "shellexperiencehost", "startmenuexperiencehost", "lockapp", "applicationframehost",
        "securityhealthsystray", "pcmonitoragent", "presentmon", "vgtray", "faceitclient", "easyanticheat_eos",
    };

    private sealed record Tweaked(string Name, uint OldPriority);

    private readonly ILogger _log;
    private readonly LocalState _state;
    private readonly object _lock = new();
    private readonly Dictionary<int, Tweaked> _lowered = new();
    private readonly List<int> _suspended = new();
    private readonly List<string> _suspendedNames = new();
    private readonly List<string> _stoppedServices = new();
    private string? _previousScheme;
    private int? _gamePid;
    private uint _gameOldPriority;
    private string? _gameDir;

    public bool Active { get; private set; }
    public DateTime? Since { get; private set; }
    public JsonObject? Report { get; private set; }

    public BoostEngine(ILogger log, LocalState state) { _log = log; _state = state; }

    [GeneratedRegex(@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")]
    private static partial Regex GuidRe();

    // ------------------------------------------------------------------ démarrage

    public void Start(Policy p, int? gamePid)
    {
        lock (_lock)
        {
            if (Active) { MaintainLocked(gamePid); return; }
            Active = true;
            Since = DateTime.UtcNow;
            var sw = Stopwatch.StartNew();
            var before = Collector.MemoryStatus();
            var actions = new List<string>();

            // 1. Alimentation
            var plan = SetPowerPlan();
            if (plan is not null) actions.Add($"Plan « {plan} »");

            // 2. Services de fond (jamais pendant l'installation d'une mise à jour Windows)
            bool installing = ServiceRunning("TrustedInstaller");
            foreach (var svc in Services)
            {
                if (installing && svc is "wuauserv" or "UsoSvc" or "BITS") continue;
                if (!ServiceRunning(svc)) continue;
                ProcessUtil.Run("sc", $"stop {svc}", 8000);
                if (!ServiceRunning(svc)) _stoppedServices.Add(svc);
            }
            if (_stoppedServices.Count > 0) actions.Add($"{_stoppedServices.Count} service(s) de fond en pause");

            // 3. Applis de synchro / mise à jour
            foreach (var name in p.Suspend.Select(Norm).Concat(PauseApps).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (!Allowed(name)) continue;
                foreach (var proc in Process.GetProcessesByName(name))
                {
                    using (proc)
                    {
                        if (proc.Id == gamePid) continue;
                        if (ProcessUtil.Suspend(proc.Id))
                        {
                            _suspended.Add(proc.Id);
                            if (!_suspendedNames.Contains(proc.ProcessName)) _suspendedNames.Add(proc.ProcessName);
                        }
                    }
                }
            }
            if (_suspendedNames.Count > 0) actions.Add("En pause : " + string.Join(", ", _suspendedNames));

            // 4. Jeu en priorité, tout le reste ralenti et vidé
            MaintainLocked(gamePid);
            int trimmed = 0;
            foreach (var pid in _lowered.Keys.ToList())
                if (ProcTweaks.TrimWorkingSet(pid)) trimmed++;

            // 5. Cache mémoire : la mémoire libérée par les applis part du cache, on le vide.
            MemoryTools.PurgeStandbyList();
            var after = Collector.MemoryStatus();

            double freedMb = before is { } b && after is { } a && a.ullAvailPhys > b.ullAvailPhys
                ? (a.ullAvailPhys - b.ullAvailPhys) / 1048576.0 : 0;
            actions.Insert(0, $"{_lowered.Count} applis passées en arrière-plan, mémoire de {trimmed} libérée");
            if (_gamePid is not null) actions.Insert(0, "Jeu en priorité haute, sans bridage Windows");

            Report = new JsonObject
            {
                ["at"] = DateTime.UtcNow.ToString("O"),
                ["ram_before_pct"] = before?.dwMemoryLoad,
                ["ram_after_pct"] = after?.dwMemoryLoad,
                ["ram_freed_mb"] = Math.Round(freedMb),
                ["ram_total_mb"] = before is { } t ? Math.Round(t.ullTotalPhys / 1048576.0) : null,
                ["lowered"] = _lowered.Count,
                ["trimmed"] = trimmed,
                ["suspended"] = new JsonArray(_suspendedNames.Select(n => (JsonNode)n).ToArray()),
                ["services"] = new JsonArray(_stoppedServices.Select(n => (JsonNode)n).ToArray()),
                ["power_plan"] = plan,
                ["game_prioritized"] = _gamePid is not null,
                ["actions"] = new JsonArray(actions.Select(x => (JsonNode)x).ToArray()),
                ["duration_ms"] = sw.ElapsedMilliseconds,
            };
            _log.LogInformation("Boost activé : {A}", string.Join(" ; ", actions));
        }
    }

    /// <summary>Appelé toutes les ~20 s : jeu (nouveau ou relancé) en priorité, nouvelles applis ralenties.</summary>
    public void Maintain(int? gamePid)
    {
        lock (_lock) if (Active) MaintainLocked(gamePid);
    }

    private void MaintainLocked(int? gamePid)
    {
        if (gamePid is int gp && gp != _gamePid)
        {
            RestoreGame();
            if (ProcTweaks.GetPriority(gp) is uint old)
            {
                _gameOldPriority = old;
                ProcTweaks.SetPriority(gp, ProcTweaks.HIGH);
                ProcTweaks.SetEcoQoS(gp, ProcTweaks.EcoMode.ForceOff);
                _gamePid = gp;
                _gameDir = Path.GetDirectoryName(ProcessUtil.ImagePath(gp) ?? "");
                _lowered.Remove(gp);
            }
        }

        foreach (var proc in Process.GetProcesses())
        {
            using (proc)
            {
                int pid = proc.Id;
                if (pid <= 4 || pid == _gamePid || pid == Environment.ProcessId || _lowered.ContainsKey(pid) || _suspended.Contains(pid)) continue;
                string name;
                try { name = proc.ProcessName; } catch { continue; }
                if (GameMode.Protected.Contains(name) || Keep.Contains(name)) continue;
                if (!ProcTweaks.InUserSession(pid)) continue;           // services Windows : jamais
                if (_gameDir is { Length: > 3 } && ProcessUtil.ImagePath(pid) is string path
                    && PcMonitor.Core.GameDetector.IsUnder(path, _gameDir)) continue;      // processus du jeu lui-même (lanceur, moteur…)
                if (ProcTweaks.GetPriority(pid) is not uint old) continue;
                if (old == ProcTweaks.IDLE || old == ProcTweaks.REALTIME) continue;
                if (ProcTweaks.SetPriority(pid, ProcTweaks.BELOW_NORMAL))
                {
                    ProcTweaks.SetEcoQoS(pid, ProcTweaks.EcoMode.ForceOn);
                    _lowered[pid] = new Tweaked(name, old);
                }
            }
        }
    }

    // ------------------------------------------------------------------ arrêt

    public void Stop()
    {
        lock (_lock)
        {
            if (!Active) return;
            RestoreGame();
            foreach (var (pid, t) in _lowered)
            {
                ProcTweaks.SetPriority(pid, t.OldPriority);
                ProcTweaks.SetEcoQoS(pid, ProcTweaks.EcoMode.Default);
            }
            _lowered.Clear();
            foreach (var pid in _suspended) ProcessUtil.Resume(pid);
            _suspended.Clear();
            _suspendedNames.Clear();
            foreach (var svc in Enumerable.Reverse(_stoppedServices)) ProcessUtil.Run("sc", $"start {svc}", 8000);
            _stoppedServices.Clear();
            if (_previousScheme is not null) { ProcessUtil.Run("powercfg", "/setactive " + _previousScheme); _previousScheme = null; }
            Active = false;
            Since = null;
            if (Report is not null) Report["ended_at"] = DateTime.UtcNow.ToString("O");
            _log.LogInformation("Boost désactivé, tout est restauré.");
        }
    }

    private void RestoreGame()
    {
        if (_gamePid is int gp)
        {
            ProcTweaks.SetPriority(gp, _gameOldPriority == 0 ? ProcTweaks.NORMAL : _gameOldPriority);
            ProcTweaks.SetEcoQoS(gp, ProcTweaks.EcoMode.Default);
        }
        _gamePid = null;
        _gameDir = null;
    }

    // ------------------------------------------------------------------ alimentation / services

    private string? SetPowerPlan()
    {
        try
        {
            var cur = GuidRe().Match(ProcessUtil.Run("powercfg", "/getactivescheme")).Value;
            var list = ProcessUtil.Run("powercfg", "/list");
            // « Performances ultimes » : on crée la copie une seule fois et on la réutilise.
            var ultimate = _state.UltimatePlanGuid;
            if (ultimate is null || !list.Contains(ultimate, StringComparison.OrdinalIgnoreCase))
            {
                ultimate = GuidRe().Matches(ProcessUtil.Run("powercfg", $"-duplicatescheme {UltimateTemplate}"))
                                   .Select(m => m.Value).FirstOrDefault(g => !g.Equals(UltimateTemplate, StringComparison.OrdinalIgnoreCase));
                if (ultimate is not null)
                {
                    ProcessUtil.Run("powercfg", $"-changename {ultimate} \"PC Monitor Boost\"");
                    _state.UltimatePlanGuid = ultimate;
                    _state.Save();
                }
            }
            foreach (var (guid, label) in new[] { (ultimate, "Performances ultimes"), (HighPerformance, "Performances élevées") })
            {
                if (guid is null) continue;
                if (guid.Equals(cur, StringComparison.OrdinalIgnoreCase)) return label;
                ProcessUtil.Run("powercfg", "/setactive " + guid);
                if (GuidRe().Match(ProcessUtil.Run("powercfg", "/getactivescheme")).Value.Equals(guid, StringComparison.OrdinalIgnoreCase))
                {
                    _previousScheme = cur;
                    return label;
                }
            }
        }
        catch (Exception ex) { _log.LogDebug("powercfg : {M}", ex.Message); }
        return null;
    }

    /// <summary>État d'un service via « sc query » (le code d'état numérique ne dépend pas de la langue).</summary>
    private static bool ServiceRunning(string name)
    {
        try { return Regex.IsMatch(ProcessUtil.Run("sc", $"query {name}", 5000), @":\s+4\s"); }
        catch { return false; }
    }

    private static string Norm(string n) => n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? n[..^4] : n.Trim();

    private static bool Allowed(string n) =>
        n.Length is > 0 and <= 64 && !GameMode.Protected.Contains(n) && !Keep.Contains(n) && n.All(c => char.IsLetterOrDigit(c) || " ._()+-".Contains(c));

    public JsonObject ToJson() => new()
    {
        ["active"] = Active,
        ["since"] = Since?.ToString("O"),
        ["report"] = Report?.DeepClone(),
    };

    public void Dispose() => Stop();
}

/// <summary>Priorité, mode éco (EcoQoS), mémoire de travail et session d'un processus.</summary>
public static class ProcTweaks
{
    public const uint IDLE = 0x40, BELOW_NORMAL = 0x4000, NORMAL = 0x20, ABOVE_NORMAL = 0x8000, HIGH = 0x80, REALTIME = 0x100;
    private const uint QUERY_LIMITED = 0x1000, SET_INFORMATION = 0x0200, SET_QUOTA = 0x0100, QUERY_INFORMATION = 0x0400;

    public enum EcoMode { Default, ForceOn, ForceOff }

    private static IntPtr Open(int pid, uint access) => OpenProcess(access, false, pid);

    public static uint? GetPriority(int pid)
    {
        var h = Open(pid, QUERY_LIMITED);
        if (h == IntPtr.Zero) return null;
        try { var p = GetPriorityClass(h); return p == 0 ? null : p; }
        finally { CloseHandle(h); }
    }

    public static bool SetPriority(int pid, uint cls)
    {
        var h = Open(pid, SET_INFORMATION | QUERY_LIMITED);
        if (h == IntPtr.Zero) return false;
        try { return SetPriorityClass(h, cls); }
        finally { CloseHandle(h); }
    }

    /// <summary>EcoQoS (Windows 11, 10 en partie) : « on » = cœurs efficaces et fréquence réduite ; « off » = jamais bridé.</summary>
    public static bool SetEcoQoS(int pid, EcoMode mode)
    {
        var h = Open(pid, SET_INFORMATION | QUERY_LIMITED);
        if (h == IntPtr.Zero) return false;
        try
        {
            var st = new PROCESS_POWER_THROTTLING_STATE
            {
                Version = 1,
                ControlMask = mode == EcoMode.Default ? 0u : 1u,     // PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                StateMask = mode == EcoMode.ForceOn ? 1u : 0u,
            };
            return SetProcessInformation(h, 4 /* ProcessPowerThrottling */, ref st, Marshal.SizeOf<PROCESS_POWER_THROTTLING_STATE>());
        }
        finally { CloseHandle(h); }
    }

    /// <summary>Renvoie la mémoire de travail d'une appli au système (elle se rechargera au besoin).</summary>
    public static bool TrimWorkingSet(int pid)
    {
        var h = Open(pid, SET_QUOTA | QUERY_INFORMATION);
        if (h == IntPtr.Zero) return false;
        try { return K32EmptyWorkingSet(h); }
        finally { CloseHandle(h); }
    }

    /// <summary>Processus d'une session utilisateur (pas un service de la session 0).</summary>
    public static bool InUserSession(int pid) => ProcessIdToSessionId((uint)pid, out var s) && s != 0;

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_POWER_THROTTLING_STATE { public uint Version, ControlMask, StateMask; }

    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] private static extern uint GetPriorityClass(IntPtr h);
    [DllImport("kernel32.dll")] private static extern bool SetPriorityClass(IntPtr h, uint cls);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetProcessInformation(IntPtr h, int cls, ref PROCESS_POWER_THROTTLING_STATE info, int size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool K32EmptyWorkingSet(IntPtr h);
    [DllImport("kernel32.dll")] private static extern bool ProcessIdToSessionId(uint pid, out uint session);
}
