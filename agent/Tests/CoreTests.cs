using System.Buffers.Binary;
using System.Text;
using PcMonitor.Core;
using Xunit;

public class FrameTests
{
    [Fact]
    public void Steady_60fps_gives_60_avg_and_lows()
    {
        var s = new SessionAccumulator();
        for (int i = 0; i < 6000; i++) s.Add(new FrameSample(16.667, 10, 5));
        var r = s.Summarize();
        Assert.InRange(r.AvgFps, 59.9, 60.1);
        Assert.InRange(r.Low1Fps, 59.5, 60.2);
        Assert.Equal(0, r.Stutters);
        Assert.Equal(60, r.FpsCap);              // très régulier → plafond détecté
        Assert.Equal(Bottleneck.Capped, r.Bottleneck);
        Assert.Equal(100, s.FpsPerSecond.Count);
    }

    [Fact]
    public void Spikes_lower_1pct_low_and_count_stutters()
    {
        var s = new SessionAccumulator();
        var rnd = new Random(1);
        for (int i = 0; i < 10000; i++)
        {
            double ft = i % 100 == 50 ? 60 : 7 + rnd.NextDouble() * 2; // 1 % d'images à 60 ms
            s.Add(new FrameSample(ft, ft * 0.95, 3));
        }
        var r = s.Summarize();
        Assert.InRange(r.AvgFps, 110, 125);
        Assert.InRange(r.Low01Fps, 15, 18);       // 99,9e percentile = 60 ms
        Assert.True(r.Low1Fps < r.AvgFps);
        Assert.Equal(100, r.Stutters);
        Assert.Equal(Bottleneck.Gpu, r.Bottleneck);
        Assert.Null(r.FpsCap);
    }

    [Fact]
    public void Cpu_bound_when_gpu_mostly_idle()
    {
        var s = new SessionAccumulator();
        var rnd = new Random(2);
        for (int i = 0; i < 5000; i++) { double ft = 8 + rnd.NextDouble() * 4; s.Add(new FrameSample(ft, ft * 0.4, ft * 0.95)); }
        Assert.Equal(Bottleneck.Cpu, s.Summarize().Bottleneck);
    }

    [Fact]
    public void Unknown_without_gpu_busy()
    {
        var s = new SessionAccumulator();
        for (int i = 0; i < 5000; i++) s.Add(new FrameSample(10 + i % 3));
        Assert.Equal(Bottleneck.Unknown, s.Summarize().Bottleneck);
    }

    [Fact]
    public void Downsample_keeps_peaks()
    {
        var src = Enumerable.Range(0, 1000).Select(i => i == 500 ? 99f : 1f).ToList();
        var d = SessionAccumulator.Downsample(src, 100, useMax: true);
        Assert.Equal(100, d.Length);
        Assert.Contains(99f, d);
    }
}

public class PresentMonTests
{
    [Fact]
    public void Parses_default_columns()
    {
        var p = new PresentMonCsvParser();
        Assert.False(p.TryParse("Application,ProcessID,SwapChainAddress,PresentRuntime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,TimeInSeconds,MsBetweenSimulationStart,MsBetweenPresents,MsBetweenDisplayChange,MsInPresentAPI,MsRenderPresentLatency,MsUntilDisplayed,CPUStartTimeInSeconds,MsBetweenAppStart,MsCPUBusy,MsCPUWait,MsGPULatency,MsGPUTime,MsGPUBusy,MsGPUWait", out _));
        Assert.True(p.TryParse("cs2.exe,4242,0x1,DXGI,0,0,1,Hardware: Independent Flip,1.5,NA,4.12,4.10,0.1,3.2,5.0,1.4,4.1,3.0,1.1,0.5,3.6,3.5,0.6", out var row));
        Assert.Equal("cs2.exe", row.Application);
        Assert.Equal(4242, row.ProcessId);
        Assert.Equal(4.12, row.Frame.FrameTimeMs, 3);
        Assert.Equal(3.5, row.Frame.GpuBusyMs!.Value, 3);
        Assert.Equal(3.0, row.Frame.CpuBusyMs!.Value, 3);
        Assert.True(PresentMonCsvParser.IsFullscreenLike(row.PresentMode));
    }

    [Fact]
    public void Parses_v2_metrics_and_skips_garbage()
    {
        var p = new PresentMonCsvParser();
        p.TryParse("Application,ProcessID,SwapChainAddress,PresentRuntime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,CPUStartTime,FrameTime,CPUBusy,CPUWait,GPULatency,GPUTime,GPUBusy,GPUWait", out _);
        Assert.True(p.TryParse("game.exe,10,0x2,DXGI,1,0,0,Composed: Flip,100.0,16.6,5,11,1,10,9.5,7", out var r));
        Assert.Equal(16.6, r.Frame.FrameTimeMs, 3);
        Assert.Equal(9.5, r.Frame.GpuBusyMs!.Value, 3);
        Assert.False(PresentMonCsvParser.IsFullscreenLike(r.PresentMode));
        Assert.False(p.TryParse("game.exe,10,0x2", out _));
        Assert.False(p.TryParse("game.exe,abc,0x2,DXGI,1,0,0,Composed: Flip,100.0,16.6,5,11,1,10,9.5,7", out _));
        Assert.False(p.TryParse("game.exe,10,0x2,DXGI,1,0,0,Composed: Flip,100.0,NA,5,11,1,10,9.5,7", out _));
    }
}

public class GameDetectionTests
{
    private static readonly InstalledGame Cs2 = new("steam:730", "Counter-Strike 2", "steam", @"D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive");

    [Fact]
    public void Library_match_wins()
    {
        var d = new GameDetector(() => new[] { Cs2 });
        var g = d.Pick(new[]
        {
            new PresentingProcess(1, "chrome.exe", @"C:\Program Files\Google\Chrome\chrome.exe", 60, false, 600),
            new PresentingProcess(2, "cs2.exe", @"d:\steamlibrary\steamapps\common\Counter-Strike Global Offensive\game\bin\win64\cs2.exe", 300, true, 30),
        });
        Assert.NotNull(g);
        Assert.Equal("steam:730", g!.Key);
        Assert.Equal(2, g.Pid);
    }

    [Fact]
    public void Unknown_fullscreen_needs_time()
    {
        var d = new GameDetector(() => Array.Empty<InstalledGame>());
        Assert.Null(d.Pick(new[] { new PresentingProcess(5, "emu.exe", @"C:\Emu\emu.exe", 60, true, 20) }));
        var g = d.Pick(new[] { new PresentingProcess(5, "emu.exe", @"C:\Emu\emu.exe", 60, true, 90) });
        Assert.Equal("exe:emu", g!.Key);
        Assert.Null(d.Pick(new[] { new PresentingProcess(6, "discord.exe", null, 60, true, 900) }));
        Assert.Null(d.Pick(new[] { new PresentingProcess(7, "tool.exe", null, 60, false, 900) }));
    }

    [Fact]
    public void Foreground_fullscreen_game_detected_quickly()
    {
        var d = new GameDetector(() => Array.Empty<InstalledGame>());
        Assert.Null(d.Pick(new[] { new PresentingProcess(9, "MyGame.exe", @"C:\Jeux\MyGame.exe", 144, false, 3, ForegroundFullscreen: true) }));
        var g = d.Pick(new[] { new PresentingProcess(9, "MyGame.exe", @"C:\Jeux\MyGame.exe", 144, false, 8, ForegroundFullscreen: true) });
        Assert.Equal("exe:mygame", g!.Key);
        // Un navigateur en plein écran (vidéo) n'est jamais un jeu.
        Assert.Null(d.Pick(new[] { new PresentingProcess(10, "chrome.exe", null, 60, true, 600, ForegroundFullscreen: true) }));
    }

    [Fact]
    public void Exclusive_fullscreen_modes()
    {
        Assert.True(PresentMonCsvParser.IsExclusiveFullscreen("Hardware: Legacy Flip"));
        Assert.True(PresentMonCsvParser.IsExclusiveFullscreen("Hardware: Legacy Copy to front buffer"));
        Assert.False(PresentMonCsvParser.IsExclusiveFullscreen("Hardware: Independent Flip"));
        Assert.False(PresentMonCsvParser.IsExclusiveFullscreen("Composed: Flip"));
    }

    [Fact]
    public void IsUnder_does_not_match_prefix_siblings()
    {
        Assert.True(GameDetector.IsUnder(@"C:\Games\Foo\bin\foo.exe", @"C:\Games\Foo"));
        Assert.False(GameDetector.IsUnder(@"C:\Games\FooBar\foo.exe", @"C:\Games\Foo"));
    }
}

public class ThrottleTests
{
    [Fact]
    public void Cpu_reasons()
    {
        Assert.Equal(ThrottleReason.None, Throttling.Cpu(80, 20, 98, 2));          // au repos
        Assert.Equal(ThrottleReason.Thermal, Throttling.Cpu(80, 90, 98, 2));
        Assert.Equal(ThrottleReason.Power, Throttling.Cpu(85, 90, 70, 30));
        Assert.Equal(ThrottleReason.None, Throttling.Cpu(100, 90, 70, 30));
    }

    [Fact]
    public void Nvml_reasons()
    {
        Assert.Equal(ThrottleReason.Power, Throttling.NvidiaReasons(0x4, 99));
        Assert.Equal(ThrottleReason.Thermal | ThrottleReason.Power, Throttling.NvidiaReasons(0x24, 99));
        Assert.Equal(ThrottleReason.None, Throttling.NvidiaReasons(0x1, 99));   // GPU au repos
        Assert.Equal(ThrottleReason.None, Throttling.NvidiaReasons(0x40, 10));
        Assert.Equal(ThrottleReason.Other, Throttling.NvidiaReasons(0x8, 99));
    }

    [Fact]
    public void Sustained_fires_once()
    {
        var c = new SustainedCondition(TimeSpan.FromSeconds(30));
        var t = new DateTime(2026, 1, 1);
        Assert.False(c.Update(true, t));
        Assert.False(c.Update(true, t.AddSeconds(20)));
        Assert.True(c.Update(true, t.AddSeconds(31)));
        Assert.False(c.Update(true, t.AddSeconds(60)));
        Assert.False(c.Update(false, t.AddSeconds(61)));
        Assert.False(c.Update(true, t.AddSeconds(62)));
    }

    [Theory]
    [InlineData("32.0.15.6094", "560.94")]
    [InlineData("31.0.15.3623", "536.23")]
    [InlineData("32.0.15.7680", "576.80")]
    [InlineData("garbage", null)]
    public void Nvidia_driver_version(string win, string? expected) => Assert.Equal(expected, DriverVersions.NvidiaFriendly(win));
}

public class NetworkTests
{
    [Fact]
    public void Ping_stats()
    {
        var w = new PingWindow(10);
        foreach (var v in new double?[] { 10, 20, 10, null, 20 }) w.Add(v);
        var s = w.Stats();
        Assert.Equal(15, s.AvgMs);
        Assert.Equal(10, s.JitterMs);
        Assert.Equal(20, s.LossPct);
    }

    [Fact]
    public void Wifi_blamed_when_gateway_unstable()
    {
        var bad = new PingStats(45, 40, 6, 2, 200, 30);
        var ok = new PingStats(15, 2, 0, 12, 20, 30);
        var d = NetworkAdvisor.Diagnose(bad, bad, null, isWifi: true, wifiSignalPct: 42);
        Assert.Equal(NetVerdict.LocalWifi, d.Verdict);
        Assert.Contains("42 %", d.Message);
        Assert.Equal(NetVerdict.Isp, NetworkAdvisor.Diagnose(new PingStats(2, 1, 0, 1, 3, 30), bad, null, false, null).Verdict);
        Assert.Equal(NetVerdict.Ok, NetworkAdvisor.Diagnose(new PingStats(2, 1, 0, 1, 3, 30), ok, ok, true, 90).Verdict);
    }

    [Fact]
    public void Public_ip_filter()
    {
        Assert.False(IpUtil.IsPublic(System.Net.IPAddress.Parse("192.168.1.10")));
        Assert.False(IpUtil.IsPublic(System.Net.IPAddress.Parse("100.72.1.1")));
        Assert.True(IpUtil.IsPublic(System.Net.IPAddress.Parse("155.133.248.34")));
    }

    [Fact]
    public void Bandwidth_drain()
    {
        var b = new BandwidthTracker();
        var t0 = DateTime.UtcNow;
        b.Drain(t0);
        b.Add(1, 1_000_000, true); b.Add(1, 500_000, false); b.Add(2, 10, true);
        var r = b.Drain(t0.AddSeconds(2));
        Assert.Equal(1, r[0].Pid);
        Assert.Equal(500_000, r[0].RxPerSec);
        Assert.Empty(b.Drain(t0.AddSeconds(3)));
    }
}

public class LibraryTests
{
    [Fact]
    public void Parses_libraryfolders_and_manifest()
    {
        var vdf = "\"libraryfolders\"\n{\n\t\"0\"\n\t{\n\t\t\"path\"\t\t\"C:\\\\Program Files (x86)\\\\Steam\"\n\t\t\"apps\" { \"730\" \"123\" }\n\t}\n\t\"1\"\n\t{\n\t\t\"path\"\t\t\"D:\\\\SteamLibrary\"\n\t}\n}\n";
        var paths = SteamLibrary.LibraryPaths(vdf);
        Assert.Equal(new[] { @"C:\Program Files (x86)\Steam", @"D:\SteamLibrary" }, paths);

        var acf = "\"AppState\"\n{\n\t\"appid\"\t\t\"730\"\n\t\"name\"\t\t\"Counter-Strike 2\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"installdir\"\t\t\"Counter-Strike Global Offensive\"\n\t\"LastUpdated\"\t\t\"1730000000\"\n\t\"LastPlayed\"\t\t\"1731000000\"\n\t\"SizeOnDisk\"\t\t\"34359738368\"\n\t\"BytesToDownload\"\t\t\"0\"\n\t\"BytesDownloaded\"\t\t\"0\"\n}\n";
        var app = SteamLibrary.ParseManifest(acf, @"D:\SteamLibrary")!;
        Assert.Equal("Counter-Strike 2", app.Name);
        Assert.Equal(34359738368, app.SizeOnDisk);
        Assert.True(app.FullyInstalled);
        Assert.False(app.Downloading);
        Assert.Equal(DateTimeOffset.FromUnixTimeSeconds(1731000000), app.LastPlayed);
    }

    [Fact]
    public void Epic_manifest()
    {
        var g = EpicLibrary.ParseManifest("{\"AppName\":\"Fortnite\",\"DisplayName\":\"Fortnite\",\"InstallLocation\":\"C:\\\\Epic\\\\Fortnite\",\"InstallSize\":100,\"LaunchExecutable\":\"FortniteLauncher.exe\"}");
        Assert.Equal("Fortnite", g!.DisplayName);
        Assert.Null(EpicLibrary.ParseManifest("{\"AppName\":\"x\",\"DisplayName\":\"DLC\",\"InstallLocation\":\"C:\\\\x\",\"LaunchExecutable\":\"\"}"));
        Assert.Null(EpicLibrary.ParseManifest("not json"));
    }

    [Fact]
    public void Cleanup_suggestions()
    {
        var now = DateTimeOffset.UtcNow;
        var games = new[]
        {
            new InstalledGame("a", "Vieux gros", "steam", "x", 50L << 30, now.AddDays(-200)),
            new InstalledGame("b", "Récent", "steam", "y", 50L << 30, now.AddDays(-2)),
            new InstalledGame("c", "Petit", "steam", "z", 1L << 30, now.AddDays(-400)),
            new InstalledGame("d", "Joué via agent", "epic", "w", 80L << 30, null),
        };
        var ours = new Dictionary<string, DateTimeOffset> { ["d"] = now.AddDays(-1) };
        var s = CleanupAdvisor.Suggest(games, now, ours).Select(g => g.Key).ToArray();
        Assert.Equal(new[] { "a" }, s);
    }
}

public class OpenRgbTests
{
    private static void Str(List<byte> b, string s)
    {
        var bytes = Encoding.UTF8.GetBytes(s + "\0");
        b.AddRange(BitConverter.GetBytes((ushort)bytes.Length));
        b.AddRange(bytes);
    }

    [Fact]
    public void Parses_controller_and_builds_packets()
    {
        var b = new List<byte>();
        b.AddRange(BitConverter.GetBytes(0u));      // taille
        b.AddRange(BitConverter.GetBytes(1));       // type
        Str(b, "Corsair RAM"); Str(b, "desc"); Str(b, "1.0"); Str(b, "SN"); Str(b, "I2C");
        b.AddRange(BitConverter.GetBytes((ushort)1)); // 1 mode
        b.AddRange(BitConverter.GetBytes(0));         // actif
        Str(b, "Static");
        for (int i = 0; i < 9; i++) b.AddRange(BitConverter.GetBytes(0u));
        b.AddRange(BitConverter.GetBytes((ushort)1)); b.AddRange(BitConverter.GetBytes(0xFF0000u));
        b.AddRange(BitConverter.GetBytes((ushort)1)); // 1 zone
        Str(b, "Zone");
        for (int i = 0; i < 4; i++) b.AddRange(BitConverter.GetBytes(0u));
        b.AddRange(BitConverter.GetBytes((ushort)12)); b.AddRange(new byte[12]); // matrice
        b.AddRange(BitConverter.GetBytes((ushort)10)); // 10 LED

        var info = OpenRgbProtocol.ParseControllerData(b.ToArray());
        Assert.Equal("Corsair RAM", info.Name);
        Assert.Equal(10, info.LedCount);

        var body = OpenRgbProtocol.UpdateLedsBody(3, 255, 0, 0);
        Assert.Equal(18u, BinaryPrimitives.ReadUInt32LittleEndian(body));
        var pkt = OpenRgbProtocol.Packet(2, OpenRgbProtocol.UpdateLeds, body);
        var (dev, id, size) = OpenRgbProtocol.ParseHeader(pkt);
        Assert.Equal((2u, 1050u, 18u), (dev, id, size));
    }

    [Fact]
    public void Temperature_gradient()
    {
        Assert.Equal(((byte)0, (byte)0, (byte)255), ColorMath.ForTemperature(30, 50, 80, "#0000ff", "#ff0000"));
        Assert.Equal(((byte)255, (byte)0, (byte)0), ColorMath.ForTemperature(95, 50, 80, "#0000ff", "#ff0000"));
        var mid = ColorMath.ForTemperature(65, 50, 80, "#0000ff", "#ff0000");
        Assert.InRange(mid.r, 126, 129);
    }
}

public class BenchmarkTests
{
    [Fact]
    public void Benchmarks_run_and_are_positive()
    {
        Assert.True(CpuBenchmark.SingleThread(TimeSpan.FromMilliseconds(200)) > 0);
        Assert.True(CpuBenchmark.MultiThread(TimeSpan.FromMilliseconds(200)) > 0);
        Assert.True(MemoryBenchmark.CopyBandwidth(64, 2) > 0);
    }
}

public class AgentVersionTests
{
    [Fact]
    public void Tags_and_comparison()
    {
        Assert.Equal(new Version(2, 4, 0), AgentVersion.FromTag("agent-v2.4.0"));
        Assert.Equal(new Version(2, 4, 0), AgentVersion.FromTag("agent-v2.4"));
        Assert.Null(AgentVersion.FromTag("v2.4.0"));
        Assert.Null(AgentVersion.FromTag("agent-vlatest"));
        Assert.True(AgentVersion.IsNewer(new Version(2, 4, 0), new Version(2, 3, 0, 0)));
        Assert.False(AgentVersion.IsNewer(new Version(2, 3, 0), new Version(2, 3, 0, 0)));
        Assert.False(AgentVersion.IsNewer(new Version(2, 2, 9), new Version(2, 3, 0)));
    }

    [Fact]
    public void Only_trusted_release_urls()
    {
        const string repo = "EvannDV/monitoring";
        Assert.True(AgentVersion.IsTrustedAssetUrl("https://github.com/EvannDV/monitoring/releases/download/agent-v2.4.0/PcMonitorAgent.exe", repo, "agent-v2.4.0", "PcMonitorAgent.exe"));
        Assert.False(AgentVersion.IsTrustedAssetUrl("https://evil.com/EvannDV/monitoring/releases/download/agent-v2.4.0/PcMonitorAgent.exe", repo, "agent-v2.4.0", "PcMonitorAgent.exe"));
        Assert.False(AgentVersion.IsTrustedAssetUrl("https://github.com/Pirate/monitoring/releases/download/agent-v2.4.0/PcMonitorAgent.exe", repo, "agent-v2.4.0", "PcMonitorAgent.exe"));
        Assert.False(AgentVersion.IsTrustedAssetUrl("http://github.com/EvannDV/monitoring/releases/download/agent-v2.4.0/PcMonitorAgent.exe", repo, "agent-v2.4.0", "PcMonitorAgent.exe"));
        Assert.False(AgentVersion.IsTrustedAssetUrl("https://github.com/EvannDV/monitoring/releases/download/agent-v2.4.0/../x/PcMonitorAgent.exe", repo, "agent-v2.4.0", "PcMonitorAgent.exe"));
    }

    [Fact]
    public void Sha_file()
    {
        Assert.Equal(new string('a', 64), AgentVersion.ParseSha256File(new string('A', 64) + "  PcMonitorAgent.exe\r\n"));
        Assert.Null(AgentVersion.ParseSha256File("pas un hash"));
    }
}

public class NotGameTests
{
    [Fact]
    public void Known_apps_are_not_games()
    {
        Assert.True(GameDetector.IsNotGame("chrome"));
        Assert.True(GameDetector.IsNotGame("explorer.exe"));
        Assert.False(GameDetector.IsNotGame("RocketLeague"));
    }
}
