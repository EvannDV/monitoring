using System.Collections.Concurrent;
using System.Net;
using System.Net.NetworkInformation;
using System.Text.Json.Nodes;
using Microsoft.Diagnostics.Tracing;
using Microsoft.Diagnostics.Tracing.Session;
using PcMonitor.Core;

namespace PcMonitorAgent;

/// <summary>
/// Réseau : ping/jitter/perte (box, cibles fixes, serveur du jeu), débit par processus
/// (ETW Microsoft-Windows-Kernel-Network), lien Wi-Fi/Ethernet et diagnostic.
/// </summary>
public sealed class NetworkMonitor : IDisposable
{
    private readonly ILogger _log;
    private readonly BandwidthTracker _bw = new();
    private readonly ConcurrentDictionary<int, ConcurrentDictionary<IPAddress, long>> _remoteByPid = new();
    private TraceEventSession? _etw;
    private Thread? _etwThread;

    private readonly PingWindow _gateway = new(30);
    private readonly ConcurrentDictionary<string, PingWindow> _targets = new();
    private PingWindow _game = new(30);
    private IPAddress? _gatewayIp, _gameServer;
    private int? _gamePid;
    private CancellationTokenSource? _cts;

    private long _lastRx, _lastTx;
    private DateTime _lastStatAt;
    public double RxPerSec { get; private set; }
    public double TxPerSec { get; private set; }

    public IReadOnlyDictionary<int, double> LastNetByPid { get; private set; } = new Dictionary<int, double>();
    public IReadOnlyList<(int Pid, double Rx, double Tx)> LastTop { get; private set; } = Array.Empty<(int, double, double)>();
    public PingStats? GameStats { get; private set; }
    public PingStats? InternetStats { get; private set; }
    public PingStats? GatewayStats { get; private set; }
    public NetDiagnosis? Diagnosis { get; private set; }
    public bool IsWifi { get; private set; }
    public Wlan.WifiInfo? Wifi { get; private set; }
    public string[] Targets { get; set; } = Array.Empty<string>();

    public NetworkMonitor(ILogger log) => _log = log;

    public void Start()
    {
        _cts = new CancellationTokenSource();
        StartEtw();
        _ = Task.Run(() => PingLoop(_cts.Token));
    }

    // ------------------------------------------------------------ ETW

    private void StartEtw()
    {
        try
        {
            _etw = new TraceEventSession("PcMonitorAgent-Net") { StopOnDispose = true };
            _etw.EnableProvider("Microsoft-Windows-Kernel-Network", TraceEventLevel.Informational, ulong.MaxValue);
            _etw.Source.Dynamic.All += OnEvent;
            _etwThread = new Thread(() =>
            {
                try { _etw.Source.Process(); }
                catch (Exception ex) { _log.LogWarning("ETW réseau arrêté : {Msg}", ex.Message); }
            }) { IsBackground = true, Name = "ETW network", Priority = ThreadPriority.BelowNormal };
            _etwThread.Start();
        }
        catch (Exception ex)
        {
            _log.LogWarning("Suivi réseau par processus indisponible : {Msg}", ex.Message);
        }
    }

    // IDs : 10/11 TCP v4 envoi/réception, 26/27 TCP v6, 42/43 UDP v4, 58/59 UDP v6.
    private void OnEvent(TraceEvent e)
    {
        int id = (int)e.ID;
        bool send = id is 10 or 26 or 42 or 58;
        bool recv = id is 11 or 27 or 43 or 59;
        if (!send && !recv) return;
        try
        {
            int pid = Convert.ToInt32(e.PayloadByName("PID"));
            long size = Convert.ToInt64(e.PayloadByName("size"));
            _bw.Add(pid, size, recv);

            // Adresses distantes du jeu en UDP : pour trouver son serveur.
            if (_gamePid == pid && id is 42 or 43 or 58 or 59)
            {
                var ip = ToIp(e.PayloadByName("daddr"));
                var src = ToIp(e.PayloadByName("saddr"));
                var remote = ip is not null && IpUtil.IsPublic(ip) ? ip : src is not null && IpUtil.IsPublic(src) ? src : null;
                if (remote is not null)
                {
                    var d = _remoteByPid.GetOrAdd(pid, _ => new ConcurrentDictionary<IPAddress, long>());
                    if (d.Count < 64) d.AddOrUpdate(remote, size, (_, v) => v + size);
                }
            }
        }
        catch { /* évènement mal formé */ }
    }

    private static IPAddress? ToIp(object? o) => o switch
    {
        IPAddress a => a,
        uint u => new IPAddress(u),
        int i => new IPAddress((uint)i),
        byte[] b when b.Length is 4 or 16 => new IPAddress(b),
        string s when IPAddress.TryParse(s, out var p) => p,
        _ => null,
    };

    // ------------------------------------------------------------ jeu

    public void SetGamePid(int? pid)
    {
        _gamePid = pid;
        _gameServer = null;
        _game = new PingWindow(30);
        _remoteByPid.Clear();
    }

    private void RefreshGameServer()
    {
        if (_gamePid is not int pid || !_remoteByPid.TryGetValue(pid, out var d) || d.IsEmpty) return;
        var best = d.OrderByDescending(kv => kv.Value).First().Key;
        if (!best.Equals(_gameServer)) _gameServer = best;
    }

    // ------------------------------------------------------------ ping

    private async Task PingLoop(CancellationToken ct)
    {
        using var ping = new Ping();
        while (!ct.IsCancellationRequested)
        {
            try
            {
                RefreshLink();
                RefreshGameServer();
                if (_gatewayIp is not null) _gateway.Add(await PingOnce(ping, _gatewayIp.ToString()));
                var targets = Targets.Length > 0 ? Targets : new[] { "1.1.1.1" };
                foreach (var t in targets.Take(5))
                    _targets.GetOrAdd(t, _ => new PingWindow(30)).Add(await PingOnce(ping, t));
                foreach (var k in _targets.Keys.Except(targets)) _targets.TryRemove(k, out _);
                if (_gameServer is not null) _game.Add(await PingOnce(ping, _gameServer.ToString()));

                GatewayStats = _gatewayIp is null ? null : _gateway.Stats();
                InternetStats = _targets.TryGetValue(targets[0], out var w) ? w.Stats() : null;
                GameStats = _gameServer is null ? null : _game.Stats();
                // Beaucoup de serveurs de jeu ignorent le ping : on ne les juge pas sur 100 % de perte.
                var gameForDiag = GameStats is { LossPct: < 100 } ? GameStats : null;
                Diagnosis = NetworkAdvisor.Diagnose(GatewayStats, InternetStats, gameForDiag, IsWifi, Wifi?.SignalPct);
            }
            catch (Exception ex) { _log.LogDebug("Ping : {Msg}", ex.Message); }
            try { await Task.Delay(2000, ct); } catch { break; }
        }
    }

    private static async Task<double?> PingOnce(Ping p, string host)
    {
        try
        {
            var r = await p.SendPingAsync(host, 1000);
            return r.Status == IPStatus.Success ? r.RoundtripTime : null;
        }
        catch { return null; }
    }

    private DateTime _linkAt;
    private void RefreshLink()
    {
        if (DateTime.UtcNow - _linkAt < TimeSpan.FromSeconds(10)) return;
        _linkAt = DateTime.UtcNow;
        var nic = ActiveInterface();
        IsWifi = nic?.NetworkInterfaceType == NetworkInterfaceType.Wireless80211;
        _gatewayIp = nic?.GetIPProperties().GatewayAddresses
            .Select(g => g.Address).FirstOrDefault(a => a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork && !a.Equals(IPAddress.Any));
        Wifi = IsWifi ? Wlan.Current() : null;
    }

    private static NetworkInterface? ActiveInterface() =>
        NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up
                        && n.NetworkInterfaceType is NetworkInterfaceType.Ethernet or NetworkInterfaceType.Wireless80211 or NetworkInterfaceType.GigabitEthernet
                        && n.GetIPProperties().GatewayAddresses.Any(g => !g.Address.Equals(IPAddress.Any))
                        && !n.Description.Contains("Virtual", StringComparison.OrdinalIgnoreCase)
                        && !n.Description.Contains("VPN", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(n => n.Speed).FirstOrDefault();

    // ------------------------------------------------------------ relevé périodique

    /// <summary>Appelé à chaque cycle : débits globaux et par processus.</summary>
    public void Sample()
    {
        var now = DateTime.UtcNow;
        long rx = 0, tx = 0;
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (n.OperationalStatus != OperationalStatus.Up || n.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            try { var s = n.GetIPStatistics(); rx += s.BytesReceived; tx += s.BytesSent; } catch { }
        }
        if (_lastStatAt != default)
        {
            var secs = Math.Max(0.5, (now - _lastStatAt).TotalSeconds);
            RxPerSec = Math.Max(0, (rx - _lastRx) / secs);
            TxPerSec = Math.Max(0, (tx - _lastTx) / secs);
        }
        _lastRx = rx; _lastTx = tx; _lastStatAt = now;

        var top = _bw.Drain(now);
        LastTop = top;
        LastNetByPid = top.ToDictionary(x => x.Pid, x => x.RxPerSec + x.TxPerSec);
    }

    public JsonObject ToJson(Func<int, string?> pidName)
    {
        static JsonObject? P(PingStats? s, string? label = null) => s is null ? null : new JsonObject
        {
            ["host"] = label, ["avg"] = s.AvgMs, ["jitter"] = s.JitterMs, ["loss"] = s.LossPct, ["min"] = s.MinMs, ["max"] = s.MaxMs,
        };
        var nic = ActiveInterface();
        var link = new JsonObject
        {
            ["type"] = IsWifi ? "wifi" : nic is null ? null : "ethernet",
            ["name"] = nic?.Description,
            ["speed_mbps"] = nic is null ? null : nic.Speed / 1_000_000,
        };
        if (Wifi is { } w)
        {
            link["ssid"] = w.Ssid; link["signal"] = w.SignalPct; link["rx_mbps"] = w.RxMbps; link["tx_mbps"] = w.TxMbps;
            link["phy"] = w.Phy; link["channel"] = w.Channel; link["band"] = w.Band;
        }
        var targets = new JsonArray(_targets.Select(kv => (JsonNode)P(kv.Value.Stats(), kv.Key)!).ToArray());
        var top = new JsonArray(LastTop.Take(8)
            .Select(x => (name: pidName(x.Pid) ?? $"pid {x.Pid}", x.Rx, x.Tx))
            .GroupBy(x => x.name).Select(g => (JsonNode)new JsonObject
            {
                ["name"] = Collector.Trunc(g.Key, 64), ["rx"] = Math.Round(g.Sum(x => x.Rx)), ["tx"] = Math.Round(g.Sum(x => x.Tx)),
            }).ToArray());
        return new JsonObject
        {
            ["link"] = link,
            ["gateway"] = P(GatewayStats, _gatewayIp?.ToString()),
            ["targets"] = targets,
            ["game_server"] = P(GameStats, _gameServer?.ToString()),
            ["diagnosis"] = Diagnosis is null ? null : new JsonObject { ["verdict"] = Diagnosis.Verdict.ToString(), ["message"] = Diagnosis.Message },
            ["top"] = top,
        };
    }

    public void Dispose()
    {
        _cts?.Cancel();
        try { _etw?.Dispose(); } catch { }
    }
}
