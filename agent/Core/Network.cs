namespace PcMonitor.Core;

/// <summary>Statistiques glissantes de ping (null = paquet perdu).</summary>
public sealed class PingWindow
{
    private readonly Queue<double?> _q = new();
    private readonly int _size;

    public PingWindow(int size = 30) => _size = size;

    public void Add(double? rttMs)
    {
        _q.Enqueue(rttMs);
        while (_q.Count > _size) _q.Dequeue();
    }

    public int Count => _q.Count;

    public PingStats Stats()
    {
        var all = _q.ToArray();
        var ok = all.Where(x => x.HasValue).Select(x => x!.Value).ToArray();
        double? avg = ok.Length > 0 ? ok.Average() : null;
        double? jitter = null;
        if (ok.Length >= 2)
        {
            double s = 0;
            for (int i = 1; i < ok.Length; i++) s += Math.Abs(ok[i] - ok[i - 1]);
            jitter = s / (ok.Length - 1);
        }
        double loss = all.Length == 0 ? 0 : 100.0 * (all.Length - ok.Length) / all.Length;
        return new PingStats(
            avg is null ? null : Math.Round(avg.Value, 1),
            jitter is null ? null : Math.Round(jitter.Value, 1),
            Math.Round(loss, 1),
            ok.Length > 0 ? ok.Min() : null,
            ok.Length > 0 ? ok.Max() : null,
            all.Length);
    }
}

public sealed record PingStats(double? AvgMs, double? JitterMs, double LossPct, double? MinMs, double? MaxMs, int Samples)
{
    public bool IsBad(double pingLimit = 150, double lossLimit = 5, double jitterLimit = 30) =>
        Samples >= 5 && (LossPct >= lossLimit || AvgMs > pingLimit || JitterMs > jitterLimit);
}

public enum NetVerdict { Ok, LocalWifi, LocalWired, Isp, GameServer, Unknown }

public sealed record NetDiagnosis(NetVerdict Verdict, string Message);

/// <summary>
/// Diagnostic : on compare la box (passerelle), Internet (cible fixe) et le serveur de jeu.
/// Si même la box est instable, le problème est local (souvent le Wi-Fi).
/// </summary>
public static class NetworkAdvisor
{
    public static NetDiagnosis Diagnose(PingStats? gateway, PingStats? internet, PingStats? gameServer,
                                        bool isWifi, int? wifiSignalPct)
    {
        bool gwBad = gateway is not null && gateway.Samples >= 5 &&
                     (gateway.LossPct >= 2 || gateway.JitterMs > 15 || gateway.AvgMs > 30);
        bool netBad = internet is not null && internet.IsBad();
        bool gameBad = gameServer is not null && gameServer.IsBad();

        if (gwBad)
        {
            if (isWifi)
            {
                var sig = wifiSignalPct is int s ? $" (signal {s} %)" : "";
                var tip = wifiSignalPct is int w && w < 60
                    ? "Le signal est faible : rapproche le PC du routeur, passe en 5 GHz/6 GHz ou, idéalement, branche un câble Ethernet."
                    : "Le Wi-Fi est instable malgré un signal correct : interférences probables. Change de canal, passe en 5 GHz/6 GHz ou utilise un câble Ethernet.";
                return new(NetVerdict.LocalWifi, $"La liaison avec la box est instable{sig}. {tip}");
            }
            return new(NetVerdict.LocalWired, "La liaison avec la box est instable alors que le PC est câblé : vérifie le câble, le port ou redémarre la box.");
        }
        if (netBad)
            return new(NetVerdict.Isp, "La box répond bien mais Internet est dégradé : le problème vient probablement du fournisseur d'accès ou d'une saturation de la ligne (téléchargements, streaming…).");
        if (gameBad)
            return new(NetVerdict.GameServer, "Internet va bien mais le serveur du jeu répond mal : problème côté serveur ou routage. Essaie une autre région de serveur.");
        if (gateway is null && internet is null && gameServer is null)
            return new(NetVerdict.Unknown, "Pas encore assez de mesures.");
        return new(NetVerdict.Ok, "Connexion stable.");
    }
}

/// <summary>Débit par processus sur une fenêtre glissante (octets cumulés depuis le dernier relevé).</summary>
public sealed class BandwidthTracker
{
    private readonly object _lock = new();
    private Dictionary<int, (long rx, long tx)> _acc = new();
    private DateTime _since = DateTime.UtcNow;

    public void Add(int pid, long bytes, bool received)
    {
        lock (_lock)
        {
            _acc.TryGetValue(pid, out var v);
            _acc[pid] = received ? (v.rx + bytes, v.tx) : (v.rx, v.tx + bytes);
        }
    }

    /// <summary>Renvoie les débits (octets/s) depuis le dernier appel et remet à zéro.</summary>
    public IReadOnlyList<(int Pid, double RxPerSec, double TxPerSec)> Drain(DateTime now)
    {
        Dictionary<int, (long rx, long tx)> snap;
        DateTime since;
        lock (_lock)
        {
            snap = _acc;
            since = _since;
            _acc = new();
            _since = now;
        }
        var secs = Math.Max(0.5, (now - since).TotalSeconds);
        return snap.Select(kv => (kv.Key, kv.Value.rx / secs, kv.Value.tx / secs))
                   .OrderByDescending(x => x.Item2 + x.Item3).ToList();
    }
}

public static class IpUtil
{
    /// <summary>Adresse publique (exclut privé, loopback, lien local, multicast, CGNAT).</summary>
    public static bool IsPublic(System.Net.IPAddress ip)
    {
        if (System.Net.IPAddress.IsLoopback(ip)) return false;
        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 10 || b[0] == 127 || b[0] == 0 || b[0] >= 224) return false;
            if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return false;
            if (b[0] == 192 && b[1] == 168) return false;
            if (b[0] == 169 && b[1] == 254) return false;
            if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return false;
            return true;
        }
        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast) return false;
            var b = ip.GetAddressBytes();
            if ((b[0] & 0xFE) == 0xFC) return false; // ULA fc00::/7
            return true;
        }
        return false;
    }
}
