using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>
/// Côté service : diffuse les mesures en local (named pipe) à l'overlay de la session
/// utilisateur. Le pipe est en sortie seule (Out) : un client ne peut rien envoyer au service.
/// </summary>
public sealed class OverlayBroadcaster : IDisposable
{
    public const string PipeName = "PcMonitorAgent.Overlay.v2";
    private readonly ILogger _log;
    private readonly List<NamedPipeServerStream> _clients = new();
    private readonly object _lock = new();
    private readonly CancellationTokenSource _cts = new();

    public const string PresencePipe = "PcMonitorAgent.Presence.v2";
    private long _idleSeconds = -1;
    private DateTime _presenceAt;

    public int Clients { get { lock (_lock) return _clients.Count; } }

    /// <summary>Inactivité clavier/souris de l'utilisateur (secondes), null si inconnue.</summary>
    public long? IdleSeconds => DateTime.UtcNow - _presenceAt < TimeSpan.FromSeconds(30) && _idleSeconds >= 0 ? _idleSeconds : null;

    public OverlayBroadcaster(ILogger log) => _log = log;

    public void Start()
    {
        _ = Task.Run(AcceptLoop);
        _ = Task.Run(PresenceLoop);
    }

    /// <summary>L'overlay (session utilisateur) envoie seulement un entier : les secondes d'inactivité.</summary>
    private async Task PresenceLoop()
    {
        while (!_cts.IsCancellationRequested)
        {
            try
            {
                using var p = NamedPipeServerStreamAcl.Create(PresencePipe, PipeDirection.In, 1, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous, 1024, 0, Security());
                await p.WaitForConnectionAsync(_cts.Token);
                using var reader = new StreamReader(p, Encoding.UTF8);
                while (!_cts.IsCancellationRequested)
                {
                    var line = await reader.ReadLineAsync(_cts.Token);
                    if (line is null) break;
                    if (line.Length <= 12 && long.TryParse(line, out var idle) && idle is >= 0 and < 100_000_000)
                    {
                        _idleSeconds = idle;
                        _presenceAt = DateTime.UtcNow;
                    }
                }
            }
            catch (OperationCanceledException) { break; }
            catch (Exception ex)
            {
                _log.LogDebug("Pipe présence : {M}", ex.Message);
                try { await Task.Delay(2000, _cts.Token); } catch { break; }
            }
        }
    }

    private static PipeSecurity Security()
    {
        var s = new PipeSecurity();
        s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.InteractiveSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));
        return s;
    }

    private async Task AcceptLoop()
    {
        while (!_cts.IsCancellationRequested)
        {
            NamedPipeServerStream? p = null;
            try
            {
                p = NamedPipeServerStreamAcl.Create(PipeName, PipeDirection.Out, 4, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous, 0, 64 * 1024, Security());
                await p.WaitForConnectionAsync(_cts.Token);
                lock (_lock) _clients.Add(p);
            }
            catch (OperationCanceledException) { p?.Dispose(); break; }
            catch (Exception ex)
            {
                p?.Dispose();
                _log.LogDebug("Pipe overlay : {M}", ex.Message);
                try { await Task.Delay(2000, _cts.Token); } catch { break; }
            }
        }
    }

    /// <summary>Envoie un message JSON (une ligne) à tous les overlays connectés.</summary>
    public void Broadcast(JsonObject msg)
    {
        var bytes = Encoding.UTF8.GetBytes(msg.ToJsonString() + "\n");
        lock (_lock)
        {
            for (int i = _clients.Count - 1; i >= 0; i--)
            {
                try { _clients[i].Write(bytes); _clients[i].Flush(); }
                catch { _clients[i].Dispose(); _clients.RemoveAt(i); }
            }
        }
    }

    public void Dispose()
    {
        _cts.Cancel();
        lock (_lock) { foreach (var c in _clients) c.Dispose(); _clients.Clear(); }
    }
}

/// <summary>
/// Overlay en jeu (session utilisateur) : fenêtre transparente, au premier plan, qui ne
/// capte ni la souris ni le clavier. Fonctionne en plein écran fenêtré / sans bordure
/// (mode par défaut de la plupart des jeux récents). Ctrl+Maj+F10 pour afficher/masquer.
/// N'injecte RIEN dans le jeu : compatible avec les anti-triches.
/// </summary>
public sealed class OverlayForm : Form
{
    private const int HotkeyId = 0x5043;
    private JsonObject? _data;
    private DateTime _dataAt;
    private bool _userHidden;
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 250 };
    private readonly Font _big = new("Segoe UI Semibold", 26f, FontStyle.Bold, GraphicsUnit.Pixel);
    private readonly Font _small = new("Segoe UI", 12f, GraphicsUnit.Pixel);
    private readonly Font _label = new("Segoe UI Semibold", 11f, GraphicsUnit.Pixel);

    public OverlayForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(16, 16);
        Size = new Size(230, 196);
        BackColor = Color.FromArgb(10, 12, 20);
        Opacity = 0.88;
        DoubleBuffered = true;
        _timer.Tick += (_, _) => Refresh_();
        _timer.Start();
        _tray = new NotifyIcon
        {
            Icon = SafeIcon(), Text = "PC Monitor", Visible = true,
            ContextMenuStrip = new ContextMenuStrip(),
        };
        _tray.ContextMenuStrip.Items.Add("Afficher / masquer l'overlay (Ctrl+Maj+F10)", null, (_, _) => { _userHidden = !_userHidden; Refresh_(); });
        _tray.ContextMenuStrip.Items.Add("Quitter l'overlay", null, (_, _) => { _tray.Visible = false; Application.Exit(); });
        _ = Task.Run(PipeLoop);
        _ = Task.Run(PresenceLoop);
    }

    private readonly NotifyIcon _tray;

    private static Icon SafeIcon()
    {
        try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application; }
        catch { return SystemIcons.Application; }
    }

    /// <summary>Envoie l'inactivité de la session (GetLastInputInfo) au service toutes les 5 s.</summary>
    private async Task PresenceLoop()
    {
        while (!IsDisposed)
        {
            try
            {
                using var pipe = new NamedPipeClientStream(".", OverlayBroadcaster.PresencePipe, PipeDirection.Out);
                await pipe.ConnectAsync(5000);
                using var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true };
                while (!IsDisposed)
                {
                    var lii = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>() };
                    long idle = GetLastInputInfo(ref lii) ? unchecked((uint)Environment.TickCount - lii.dwTime) / 1000 : 0;
                    await writer.WriteLineAsync(idle.ToString());
                    await Task.Delay(5000);
                }
            }
            catch { await Task.Delay(5000); }
        }
    }

    private void Notify(JsonNode? title, JsonNode? body)
    {
        string T(JsonNode? n, int max) { try { var v = n?.GetValue<string>() ?? ""; return v.Length > max ? v[..max] : v; } catch { return ""; } }
        var t = T(title, 63); var b = T(body, 250);
        if (t.Length == 0) return;
        try { BeginInvoke(() => _tray.ShowBalloonTip(10000, t, b.Length > 0 ? b : " ", ToolTipIcon.Info)); } catch { }
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            // WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE
            cp.ExStyle |= 0x80000 | 0x20 | 0x80 | 0x8 | 0x8000000;
            return cp;
        }
    }

    protected override bool ShowWithoutActivation => true;

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        RegisterHotKey(Handle, HotkeyId, 0x0002 | 0x0004 | 0x4000 /* Ctrl+Shift, no repeat */, (uint)Keys.F10);
        var r = Region.FromHrgn(CreateRoundRectRgn(0, 0, Width + 1, Height + 1, 18, 18));
        Region = r;
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0312 && m.WParam == HotkeyId) { _userHidden = !_userHidden; Refresh_(); }
        base.WndProc(ref m);
    }

    private async Task PipeLoop()
    {
        while (!IsDisposed)
        {
            try
            {
                using var pipe = new NamedPipeClientStream(".", OverlayBroadcaster.PipeName, PipeDirection.In);
                await pipe.ConnectAsync(5000);
                using var reader = new StreamReader(pipe, Encoding.UTF8);
                string? line;
                while ((line = await reader.ReadLineAsync()) is not null)
                {
                    if (line.Length > 256 * 1024) continue;
                    JsonNode? n;
                    try { n = JsonNode.Parse(line); } catch { continue; }
                    if (n is not JsonObject o) continue;
                    var type = o["type"]?.GetValue<string>();
                    if (type == "stats") { _data = o; _dataAt = DateTime.UtcNow; }
                    else if (type == "steam_install") OpenSteamInstall(o["appid"]);
                    else if (type == "notify") Notify(o["title"], o["body"]);
                }
            }
            catch { await Task.Delay(3000); }
        }
    }

    /// <summary>Demande à Steam (session utilisateur) d'installer un jeu : Steam affiche sa propre confirmation.</summary>
    private static void OpenSteamInstall(JsonNode? appid)
    {
        long id;
        try { id = appid?.GetValue<long>() ?? 0; } catch { return; }
        if (id is < 1 or > 100_000_000) return;
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo($"steam://install/{id}") { UseShellExecute = true }); }
        catch { }
    }

    private void Refresh_()
    {
        bool fresh = _data is not null && DateTime.UtcNow - _dataAt < TimeSpan.FromSeconds(6);
        bool inGame = fresh && _data!["game"] is JsonObject;
        bool show = inGame && !_userHidden;
        if (show != Visible) { if (show) Show(); else Hide(); }
        if (show) Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
        var d = _data;
        if (d?["game"] is not JsonObject game) return;
        var s = d["summary"] as JsonObject;

        using var accent = new SolidBrush(Color.FromArgb(0, 212, 255));
        using var dim = new SolidBrush(Color.FromArgb(150, 160, 180));
        using var white = new SolidBrush(Color.FromArgb(240, 244, 255));
        using var warn = new SolidBrush(Color.FromArgb(255, 176, 32));
        using var crit = new SolidBrush(Color.FromArgb(255, 69, 96));

        double Num(JsonNode? n) { try { return n?.GetValue<double>() ?? double.NaN; } catch { return double.NaN; } }
        string F(double v, string unit, int digits = 0) => double.IsNaN(v) ? "—" : v.ToString("F" + digits) + unit;
        Brush TempBrush(double t) => t >= 90 ? crit : t >= 80 ? warn : white;

        var fps = Num(game["fps"]);
        g.DrawString(F(fps, ""), _big, accent, 12, 6);
        g.DrawString("FPS", _label, dim, 14 + g.MeasureString(F(fps, ""), _big).Width, 20);
        g.DrawString($"1 % {F(Num(game["low1_fps"]), "")}   0,1 % {F(Num(game["low01_fps"]), "")}", _small, dim, 12, 40);

        // Mini graphe des frametimes
        if (game["frametimes"] is JsonArray fts && fts.Count > 2)
        {
            var vals = fts.Select(x => Num(x)).Where(v => !double.IsNaN(v)).ToArray();
            var rect = new RectangleF(12, 60, Width - 24, 34);
            double max = Math.Max(20, vals.Max() * 1.1);
            using var pen = new Pen(Color.FromArgb(0, 212, 255), 1.5f);
            using var spike = new Pen(Color.FromArgb(255, 69, 96), 1.5f);
            var pts = vals.Select((v, i) => new PointF(rect.Left + rect.Width * i / (vals.Length - 1), rect.Bottom - (float)(v / max) * rect.Height)).ToArray();
            g.DrawLines(pen, pts);
            double median = vals.OrderBy(v => v).ElementAt(vals.Length / 2);
            for (int i = 0; i < vals.Length; i++)
                if (vals[i] > median * 2 && vals[i] - median > 8) g.DrawLine(spike, pts[i].X, rect.Bottom, pts[i].X, pts[i].Y);
        }

        float y = 102;
        void Row(string label, string value, Brush b)
        {
            g.DrawString(label, _label, dim, 12, y);
            var w = g.MeasureString(value, _small).Width;
            g.DrawString(value, _small, b, Width - 12 - w, y);
            y += 18;
        }
        var cpuT = Num(s?["cpu_temp"]); var gpuT = Num(s?["gpu_temp"]);
        Row("CPU", $"{F(Num(s?["cpu_load"]), " %")}  ·  {F(cpuT, " °C")}", TempBrush(cpuT));
        Row("GPU", $"{F(Num(s?["gpu_load"]), " %")}  ·  {F(gpuT, " °C")}", TempBrush(gpuT));
        Row("VRAM", $"{F(Num(s?["vram_used"]) / 1024, " Go", 1)} / {F(Num(s?["vram_total"]) / 1024, " Go", 1)}", white);
        var ping = Num(s?["ping_ms"]);
        Row("Ping", F(ping, " ms"), ping > 100 ? warn : white);
        var bn = game["bottleneck"]?.GetValue<string>() switch { "gpu" => "limité par le GPU", "cpu" => "limité par le CPU", "capped" => "FPS plafonnés", "balanced" => "équilibré", _ => "…" };
        Row("Analyse", bn, dim);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { _timer.Dispose(); _big.Dispose(); _small.Dispose(); _label.Dispose(); _tray.Visible = false; _tray.Dispose(); }
        try { UnregisterHotKey(Handle, HotkeyId); } catch { }
        base.Dispose(disposing);
    }

    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint mods, uint vk);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);

    [StructLayout(LayoutKind.Sequential)] private struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
}
