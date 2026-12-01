using System.Diagnostics;
using System.Diagnostics.Eventing.Reader;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Win32.SafeHandles;
using PcMonitor.Core;

namespace PcMonitorAgent;

/// <summary>Éclairage RGB piloté par la température, via le serveur SDK d'OpenRGB (localhost:6742).</summary>
public sealed class RgbController : IDisposable
{
    private readonly ILogger _log;
    private TcpClient? _tcp;
    private NetworkStream? _ns;
    private List<int> _ledCounts = new();
    private DateTime _nextConnect;
    private (byte, byte, byte)? _lastColor;

    public bool Connected => _tcp?.Connected == true;
    public int Devices => _ledCounts.Count;
    public string? LastColorHex => _lastColor is var (r, g, b) ? $"#{r:x2}{g:x2}{b:x2}" : null;

    public RgbController(ILogger log) => _log = log;

    public void Update(Policy p, HardwareSnapshot hw)
    {
        if (!p.RgbEnabled) { Disconnect(); return; }
        var temp = p.RgbSource == "cpu_temp" ? hw.CpuTemp : hw.GpuTemp;
        if (temp is null) return;
        try
        {
            if (!Connected)
            {
                if (DateTime.UtcNow < _nextConnect) return;
                _nextConnect = DateTime.UtcNow.AddSeconds(30);
                Connect();
            }
            var c = ColorMath.ForTemperature(temp.Value, p.RgbCool, p.RgbHot, p.RgbCoolColor, p.RgbHotColor);
            if (_lastColor is var (lr, lg, lb) && Math.Abs(lr - c.r) + Math.Abs(lg - c.g) + Math.Abs(lb - c.b) < 6) return;
            for (int i = 0; i < _ledCounts.Count; i++)
                if (_ledCounts[i] > 0) Send((uint)i, OpenRgbProtocol.UpdateLeds, OpenRgbProtocol.UpdateLedsBody(_ledCounts[i], c.r, c.g, c.b));
            _lastColor = c;
        }
        catch (Exception ex)
        {
            _log.LogDebug("OpenRGB : {M}", ex.Message);
            Disconnect();
        }
    }

    private void Connect()
    {
        _tcp = new TcpClient();
        if (!_tcp.ConnectAsync("127.0.0.1", 6742).Wait(500)) { Disconnect(); return; }
        _ns = _tcp.GetStream();
        _ns.ReadTimeout = 2000;
        Send(0, OpenRgbProtocol.SetClientName, Encoding.ASCII.GetBytes("PC Monitor\0"));
        Send(0, OpenRgbProtocol.RequestControllerCount, ReadOnlySpan<byte>.Empty);
        var count = BitConverter.ToUInt32(Receive());
        _ledCounts = new();
        for (uint i = 0; i < Math.Min(count, 64); i++)
        {
            Send(i, OpenRgbProtocol.RequestControllerData, ReadOnlySpan<byte>.Empty);
            var info = OpenRgbProtocol.ParseControllerData(Receive());
            _ledCounts.Add(info.LedCount);
            Send(i, OpenRgbProtocol.SetCustomMode, ReadOnlySpan<byte>.Empty);
        }
        _lastColor = null;
        _log.LogInformation("OpenRGB connecté : {N} périphérique(s).", _ledCounts.Count);
    }

    private void Send(uint dev, uint id, ReadOnlySpan<byte> data) => _ns!.Write(OpenRgbProtocol.Packet(dev, id, data));

    private byte[] Receive()
    {
        var head = ReadExact(16);
        var (_, _, size) = OpenRgbProtocol.ParseHeader(head);
        if (size > 1 << 20) throw new InvalidDataException("Réponse OpenRGB trop grande");
        return ReadExact((int)size);
    }

    private byte[] ReadExact(int n)
    {
        var buf = new byte[n];
        int o = 0;
        while (o < n)
        {
            int r = _ns!.Read(buf, o, n - o);
            if (r <= 0) throw new IOException("Connexion OpenRGB fermée");
            o += r;
        }
        return buf;
    }

    private void Disconnect()
    {
        try { _tcp?.Dispose(); } catch { }
        _tcp = null; _ns = null; _ledCounts = new();
    }

    public JsonObject ToJson() => new() { ["connected"] = Connected, ["devices"] = Devices, ["color"] = LastColorHex };
    public void Dispose() => Disconnect();
}

/// <summary>Plantages : arrêts inattendus, écrans bleus et redémarrages du pilote graphique.</summary>
public static class CrashDetector
{
    public static void Check(LocalState state, EventQueue events, ILogger log)
    {
        var since = state.LastCrashCheckUtc ?? DateTime.UtcNow.AddDays(-1);
        state.LastCrashCheckUtc = DateTime.UtcNow;
        state.Save();
        var ts = since.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        var xpath = $"*[System[TimeCreated[@SystemTime>='{ts}'] and (" +
                    "(EventID=41 and Provider[@Name='Microsoft-Windows-Kernel-Power']) or " +
                    "(EventID=6008 and Provider[@Name='EventLog']) or " +
                    "(EventID=1001 and Provider[@Name='Microsoft-Windows-WER-SystemErrorReporting']) or " +
                    "(EventID=4101 and Provider[@Name='Display']))]]";
        try
        {
            using var reader = new EventLogReader(new EventLogQuery("System", PathType.LogName, xpath));
            int n = 0;
            for (var e = reader.ReadEvent(); e is not null && n < 10; e = reader.ReadEvent(), n++)
            {
                using (e)
                {
                    var when = e.TimeCreated?.ToString("dd/MM HH:mm") ?? "?";
                    switch (e.Id)
                    {
                        case 1001:
                            var msg = SafeDesc(e);
                            events.Raise("crash", "critical", "Écran bleu (BSOD) détecté",
                                $"Le PC a planté le {when}. {Collector.Trunc(msg, 400)}");
                            break;
                        case 41:
                        case 6008:
                            events.Raise("crash", "critical", "Arrêt inattendu",
                                $"Le PC s'est éteint brutalement le {when} (plantage, coupure de courant ou bouton maintenu).");
                            break;
                        case 4101:
                            events.Raise("crash", "warning", "Le pilote graphique a planté puis redémarré",
                                $"Le {when} : instabilité GPU (pilote, overclock, température ou alimentation ?).");
                            break;
                    }
                }
            }
        }
        catch (Exception ex) { log.LogDebug("Journal système : {M}", ex.Message); }
    }

    private static string SafeDesc(EventRecord e)
    {
        try { return e.FormatDescription() ?? ""; } catch { return ""; }
    }
}

/// <summary>Benchmarks intégrés (CPU, mémoire, disque) et test de débit Internet.</summary>
public static class BenchmarkRunner
{
    public static JsonObject Run(CancellationToken ct)
    {
        var single = CpuBenchmark.SingleThread(TimeSpan.FromSeconds(8), ct);
        var multi = CpuBenchmark.MultiThread(TimeSpan.FromSeconds(8), ct);
        var mem = MemoryBenchmark.CopyBandwidth();
        var (read, write) = Disk(ct);
        return new JsonObject
        {
            ["cpu_single"] = Math.Round(single, 1),
            ["cpu_multi"] = Math.Round(multi, 1),
            ["mem_bw"] = mem,
            ["disk_read"] = read,
            ["disk_write"] = write,
            ["details"] = new JsonObject { ["threads"] = Environment.ProcessorCount, ["version"] = 1 },
        };
    }

    /// <summary>Lecture/écriture séquentielle non mise en cache (512 Mo) sur le disque système.</summary>
    private static unsafe (double? read, double? write) Disk(CancellationToken ct)
    {
        const int block = 4 << 20, blocks = 128;
        var path = Path.Combine(AgentConfig.Directory, "bench.tmp");
        void* buf = NativeMemory.AlignedAlloc(block, 4096);
        try
        {
            new Span<byte>(buf, block).Fill(0x5A);
            const FileOptions noBuffering = (FileOptions)0x20000000;
            var sw = Stopwatch.StartNew();
            using (SafeFileHandle h = File.OpenHandle(path, FileMode.Create, FileAccess.ReadWrite, FileShare.None, FileOptions.WriteThrough | noBuffering, (long)block * blocks))
            {
                for (int i = 0; i < blocks && !ct.IsCancellationRequested; i++)
                    RandomAccess.Write(h, new ReadOnlySpan<byte>(buf, block), (long)i * block);
            }
            var write = block * (double)blocks / sw.Elapsed.TotalSeconds / 1e6;
            sw.Restart();
            using (SafeFileHandle h = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.None, noBuffering))
            {
                for (int i = 0; i < blocks && !ct.IsCancellationRequested; i++)
                    RandomAccess.Read(h, new Span<byte>(buf, block), (long)i * block);
            }
            var read = block * (double)blocks / sw.Elapsed.TotalSeconds / 1e6;
            return (Math.Round(read), Math.Round(write));
        }
        catch { return (null, null); }
        finally
        {
            NativeMemory.AlignedFree(buf);
            try { File.Delete(path); } catch { }
        }
    }

    /// <summary>Débit descendant réel (Mbit/s) via speed.cloudflare.com, 10 s maximum.</summary>
    public static async Task<JsonObject> SpeedTest(CancellationToken ct)
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
        var sw = Stopwatch.StartNew();
        long total = 0;
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(10));
        try
        {
            using var resp = await http.GetAsync("https://speed.cloudflare.com/__down?bytes=200000000", HttpCompletionOption.ResponseHeadersRead, cts.Token);
            await using var s = await resp.Content.ReadAsStreamAsync(cts.Token);
            var buf = new byte[1 << 16];
            int r;
            while ((r = await s.ReadAsync(buf, cts.Token)) > 0) total += r;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { }
        var mbps = total * 8 / sw.Elapsed.TotalSeconds / 1e6;
        return new JsonObject { ["net_down"] = Math.Round(mbps, 1), ["details"] = new JsonObject { ["bytes"] = total, ["seconds"] = Math.Round(sw.Elapsed.TotalSeconds, 1) } };
    }
}
