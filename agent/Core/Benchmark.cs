using System.Diagnostics;
using System.Security.Cryptography;

namespace PcMonitor.Core;

/// <summary>
/// Benchmarks CPU / mémoire reproductibles. Les scores sont des unités relatives
/// (plus = mieux), comparables entre les machines qui exécutent cette même version.
/// </summary>
public static class CpuBenchmark
{
    /// <summary>Travail mixte : SHA-256 (entier) + Mandelbrot (flottant) + tri (branches/cache).</summary>
    public static long WorkUnit(int seed)
    {
        Span<byte> buf = stackalloc byte[4096];
        var rnd = new Random(seed);
        rnd.NextBytes(buf);
        Span<byte> hash = stackalloc byte[32];
        for (int i = 0; i < 64; i++)
        {
            SHA256.HashData(buf, hash);
            hash.CopyTo(buf[(i % 128 * 32)..]);
        }

        long it = 0;
        for (int py = 0; py < 48; py++)
            for (int px = 0; px < 48; px++)
            {
                double x0 = px / 48.0 * 3.5 - 2.5, y0 = py / 48.0 * 2 - 1, x = 0, y = 0;
                int k = 0;
                while (x * x + y * y <= 4 && k < 256) { var xt = x * x - y * y + x0; y = 2 * x * y + y0; x = xt; k++; }
                it += k;
            }

        var arr = new int[2048];
        for (int i = 0; i < arr.Length; i++) arr[i] = rnd.Next();
        Array.Sort(arr);
        return it + hash[0] + arr[0] % 7;
    }

    /// <summary>Unités de travail par seconde sur un thread.</summary>
    public static double SingleThread(TimeSpan duration, CancellationToken ct = default)
    {
        var sw = Stopwatch.StartNew();
        long n = 0, sink = 0;
        while (sw.Elapsed < duration && !ct.IsCancellationRequested) { sink += WorkUnit((int)n); n++; }
        GC.KeepAlive(sink);
        return n / sw.Elapsed.TotalSeconds;
    }

    /// <summary>Unités de travail par seconde sur tous les cœurs logiques.</summary>
    public static double MultiThread(TimeSpan duration, CancellationToken ct = default)
    {
        int threads = Environment.ProcessorCount;
        long total = 0;
        var sw = Stopwatch.StartNew();
        Parallel.For(0, threads, new ParallelOptions { MaxDegreeOfParallelism = threads, CancellationToken = ct }, t =>
        {
            long n = 0, sink = 0;
            while (sw.Elapsed < duration && !ct.IsCancellationRequested) { sink += WorkUnit(t * 100000 + (int)n); n++; }
            GC.KeepAlive(sink);
            Interlocked.Add(ref total, n);
        });
        return total / sw.Elapsed.TotalSeconds;
    }
}

public static class MemoryBenchmark
{
    /// <summary>Bande passante de copie mémoire (Go/s), tous cœurs.</summary>
    public static unsafe double CopyBandwidth(int megabytes = 512, int passes = 6)
    {
        int threads = Math.Max(1, Math.Min(Environment.ProcessorCount, 16));
        long bytesPerThread = (long)megabytes * 1024 * 1024 / threads / 2;
        var src = new byte[threads][];
        var dst = new byte[threads][];
        for (int t = 0; t < threads; t++) { src[t] = new byte[bytesPerThread]; dst[t] = new byte[bytesPerThread]; Array.Fill(src[t], (byte)t); }

        double best = 0;
        for (int p = 0; p < passes; p++)
        {
            var sw = Stopwatch.StartNew();
            Parallel.For(0, threads, t =>
            {
                fixed (byte* s = src[t]) fixed (byte* d = dst[t])
                    Buffer.MemoryCopy(s, d, bytesPerThread, bytesPerThread);
            });
            var gbps = 2.0 * bytesPerThread * threads / sw.Elapsed.TotalSeconds / 1e9; // lecture + écriture
            best = Math.Max(best, gbps);
        }
        return Math.Round(best, 1);
    }
}
