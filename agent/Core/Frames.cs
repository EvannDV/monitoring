namespace PcMonitor.Core;

/// <summary>Une image rendue (valeurs PresentMon, en millisecondes).</summary>
public readonly record struct FrameSample(double FrameTimeMs, double? GpuBusyMs = null, double? CpuBusyMs = null);

public enum Bottleneck { Unknown, Gpu, Cpu, Balanced, Capped }

public static class BottleneckNames
{
    public static string ToKey(this Bottleneck b) => b switch
    {
        Bottleneck.Gpu => "gpu",
        Bottleneck.Cpu => "cpu",
        Bottleneck.Balanced => "balanced",
        Bottleneck.Capped => "capped",
        _ => "unknown",
    };
}

/// <summary>
/// Histogramme de frametimes : percentiles exacts à 0,05 ms près sans garder
/// chaque image en mémoire (une session de 3 h à 300 FPS = 3,2 M d'images).
/// </summary>
public sealed class FrametimeHistogram
{
    private const double FineStep = 0.05;     // 0..200 ms par pas de 0,05 ms
    private const int FineBins = 4000;
    private const double CoarseStep = 1.0;    // 200..2200 ms par pas de 1 ms
    private const int CoarseBins = 2000;

    private readonly long[] _bins = new long[FineBins + CoarseBins + 1];
    public long Count { get; private set; }
    public double SumMs { get; private set; }
    public double MaxMs { get; private set; }

    public void Add(double ms)
    {
        if (!(ms > 0) || double.IsInfinity(ms)) return;
        int idx = ms < FineBins * FineStep
            ? (int)(ms / FineStep)
            : FineBins + Math.Min(CoarseBins, (int)((ms - FineBins * FineStep) / CoarseStep));
        _bins[idx]++;
        Count++;
        SumMs += ms;
        if (ms > MaxMs) MaxMs = ms;
    }

    /// <summary>Frametime au percentile p (0..100), borne haute du bac.</summary>
    public double Percentile(double p)
    {
        if (Count == 0) return double.NaN;
        long target = (long)Math.Ceiling(Count * Math.Clamp(p, 0, 100) / 100.0);
        if (target < 1) target = 1;
        long acc = 0;
        for (int i = 0; i < _bins.Length; i++)
        {
            acc += _bins[i];
            if (acc >= target)
            {
                double upper = i < FineBins ? (i + 1) * FineStep : FineBins * FineStep + (i - FineBins + 1) * CoarseStep;
                return Math.Min(upper, MaxMs);
            }
        }
        return MaxMs;
    }

    public double AvgFps => SumMs > 0 ? Count * 1000.0 / SumMs : 0;

    /// <summary>« 1 % low » : FPS correspondant au 99e percentile des frametimes.</summary>
    public double LowFps(double pct) => Count == 0 ? 0 : 1000.0 / Percentile(100 - pct);
}

/// <summary>
/// Détecte les saccades : une image plus de 2× plus longue que la médiane des
/// 32 précédentes, et au moins 8 ms au-dessus (évite les faux positifs à 400 FPS).
/// </summary>
public sealed class StutterDetector
{
    private readonly double[] _ring = new double[32];
    private readonly double[] _scratch = new double[32];
    private int _n, _pos;
    public int Count { get; private set; }

    public bool Add(double ms)
    {
        bool stutter = false;
        if (_n >= 8)
        {
            Array.Copy(_ring, _scratch, _n);
            Array.Sort(_scratch, 0, _n);
            double median = _scratch[_n / 2];
            if (ms > median * 2 && ms - median > 8)
            {
                stutter = true;
                Count++;
            }
        }
        _ring[_pos] = ms;
        _pos = (_pos + 1) % _ring.Length;
        if (_n < _ring.Length) _n++;
        return stutter;
    }
}

/// <summary>
/// Goulot d'étranglement via « GPU Busy » (méthode Intel PresentMon) : si le GPU
/// travaille pendant presque toute la durée de l'image, c'est lui qui limite ;
/// sinon le GPU attend le CPU (ou un limiteur de FPS).
/// </summary>
public sealed class BottleneckTracker
{
    public long Frames { get; private set; }
    public long FramesWithGpu { get; private set; }
    public long GpuBound { get; private set; }

    public void Add(in FrameSample f)
    {
        Frames++;
        if (f.GpuBusyMs is double g && g >= 0 && f.FrameTimeMs > 0)
        {
            FramesWithGpu++;
            if (g >= 0.85 * f.FrameTimeMs) GpuBound++;
        }
    }

    public double GpuBoundPct => FramesWithGpu == 0 ? double.NaN : 100.0 * GpuBound / FramesWithGpu;

    public Bottleneck Verdict(double? fpsCap)
    {
        if (Frames < 100 || FramesWithGpu < Frames / 2) return Bottleneck.Unknown;
        double pct = GpuBoundPct;
        if (pct >= 70) return Bottleneck.Gpu;
        if (fpsCap is not null) return Bottleneck.Capped;
        if (pct <= 35) return Bottleneck.Cpu;
        return Bottleneck.Balanced;
    }
}

public static class FpsCapDetector
{
    private static readonly double[] CommonCaps =
        { 30, 48, 50, 60, 72, 75, 90, 100, 120, 141, 144, 160, 165, 170, 180, 200, 237, 240, 280, 300, 360, 480, 500 };

    /// <summary>
    /// Renvoie le plafond de FPS si l'image est verrouillée (V-Sync, limiteur, Reflex…) :
    /// médiane proche d'une valeur courante ET très faible dispersion.
    /// </summary>
    public static double? Detect(FrametimeHistogram h)
    {
        if (h.Count < 300) return null;
        double p25 = h.Percentile(25), p50 = h.Percentile(50), p75 = h.Percentile(75);
        if (!(p50 > 0)) return null;
        double fps = 1000.0 / p50;
        if ((p75 - p25) / p50 > 0.06) return null;
        foreach (var cap in CommonCaps)
            if (Math.Abs(fps - cap) / cap < 0.03) return cap;
        return null;
    }
}

/// <summary>Accumulateur d'une session de jeu (résumé + courbes compactes).</summary>
public sealed class SessionAccumulator
{
    public FrametimeHistogram Histogram { get; } = new();
    public StutterDetector Stutters { get; } = new();
    public BottleneckTracker Bottleneck { get; } = new();

    // Par seconde : nombre d'images et pire frametime (garde les pics visibles).
    private readonly List<float> _fpsPerSec = new();
    private readonly List<float> _maxFtPerSec = new();
    private double _secAccMs;
    private int _secFrames;
    private double _secMax;

    public void Add(in FrameSample f)
    {
        if (!(f.FrameTimeMs > 0) || f.FrameTimeMs > 5000) return;
        Histogram.Add(f.FrameTimeMs);
        Stutters.Add(f.FrameTimeMs);
        Bottleneck.Add(f);

        _secAccMs += f.FrameTimeMs;
        _secFrames++;
        if (f.FrameTimeMs > _secMax) _secMax = f.FrameTimeMs;
        while (_secAccMs >= 1000)
        {
            _fpsPerSec.Add(_secFrames);
            _maxFtPerSec.Add((float)_secMax);
            _secAccMs -= 1000;
            _secFrames = 0;
            _secMax = 0;
        }
    }

    public IReadOnlyList<float> FpsPerSecond => _fpsPerSec;
    public IReadOnlyList<float> MaxFrametimePerSecond => _maxFtPerSec;

    /// <summary>Réduit une série à maxPoints en agrégeant par blocs (moyenne ou max).</summary>
    public static float[] Downsample(IReadOnlyList<float> src, int maxPoints, bool useMax)
    {
        if (src.Count <= maxPoints) return src.ToArray();
        int block = (int)Math.Ceiling(src.Count / (double)maxPoints);
        var res = new List<float>(maxPoints);
        for (int i = 0; i < src.Count; i += block)
        {
            int end = Math.Min(src.Count, i + block);
            float agg = useMax ? float.MinValue : 0;
            for (int j = i; j < end; j++) agg = useMax ? Math.Max(agg, src[j]) : agg + src[j];
            res.Add(useMax ? agg : agg / (end - i));
        }
        return res.ToArray();
    }

    public FrameSummary Summarize()
    {
        var h = Histogram;
        double? cap = FpsCapDetector.Detect(h);
        return new FrameSummary(
            Frames: h.Count,
            AvgFps: Math.Round(h.AvgFps, 1),
            Low1Fps: Math.Round(h.LowFps(1), 1),
            Low01Fps: Math.Round(h.LowFps(0.1), 1),
            P99FrametimeMs: Math.Round(h.Percentile(99), 2),
            Stutters: Stutters.Count,
            GpuBoundPct: double.IsNaN(Bottleneck.GpuBoundPct) ? null : Math.Round(Bottleneck.GpuBoundPct, 1),
            Bottleneck: Bottleneck.Verdict(cap),
            FpsCap: cap);
    }
}

public sealed record FrameSummary(
    long Frames, double AvgFps, double Low1Fps, double Low01Fps, double P99FrametimeMs,
    int Stutters, double? GpuBoundPct, Bottleneck Bottleneck, double? FpsCap);
