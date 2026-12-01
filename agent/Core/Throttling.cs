namespace PcMonitor.Core;

/// <summary>Raisons de baisse de fréquence (combinables).</summary>
[Flags]
public enum ThrottleReason : short
{
    None = 0,
    Thermal = 1,
    Power = 2,
    Other = 4,
}

public static class Throttling
{
    /// <summary>
    /// CPU : Windows expose « % Performance Limit » (100 = aucune limite).
    /// On ne conclut que sous charge, pour ne pas confondre avec l'économie d'énergie.
    /// </summary>
    public static ThrottleReason Cpu(double? perfLimitPct, double? load, double? temp, double? distanceToTjMax)
    {
        if (perfLimitPct is null || load is null || load < 50 || perfLimitPct >= 97) return ThrottleReason.None;
        bool hot = (distanceToTjMax is double d && d <= 5) || temp >= 95;
        return hot ? ThrottleReason.Thermal : ThrottleReason.Power;
    }

    // Bits NVML (nvmlClocksEventReasons / nvmlClocksThrottleReasons).
    private const ulong SwPowerCap = 0x4, HwSlowdown = 0x8, SwThermal = 0x20, HwThermal = 0x40, HwPowerBrake = 0x80;

    /// <summary>GPU NVIDIA : décode le masque NVML.</summary>
    public static ThrottleReason NvidiaReasons(ulong mask, double? load)
    {
        if (load is not null && load < 50) return ThrottleReason.None; // au repos : non pertinent
        var r = ThrottleReason.None;
        if ((mask & (SwThermal | HwThermal)) != 0) r |= ThrottleReason.Thermal;
        if ((mask & (SwPowerCap | HwPowerBrake)) != 0) r |= ThrottleReason.Power;
        if ((mask & HwSlowdown) != 0 && r == ThrottleReason.None) r |= ThrottleReason.Other;
        return r;
    }

    /// <summary>GPU sans NVML (AMD/Intel) : heuristique température + fréquence.</summary>
    public static ThrottleReason GpuHeuristic(double? load, double? edgeTemp, double? hotspotTemp, double? clock, double? maxSeenClock)
    {
        if (load is null || load < 85) return ThrottleReason.None;
        bool hot = hotspotTemp >= 105 || edgeTemp >= 90;
        bool clockDrop = clock is double c && maxSeenClock is double m && m > 0 && c < m * 0.85;
        return hot && clockDrop ? ThrottleReason.Thermal : ThrottleReason.None;
    }

    public static string Describe(ThrottleReason r) => r switch
    {
        ThrottleReason.None => "aucun",
        ThrottleReason.Thermal => "température",
        ThrottleReason.Power => "limite de puissance",
        ThrottleReason.Thermal | ThrottleReason.Power => "température + puissance",
        _ => "limitation matérielle",
    };
}

/// <summary>Condition qui doit durer N secondes avant de déclencher (évite les alertes sur un pic).</summary>
public sealed class SustainedCondition
{
    private readonly TimeSpan _duration;
    private DateTime? _since;
    private bool _fired;

    public SustainedCondition(TimeSpan duration) => _duration = duration;

    /// <summary>Renvoie true une seule fois quand la condition dure assez longtemps.</summary>
    public bool Update(bool active, DateTime now)
    {
        if (!active) { _since = null; _fired = false; return false; }
        _since ??= now;
        if (!_fired && now - _since.Value >= _duration) { _fired = true; return true; }
        return false;
    }
}

public static class DriverVersions
{
    /// <summary>Version Windows d'un pilote NVIDIA (32.0.15.6094) → version commerciale (560.94).</summary>
    public static string? NvidiaFriendly(string? windowsVersion)
    {
        if (string.IsNullOrWhiteSpace(windowsVersion)) return null;
        var parts = windowsVersion.Split('.');
        if (parts.Length != 4) return null;
        var digits = parts[2] + parts[3].PadLeft(4, '0');
        if (digits.Length < 5 || !digits.All(char.IsDigit)) return null;
        var last5 = digits[^5..];
        return $"{last5[..3]}.{last5[3..]}";
    }
}
