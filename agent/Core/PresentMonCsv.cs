using System.Globalization;

namespace PcMonitor.Core;

/// <summary>Une ligne PresentMon décodée.</summary>
public readonly record struct PresentRow(string Application, int ProcessId, string? PresentMode, FrameSample Frame);

/// <summary>
/// Lecteur de la sortie CSV de PresentMon (--output_stdout). L'en-tête est lu
/// dynamiquement : compatible avec les métriques 1.x, 2.x et par défaut (2.4+).
/// </summary>
public sealed class PresentMonCsvParser
{
    private static readonly string[] FrameTimeCols = { "MsBetweenPresents", "msBetweenPresents", "FrameTime", "MsBetweenAppStart" };
    private static readonly string[] GpuBusyCols = { "MsGPUBusy", "GPUBusy", "msGPUActive" };
    private static readonly string[] CpuBusyCols = { "MsCPUBusy", "CPUBusy" };

    private int _app = -1, _pid = -1, _mode = -1, _ft = -1, _gpu = -1, _cpu = -1, _width;
    public bool HasHeader { get; private set; }

    /// <summary>Traite une ligne ; renvoie true et la ligne si c'est une image valide.</summary>
    public bool TryParse(string? line, out PresentRow row)
    {
        row = default;
        if (string.IsNullOrWhiteSpace(line)) return false;
        var cols = line.Split(',');

        if (cols[0] == "Application")
        {
            ReadHeader(cols);
            return false;
        }
        if (!HasHeader || cols.Length < _width) return false;

        if (!int.TryParse(cols[_pid], NumberStyles.Integer, CultureInfo.InvariantCulture, out var pid)) return false;
        var ft = Num(cols, _ft);
        if (ft is null || ft <= 0) return false;

        row = new PresentRow(
            cols[_app],
            pid,
            _mode >= 0 ? cols[_mode] : null,
            new FrameSample(ft.Value, Num(cols, _gpu), Num(cols, _cpu)));
        return true;
    }

    private void ReadHeader(string[] cols)
    {
        int Find(params string[] names)
        {
            foreach (var n in names)
            {
                var i = Array.FindIndex(cols, c => string.Equals(c.Trim(), n, StringComparison.OrdinalIgnoreCase));
                if (i >= 0) return i;
            }
            return -1;
        }
        _app = Find("Application");
        _pid = Find("ProcessID");
        _mode = Find("PresentMode");
        _ft = Find(FrameTimeCols);
        _gpu = Find(GpuBusyCols);
        _cpu = Find(CpuBusyCols);
        _width = new[] { _app, _pid, _mode, _ft, _gpu, _cpu }.Max() + 1;
        HasHeader = _app >= 0 && _pid >= 0 && _ft >= 0;
    }

    private static double? Num(string[] cols, int idx)
    {
        if (idx < 0 || idx >= cols.Length) return null;
        return double.TryParse(cols[idx], NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && !double.IsNaN(v) ? v : null;
    }

    /// <summary>Mode « plein écran » (flip matériel) : signe fort que c'est un jeu.</summary>
    public static bool IsFullscreenLike(string? presentMode) =>
        presentMode is not null && presentMode.StartsWith("Hardware", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Plein écran « exclusif » (Legacy Flip / Copy to front buffer) : le jeu possède l'écran,
    /// aucune fenêtre (overlay compris) ne peut s'afficher par-dessus sans injection.
    /// </summary>
    public static bool IsExclusiveFullscreen(string? presentMode) =>
        presentMode is not null && presentMode.StartsWith("Hardware: Legacy", StringComparison.OrdinalIgnoreCase);
}
