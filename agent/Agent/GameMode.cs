using System.Diagnostics;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace PcMonitorAgent;

/// <summary>
/// Mode jeu : plan d'alimentation « Performances élevées », suspension des applis
/// listées (OneDrive, Teams…) et fermeture optionnelle. Tout est restauré à la fin.
/// Seuls les noms de la politique sont visés, jamais un processus système.
/// </summary>
public sealed partial class GameMode : IDisposable
{
    private const string HighPerformance = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

    internal static readonly HashSet<string> Protected = new(StringComparer.OrdinalIgnoreCase)
    {
        "system", "idle", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "lsaiso", "svchost", "dwm", "explorer",
        "fontdrvhost", "sihost", "ctfmon", "taskhostw", "runtimebroker", "searchhost", "audiodg", "spoolsv", "conhost",
        "dllhost", "registry", "memory compression", "msmpeng", "securityhealthservice", "pcmonitoragent", "presentmon",
        "steam", "steamservice", "easyanticheat", "easyanticheat_eos", "beservice", "vgc", "vgk", "faceit", "faceitservice",
    };

    private readonly ILogger _log;
    private readonly EventQueue _events;
    private readonly List<int> _suspended = new();
    private readonly List<string> _suspendedNames = new();
    private string? _previousScheme;
    private readonly object _lock = new();

    public bool Active { get; private set; }
    public DateTime? Since { get; private set; }
    public bool Manual { get; private set; }

    public GameMode(ILogger log, EventQueue events) { _log = log; _events = events; }

    [GeneratedRegex(@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")]
    private static partial Regex GuidRe();

    public void Enter(Policy p, int? gamePid, bool manual)
    {
        lock (_lock)
        {
            if (Active) return;
            Active = true; Manual = manual; Since = DateTime.UtcNow;
            var done = new List<string>();

            if (p.GameModePowerPlan)
            {
                try
                {
                    var cur = GuidRe().Match(ProcessUtil.Run("powercfg", "/getactivescheme")).Value;
                    if (cur.Length > 0 && !cur.Equals(HighPerformance, StringComparison.OrdinalIgnoreCase))
                    {
                        ProcessUtil.Run("powercfg", "/setactive " + HighPerformance);
                        var now = GuidRe().Match(ProcessUtil.Run("powercfg", "/getactivescheme")).Value;
                        if (now.Equals(HighPerformance, StringComparison.OrdinalIgnoreCase)) { _previousScheme = cur; done.Add("alimentation hautes performances"); }
                    }
                }
                catch (Exception ex) { _log.LogDebug("powercfg : {M}", ex.Message); }
            }

            foreach (var name in p.Suspend.Select(Norm).Distinct(StringComparer.OrdinalIgnoreCase).Where(Allowed))
            {
                foreach (var proc in Process.GetProcessesByName(name))
                {
                    using (proc)
                    {
                        if (proc.Id == gamePid) continue;
                        if (ProcessUtil.Suspend(proc.Id)) { _suspended.Add(proc.Id); if (!_suspendedNames.Contains(name)) _suspendedNames.Add(name); }
                    }
                }
            }
            if (_suspendedNames.Count > 0) done.Add("suspendu : " + string.Join(", ", _suspendedNames));

            var closed = new List<string>();
            foreach (var name in p.Close.Select(Norm).Where(Allowed))
            {
                foreach (var proc in Process.GetProcessesByName(name))
                {
                    using (proc)
                    {
                        if (proc.Id == gamePid) continue;
                        try { proc.Kill(); if (!closed.Contains(name)) closed.Add(name); } catch { }
                    }
                }
            }
            if (closed.Count > 0) done.Add("fermé : " + string.Join(", ", closed));

            _log.LogInformation("Mode jeu activé ({Done})", string.Join(" ; ", done));
            if (done.Count > 0)
                _events.Raise("game_mode", "info", "Mode jeu activé", string.Join(" · ", done));
        }
    }

    public void Exit()
    {
        lock (_lock) ExitLocked();
    }

    private void ExitLocked()
    {
        {
            if (!Active) return;
            foreach (var pid in _suspended) ProcessUtil.Resume(pid);
            _suspended.Clear();
            _suspendedNames.Clear();
            if (_previousScheme is not null)
            {
                try { ProcessUtil.Run("powercfg", "/setactive " + _previousScheme); } catch { }
                _previousScheme = null;
            }
            Active = false; Manual = false; Since = null;
            _log.LogInformation("Mode jeu désactivé, état restauré.");
        }
    }

    private static string Norm(string n)
    {
        n = n.Trim();
        return n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? n[..^4] : n;
    }

    private static bool Allowed(string n) =>
        n.Length is > 0 and <= 64 && !Protected.Contains(n) && n.All(c => char.IsLetterOrDigit(c) || " ._()+-".Contains(c));

    public JsonObject ToJson() => new()
    {
        ["active"] = Active,
        ["manual"] = Manual,
        ["since"] = Since?.ToString("O"),
        ["suspended"] = new JsonArray(_suspendedNames.Select(n => (JsonNode)n).ToArray()),
        ["power_plan_changed"] = _previousScheme is not null,
    };

    public void Dispose() => Exit();
}
