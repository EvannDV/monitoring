using System.Diagnostics;
using System.Reflection;
using System.Text.Json.Nodes;
using PcMonitor.Core;

namespace PcMonitorAgent;

/// <summary>
/// FPS et frametimes via PresentMon (ETW) : détection du jeu, statistiques en direct,
/// et résumé de session envoyé à la fin de la partie.
/// </summary>
public sealed class FrameMonitor : IDisposable
{
    private sealed class ProcStats
    {
        public string App = "";
        public readonly Queue<double> Recent = new();   // derniers frametimes (ms)
        public double RecentSum;
        public DateTime FirstSeen, LastSeen;
        public bool Fullscreen;
        public string? Mode;
        public string? Path;
    }

    public sealed class Session
    {
        public required DetectedGame Game { get; init; }
        public required DateTimeOffset Started { get; init; }
        public SessionAccumulator Acc { get; } = new();
        public double MaxCpuTemp, MaxGpuTemp, SumCpuLoad, SumGpuLoad, SumPing;
        public int Samples, PingSamples, CpuThrottleSamples, GpuThrottleSamples;
        public readonly Dictionary<string, (double cpu, double net, int n)> Background = new(StringComparer.OrdinalIgnoreCase);
    }

    private readonly ILogger _log;
    private readonly GameDetector _detector;
    private readonly Dictionary<int, ProcStats> _procs = new();
    private readonly object _lock = new();
    private Process? _pm;
    private Thread? _reader;
    private volatile bool _stopping;
    private DateTime _lastStart = DateTime.MinValue;

    public Session? Current { get; private set; }
    public string? PresentMonStatus { get; private set; }

    public event Action<Session>? GameStarted;
    public event Action<Session>? GameEnded;

    private readonly Func<(int? Pid, bool Fullscreen)> _foreground;

    public FrameMonitor(ILogger log, Func<IReadOnlyList<InstalledGame>> library, Func<(int? Pid, bool Fullscreen)>? foreground = null)
    {
        _log = log;
        _foreground = foreground ?? (() => (null, false));
        _detector = new GameDetector(library);
    }

    // ------------------------------------------------------------ PresentMon

    public static string? PresentMonPath()
    {
        var installed = Path.Combine(Path.GetDirectoryName(Environment.ProcessPath) ?? "", "PresentMon.exe");
        if (File.Exists(installed)) return installed;
        return null;
    }

    /// <summary>Extrait PresentMon embarqué dans l'exe (appelé à l'installation).</summary>
    public static bool ExtractPresentMon(string targetDir)
    {
        using var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("PresentMon.exe");
        if (s is null) return false;
        var target = Path.Combine(targetDir, "PresentMon.exe");
        using var f = File.Create(target);
        s.CopyTo(f);
        return true;
    }

    /// <summary>À appeler régulièrement : (re)démarre PresentMon si besoin.</summary>
    public void EnsureRunning()
    {
        if (_stopping || (_pm is not null && !_pm.HasExited)) return;
        if (DateTime.UtcNow - _lastStart < TimeSpan.FromSeconds(30)) return;
        _lastStart = DateTime.UtcNow;

        var exe = PresentMonPath();
        if (exe is null) { PresentMonStatus = "absent"; return; }
        try
        {
            var psi = new ProcessStartInfo(exe)
            {
                UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true,
            };
            foreach (var a in new[] { "--output_stdout", "--no_console_stats", "--stop_existing_session",
                                      "--session_name", "PcMonitorAgent", "--no_track_input",
                                      "--exclude", "dwm.exe", "--exclude", "explorer.exe" })
                psi.ArgumentList.Add(a);
            _pm = Process.Start(psi);
            if (_pm is null) { PresentMonStatus = "erreur"; return; }
            _pm.ErrorDataReceived += (_, _) => { };
            _pm.BeginErrorReadLine();
            _reader = new Thread(ReadLoop) { IsBackground = true, Name = "PresentMon reader", Priority = ThreadPriority.BelowNormal };
            _reader.Start(_pm);
            PresentMonStatus = "actif";
            _log.LogInformation("PresentMon démarré.");
        }
        catch (Exception ex)
        {
            PresentMonStatus = "erreur";
            _log.LogWarning("PresentMon n'a pas pu démarrer : {Msg}", ex.Message);
        }
    }

    private void ReadLoop(object? state)
    {
        var p = (Process)state!;
        var parser = new PresentMonCsvParser();
        try
        {
            string? line;
            while ((line = p.StandardOutput.ReadLine()) is not null)
            {
                if (!parser.TryParse(line, out var row)) continue;
                var now = DateTime.UtcNow;
                lock (_lock)
                {
                    if (!_procs.TryGetValue(row.ProcessId, out var ps))
                    {
                        ps = new ProcStats { App = row.Application, FirstSeen = now };
                        _procs[row.ProcessId] = ps;
                    }
                    ps.LastSeen = now;
                    ps.Fullscreen = PresentMonCsvParser.IsFullscreenLike(row.PresentMode);
                    ps.Mode = row.PresentMode;
                    ps.Recent.Enqueue(row.Frame.FrameTimeMs);
                    ps.RecentSum += row.Frame.FrameTimeMs;
                    while (ps.Recent.Count > 600 || (ps.Recent.Count > 1 && ps.RecentSum - ps.Recent.Peek() > 5000))
                        ps.RecentSum -= ps.Recent.Dequeue();

                    if (Current is { } s && s.Game.Pid == row.ProcessId) s.Acc.Add(row.Frame);
                }
            }
        }
        catch (Exception ex) when (!_stopping)
        {
            _log.LogWarning("Lecture PresentMon interrompue : {Msg}", ex.Message);
        }
    }

    // ------------------------------------------------------------ cycle

    /// <summary>Appelé toutes les ~2 s par le Worker.</summary>
    public void Tick(HardwareSnapshot hw, double? pingMs, IReadOnlyList<(string Name, int Pid, double Cpu, long Mem)> procs,
                     IReadOnlyDictionary<int, double> netByPid)
    {
        EnsureRunning();
        var now = DateTime.UtcNow;
        List<PresentingProcess> candidates;
        var fg = _foreground();
        lock (_lock)
        {
            foreach (var pid in _procs.Where(kv => now - kv.Value.LastSeen > TimeSpan.FromSeconds(8)).Select(kv => kv.Key).ToList())
                _procs.Remove(pid);
            candidates = new();
            foreach (var (pid, ps) in _procs)
            {
                ps.Path ??= ProcessUtil.ImagePath(pid);
                double fps = ps.RecentSum > 0 ? Math.Min(ps.Recent.Count, LastSecondCount(ps)) : 0;
                candidates.Add(new PresentingProcess(pid, ps.App, ps.Path, fps, ps.Fullscreen, (now - ps.FirstSeen).TotalSeconds,
                    ForegroundFullscreen: fg.Pid == pid && fg.Fullscreen));
            }
        }

        var s = Current;
        if (s is not null)
        {
            bool alive;
            lock (_lock) alive = _procs.TryGetValue(s.Game.Pid, out var ps) && now - ps.LastSeen < TimeSpan.FromSeconds(15);
            if (!alive) { EndSession(); s = null; }
        }

        if (s is null)
        {
            var game = _detector.Pick(candidates);
            if (game is not null)
            {
                s = new Session { Game = game, Started = DateTimeOffset.UtcNow };
                lock (_lock) Current = s;
                _log.LogInformation("Jeu détecté : {Name} ({Exe})", game.Name, game.ExeName);
                try { GameStarted?.Invoke(s); } catch (Exception ex) { _log.LogWarning("GameStarted : {Msg}", ex.Message); }
            }
        }

        if (s is not null)
        {
            s.Samples++;
            if (hw.CpuTemp is double ct) s.MaxCpuTemp = Math.Max(s.MaxCpuTemp, ct);
            if (hw.GpuTemp is double gt) s.MaxGpuTemp = Math.Max(s.MaxGpuTemp, gt);
            s.SumCpuLoad += hw.CpuLoad ?? 0;
            s.SumGpuLoad += hw.GpuLoad ?? 0;
            if (hw.CpuThrottle != ThrottleReason.None) s.CpuThrottleSamples++;
            if (hw.GpuThrottle != ThrottleReason.None) s.GpuThrottleSamples++;
            if (pingMs is double pm) { s.SumPing += pm; s.PingSamples++; }

            // Processus gourmands en arrière-plan pendant la partie.
            foreach (var g in procs.Where(p => p.Pid != s.Game.Pid).GroupBy(p => p.Name))
            {
                double cpu = g.Sum(x => x.Cpu);
                double net = g.Sum(x => netByPid.TryGetValue(x.Pid, out var b) ? b : 0);
                if (cpu < 3 && net < 200_000) continue;
                s.Background.TryGetValue(g.Key, out var acc);
                s.Background[g.Key] = (acc.cpu + cpu, acc.net + net, acc.n + 1);
            }
        }
    }

    private static int LastSecondCount(ProcStats ps)
    {
        double acc = 0; int n = 0;
        foreach (var ft in ps.Recent.Reverse())
        {
            acc += ft; n++;
            if (acc >= 1000) break;
        }
        return acc > 0 ? (int)Math.Round(n * 1000 / Math.Max(acc, 1000)) : 0;
    }

    public void EndSession()
    {
        Session? s;
        lock (_lock) { s = Current; Current = null; }
        if (s is null) return;
        _log.LogInformation("Fin de partie : {Name}", s.Game.Name);
        try { GameEnded?.Invoke(s); } catch (Exception ex) { _log.LogWarning("GameEnded : {Msg}", ex.Message); }
    }

    /// <summary>Résumé de session au format attendu par agent_report('session').</summary>
    public static JsonObject BuildSessionReport(Session s, string? gpuDriver)
    {
        FrameSummary sum;
        float[] fps, ft;
        lock (s.Acc)
        {
            sum = s.Acc.Summarize();
            fps = SessionAccumulator.Downsample(s.Acc.FpsPerSecond, 1800, useMax: false);
            ft = SessionAccumulator.Downsample(s.Acc.MaxFrametimePerSecond, 4000, useMax: true);
        }
        var ended = DateTimeOffset.UtcNow;
        int n = Math.Max(1, s.Samples);
        var bg = new JsonArray(s.Background
            .Select(kv => (name: kv.Key, cpu: kv.Value.cpu / n, net: kv.Value.net / n))
            .Where(x => x.cpu >= 2 || x.net >= 100_000)
            .OrderByDescending(x => x.cpu + x.net / 100_000).Take(8)
            .Select(x => (JsonNode)new JsonObject { ["name"] = Collector.Trunc(x.name, 64), ["cpu"] = Math.Round(x.cpu, 1), ["net"] = Math.Round(x.net) })
            .ToArray());

        return new JsonObject
        {
            ["game_key"] = s.Game.Key,
            ["game_name"] = s.Game.Name,
            ["exe"] = s.Game.ExeName,
            ["launcher"] = s.Game.Launcher,
            ["started_at"] = s.Started.ToString("O"),
            ["ended_at"] = ended.ToString("O"),
            ["duration_s"] = (int)(ended - s.Started).TotalSeconds,
            ["frames"] = sum.Frames,
            ["avg_fps"] = sum.AvgFps,
            ["low1_fps"] = sum.Low1Fps,
            ["low01_fps"] = sum.Low01Fps,
            ["p99_frametime"] = sum.P99FrametimeMs,
            ["stutters"] = sum.Stutters,
            ["gpu_bound_pct"] = sum.GpuBoundPct,
            ["bottleneck"] = sum.Bottleneck.ToKey(),
            ["fps_cap"] = sum.FpsCap,
            ["max_cpu_temp"] = Collector.R(s.MaxCpuTemp),
            ["max_gpu_temp"] = Collector.R(s.MaxGpuTemp),
            ["avg_cpu_load"] = Math.Round(s.SumCpuLoad / n, 1),
            ["avg_gpu_load"] = Math.Round(s.SumGpuLoad / n, 1),
            ["cpu_throttle_pct"] = Math.Round(100.0 * s.CpuThrottleSamples / n, 1),
            ["gpu_throttle_pct"] = Math.Round(100.0 * s.GpuThrottleSamples / n, 1),
            ["avg_ping_ms"] = s.PingSamples > 0 ? Math.Round(s.SumPing / s.PingSamples, 1) : null,
            ["gpu_driver"] = gpuDriver,
            ["frametimes"] = new JsonArray(ft.Select(x => (JsonNode)Math.Round(x, 2)).ToArray()),
            ["fps_timeline"] = new JsonArray(fps.Select(x => (JsonNode)Math.Round(x, 1)).ToArray()),
            ["background"] = bg,
        };
    }

    /// <summary>Bloc « game » de la charge utile en direct (et de l'overlay).</summary>
    public JsonObject? LiveJson()
    {
        var s = Current;
        if (s is null) return null;
        double[] recent;
        int fps1s;
        string? mode;
        lock (_lock)
        {
            if (!_procs.TryGetValue(s.Game.Pid, out var ps)) return null;
            mode = ps.Mode;
            recent = ps.Recent.Skip(Math.Max(0, ps.Recent.Count - 300)).ToArray();
            fps1s = LastSecondCount(ps);
        }
        FrameSummary sum;
        lock (_lock) sum = s.Acc.Summarize();
        return new JsonObject
        {
            ["key"] = s.Game.Key,
            ["name"] = s.Game.Name,
            ["launcher"] = s.Game.Launcher,
            ["exe"] = s.Game.ExeName,
            ["present_mode"] = mode,
            ["exclusive"] = PresentMonCsvParser.IsExclusiveFullscreen(mode),
            ["started_at"] = s.Started.ToString("O"),
            ["duration_s"] = (int)(DateTimeOffset.UtcNow - s.Started).TotalSeconds,
            ["fps"] = fps1s,
            ["avg_fps"] = sum.AvgFps,
            ["low1_fps"] = sum.Low1Fps,
            ["low01_fps"] = sum.Low01Fps,
            ["stutters"] = sum.Stutters,
            ["bottleneck"] = sum.Bottleneck.ToKey(),
            ["gpu_bound_pct"] = sum.GpuBoundPct,
            ["fps_cap"] = sum.FpsCap,
            ["frametime_ms"] = recent.Length > 0 ? Math.Round(recent[^1], 2) : null,
            ["frametimes"] = new JsonArray(recent.Select(x => (JsonNode)Math.Round(x, 2)).ToArray()),
        };
    }

    public void Dispose()
    {
        _stopping = true;
        try { if (_pm is { HasExited: false }) _pm.Kill(); } catch { }
        _pm?.Dispose();
    }
}
