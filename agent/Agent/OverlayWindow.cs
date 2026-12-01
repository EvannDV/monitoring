using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>Réglages de l'overlay, propres à chaque utilisateur Windows (%APPDATA%).</summary>
public sealed class OverlaySettings
{
    public string Mode { get; set; } = "auto";      // auto (en jeu) | always | hidden
    public string Corner { get; set; } = "tl";      // tl | tr | bl | br
    public string Size { get; set; } = "normal";    // normal | compact
    public bool Pings { get; set; } = true;          // pings des potes affichés en jeu (Ctrl+Maj+F9)

    private static string FilePath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "PcMonitorAgent", "overlay.json");

    public static OverlaySettings Load()
    {
        try { return JsonSerializer.Deserialize<OverlaySettings>(File.ReadAllText(FilePath)) ?? new(); }
        catch { return new(); }
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
            File.WriteAllText(FilePath, JsonSerializer.Serialize(this));
        }
        catch { /* non bloquant */ }
    }
}

/// <summary>
/// Overlay en jeu, dans la session de l'utilisateur. Fenêtre « layered » à transparence par pixel,
/// toujours au premier plan, qui ne prend ni la souris ni le clavier. Rien n'est injecté dans le jeu :
/// compatible avec les anti-triches. Visible par-dessus les jeux en plein écran fenêtré / sans bordure
/// et en plein écran « optimisé » par Windows ; pas en plein écran exclusif (le jeu possède alors l'écran).
/// </summary>
public sealed class OverlayForm : Form
{
    private const int HotkeyId = 0x5043;
    private const int HotkeyPings = 0x5044;
    private readonly PingToast _toast = new();
    private readonly OverlaySettings _cfg = OverlaySettings.Load();
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 250 };
    private readonly NotifyIcon _tray;
    private readonly HashSet<string> _warnedExclusive = new();
    private JsonObject? _data;
    private DateTime _dataAt;
    private bool _shown;
    // Détection locale (sans PresentMon) : appli plein écran au premier plan depuis quelques secondes.
    private int _fgPid;
    private string _fgName = "";
    private bool _fgFull;
    private DateTime _fgFullSince = DateTime.MaxValue;
    private string _showReason = "";

    // Palette
    private static readonly Color Ink = Color.FromArgb(240, 244, 255);
    private static readonly Color Muted = Color.FromArgb(150, 160, 184);
    private static readonly Color Dim = Color.FromArgb(96, 104, 126);
    private static readonly Color Cyan = Color.FromArgb(34, 211, 238);
    private static readonly Color Violet = Color.FromArgb(167, 139, 250);
    private static readonly Color Pink = Color.FromArgb(236, 72, 153);
    private static readonly Color Green = Color.FromArgb(74, 222, 128);
    private static readonly Color Amber = Color.FromArgb(251, 191, 36);
    private static readonly Color Red = Color.FromArgb(248, 113, 113);

    public OverlayForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-32000, -32000);
        Size = new Size(1, 1);

        _tray = new NotifyIcon { Icon = SafeIcon(), Text = "PC Monitor", Visible = true, ContextMenuStrip = BuildMenu() };
        _timer.Tick += (_, _) => Tick();
        _timer.Start();
        _ = Task.Run(PipeLoop);
        _ = Task.Run(PresenceLoop);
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
        RegisterHotKey(Handle, HotkeyId, 0x0002 | 0x0004 | 0x4000 /* Ctrl+Maj, sans répétition */, (uint)Keys.F10);
        RegisterHotKey(Handle, HotkeyPings, 0x0002 | 0x0004 | 0x4000, (uint)Keys.F9);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0312 && m.WParam == HotkeyId)
        {
            SetMode(_cfg.Mode == "hidden" ? "auto" : "hidden");
            Tick();
        }
        else if (m.Msg == 0x0312 && m.WParam == HotkeyPings)
        {
            TogglePings();
        }
        base.WndProc(ref m);
    }

    // ------------------------------------------------------------------ menu de la barre des tâches

    private ContextMenuStrip BuildMenu()
    {
        var menu = new ContextMenuStrip();
        ToolStripMenuItem Radio(string text, Func<bool> isOn, Action on)
        {
            var it = new ToolStripMenuItem(text);
            it.Click += (_, _) => { on(); _cfg.Save(); Tick(); };
            menu.Opening += (_, _) => it.Checked = isOn();
            return it;
        }
        var mode = new ToolStripMenuItem("Affichage");
        mode.DropDownItems.Add(Radio("Automatique (en jeu)", () => _cfg.Mode == "auto", () => SetMode("auto")));
        mode.DropDownItems.Add(Radio("Toujours visible", () => _cfg.Mode == "always", () => SetMode("always")));
        mode.DropDownItems.Add(Radio("Masqué (Ctrl+Maj+F10)", () => _cfg.Mode == "hidden", () => SetMode("hidden")));
        var pos = new ToolStripMenuItem("Position");
        foreach (var (k, t) in new[] { ("tl", "En haut à gauche"), ("tr", "En haut à droite"), ("bl", "En bas à gauche"), ("br", "En bas à droite") })
            pos.DropDownItems.Add(Radio(t, () => _cfg.Corner == k, () => _cfg.Corner = k));
        var size = new ToolStripMenuItem("Taille");
        size.DropDownItems.Add(Radio("Complète", () => _cfg.Size == "normal", () => _cfg.Size = "normal"));
        size.DropDownItems.Add(Radio("Compacte (une ligne)", () => _cfg.Size == "compact", () => _cfg.Size = "compact"));
        menu.Items.Add(mode);
        menu.Items.Add(pos);
        menu.Items.Add(size);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(Radio("Pings des potes en jeu (Ctrl+Maj+F9)", () => _cfg.Pings, () => _cfg.Pings = !_cfg.Pings));
        menu.Items.Add("Diagnostic (overlay invisible ?)", null, (_, _) => ShowDiagnostic());
        menu.Items.Add("Quitter l'overlay", null, (_, _) => { _tray.Visible = false; Application.Exit(); });
        return menu;
    }

    private void SetMode(string m) { _cfg.Mode = m; _cfg.Save(); }

    private void TogglePings()
    {
        _cfg.Pings = !_cfg.Pings;
        _cfg.Save();
        // Confirmation visible même en jeu : une bannière, pas une bulle Windows (masquée en plein écran).
        _toast.Enqueue(new PingToast.Ping("PC Monitor", _cfg.Pings ? "Pings des potes activés 🔔" : "Pings coupés 🔕 (Ctrl+Maj+F9 pour les remettre)", Color.FromArgb(37, 125, 224), "🔔"));
    }

    private void ShowPing(JsonObject o)
    {
        if (!_cfg.Pings) return;
        var from = Str(o["title"]);
        var body = Str(o["body"]);
        if (from.Length == 0 || body.Length == 0) return;
        from = from.Length > 32 ? from[..32] : from;
        body = body.Length > 60 ? body[..60] : body;
        var avatar = Str(o["avatar"]);
        var p = new PingToast.Ping(from, body, PingToast.ParseColor(Str(o["color"])), avatar.Length is > 0 and <= 8 ? avatar : null);
        try { BeginInvoke(() => _toast.Enqueue(p)); } catch { }
    }

    private static Icon SafeIcon()
    {
        try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application; }
        catch { return SystemIcons.Application; }
    }

    // ------------------------------------------------------------------ données (service → overlay)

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
                    var type = Str(o["type"]);
                    if (type == "stats") { _data = o; _dataAt = DateTime.UtcNow; }
                    else if (type == "steam_install") OpenSteamInstall(o["appid"]);
                    else if (type == "notify") Notify(Str(o["title"]), Str(o["body"]));
                    else if (type == "ping") ShowPing(o);
                }
            }
            catch { await Task.Delay(3000); }
        }
    }

    /// <summary>
    /// Envoie au service, toutes les 3 s : l'inactivité (s), le processus au premier plan et si sa fenêtre
    /// couvre tout l'écran. Rien d'autre (que des entiers).
    /// </summary>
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
                    var (pid, full) = ForegroundInfo();
                    await writer.WriteLineAsync($"{idle};{pid};{(full ? 1 : 0)}");
                    await Task.Delay(3000);
                }
            }
            catch { await Task.Delay(5000); }
        }
    }

    private void UpdateForeground()
    {
        var (pid, full) = ForegroundInfo();
        if (pid != _fgPid)
        {
            _fgPid = pid;
            _fgName = "";
            if (pid > 0 && pid != Environment.ProcessId)
                try { using var p = System.Diagnostics.Process.GetProcessById(pid); _fgName = p.ProcessName; } catch { }
            _fgFullSince = DateTime.MaxValue;
        }
        if (full && !_fgFull) _fgFullSince = DateTime.UtcNow;
        if (!full) _fgFullSince = DateTime.MaxValue;
        _fgFull = full;
    }

    private void ShowDiagnostic()
    {
        var d = _data;
        bool fresh = d is not null && DateTime.UtcNow - _dataAt < TimeSpan.FromSeconds(6);
        var game = fresh ? d!["game"] as JsonObject : null;
        var pm = fresh ? Str(d!["presentmon"]) : "";
        var lines = new List<string>
        {
            "Service PC Monitor : " + (fresh ? "connecté (v" + Str(d!["agent_version"]) + ")" : "AUCUNE DONNÉE — le service est-il démarré ? (services.msc → PC Monitor Agent)"),
            "Mesure des FPS (PresentMon) : " + (pm.Length > 0 ? pm : fresh ? "inconnu (agent ancien)" : "—"),
            "Mode d'affichage : " + (_cfg.Mode switch { "always" => "toujours visible", "hidden" => "MASQUÉ (Ctrl+Maj+F10)", _ => "automatique (en jeu)" }),
            "Jeu détecté par le service : " + (game is not null ? Str(game["name"]) + (Bool(game["exclusive"]) ? " — PLEIN ÉCRAN EXCLUSIF" : "") : "aucun"),
            "Dernière fenêtre au premier plan : " + (_fgName.Length > 0 ? _fgName : "—") + (_fgFull ? " (plein écran)" : ""),
            "État de l'overlay : " + (_shown ? "affiché" : "caché") + " — " + _showReason,
            "",
            "Si l'overlay reste invisible en jeu : dans les options vidéo du jeu, choisis « Sans bordure » / « Plein écran fenêtré » " +
            "(Rocket League : Réglages → Vidéo → Mode d'affichage → Borderless). En plein écran exclusif, aucune fenêtre ne peut " +
            "s'afficher par-dessus le jeu sans s'y injecter (ce que PC Monitor refuse de faire, pour ne pas risquer de ban anti-triche).",
            "Vérifie aussi que « Désactiver les optimisations du plein écran » n'est PAS cochée (clic droit sur l'exe du jeu → Propriétés → Compatibilité).",
        };
        MessageBox.Show(string.Join(Environment.NewLine, lines), "PC Monitor — diagnostic de l'overlay", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private static (int pid, bool fullscreen) ForegroundInfo()
    {
        var hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return (0, false);
        GetWindowThreadProcessId(hwnd, out var pid);
        if (!GetWindowRect(hwnd, out var r)) return ((int)pid, false);
        var screen = Screen.FromHandle(hwnd).Bounds;
        bool full = r.Left <= screen.Left && r.Top <= screen.Top && r.Right >= screen.Right && r.Bottom >= screen.Bottom;
        return ((int)pid, full);
    }

    private static void OpenSteamInstall(JsonNode? appid)
    {
        long id;
        try { id = appid?.GetValue<long>() ?? 0; } catch { return; }
        if (id is < 1 or > 100_000_000) return;
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo($"steam://install/{id}") { UseShellExecute = true }); }
        catch { }
    }

    private void Notify(string title, string body)
    {
        title = title.Length > 63 ? title[..63] : title;
        body = body.Length > 250 ? body[..250] : body;
        if (title.Length == 0) return;
        try { BeginInvoke(() => _tray.ShowBalloonTip(10000, title, body.Length > 0 ? body : " ", ToolTipIcon.Info)); } catch { }
    }

    // ------------------------------------------------------------------ cycle d'affichage

    private void Tick()
    {
        var d = _data;
        bool fresh = d is not null && DateTime.UtcNow - _dataAt < TimeSpan.FromSeconds(6);
        var game = fresh ? d!["game"] as JsonObject : null;

        // Plein écran exclusif : prévenir une fois par jeu, l'overlay ne peut pas s'y afficher.
        if (game is not null && Bool(game["exclusive"]) && _warnedExclusive.Add(Str(game["key"])))
            Notify("Overlay invisible dans ce jeu",
                $"{Str(game["name"])} est en plein écran exclusif. Passe-le en « plein écran fenêtré » ou « sans bordure » dans ses options graphiques pour voir l'overlay.");

        UpdateForeground();
        // Plein écran local : affiché même si le service n'a pas (encore) reconnu le jeu
        // (PresentMon absent, jeu hors bibliothèque, moins de 10 s de jeu…).
        bool localGame = _fgFull && DateTime.UtcNow - _fgFullSince > TimeSpan.FromSeconds(4)
                         && _fgName.Length > 0 && !PcMonitor.Core.GameDetector.IsNotGame(_fgName);
        bool show = _cfg.Mode switch
        {
            "always" => fresh,
            "hidden" => false,
            _ => fresh && (game is not null || localGame),
        };
        _showReason = !fresh ? "pas de données du service" : _cfg.Mode == "hidden" ? "masqué (Ctrl+Maj+F10 pour le réafficher)"
            : _cfg.Mode == "always" ? "toujours visible" : game is not null ? "jeu détecté : " + Str(game["name"])
            : localGame ? "plein écran détecté : " + _fgName : "aucun jeu ni appli plein écran au premier plan";
        if (!show)
        {
            if (_shown) { Hide(); _shown = false; }
            return;
        }
        if (!_shown) { Show(); _shown = true; }
        Render(d!, game);
    }

    // ------------------------------------------------------------------ rendu

    private void Render(JsonObject d, JsonObject? game)
    {
        float s = DeviceDpi / 96f;
        var sum = d["summary"] as JsonObject;
        bool compact = _cfg.Size == "compact";
        int w = (int)((compact ? 300 : 268) * s);
        int h = (int)((compact ? 46 : game is null ? 150 : 246) * s);

        using var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            g.Clear(Color.Transparent);
            if (compact) DrawCompact(g, s, w, h, sum, game, d);
            else DrawFull(g, s, w, h, sum, game, d);
        }

        // Position : coin choisi de l'écran du jeu (ou de la fenêtre au premier plan).
        var screen = Screen.FromHandle(GetForegroundWindow()).Bounds;
        int m = (int)(14 * s);
        int x = _cfg.Corner is "tr" or "br" ? screen.Right - w - m : screen.Left + m;
        int y = _cfg.Corner is "bl" or "br" ? screen.Bottom - h - m - (int)(40 * s) : screen.Top + m;
        Push(bmp, x, y);
        // Un jeu plein écran se remet lui-même au premier plan : on reprend la place à chaque image.
        SetWindowPos(Handle, (IntPtr)(-1) /* HWND_TOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0040);
    }

    private static GraphicsPath Rounded(RectangleF r, float rad)
    {
        var p = new GraphicsPath();
        float d = rad * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    private static void Panel(Graphics g, float s, int w, int h)
    {
        var r = new RectangleF(0.5f, 0.5f, w - 1, h - 1);
        using var path = Rounded(r, 14 * s);
        using (var bg = new LinearGradientBrush(r, Color.FromArgb(226, 16, 19, 30), Color.FromArgb(214, 8, 10, 17), 90f))
            g.FillPath(bg, path);
        // Liseré dégradé en haut, aux couleurs du QG
        g.SetClip(path);
        using (var top = new LinearGradientBrush(new RectangleF(0, 0, w, 3 * s), Cyan, Violet, 0f))
            g.FillRectangle(top, 0, 0, w, 3 * s);
        g.ResetClip();
        using var border = new Pen(Color.FromArgb(34, 255, 255, 255), 1f);
        g.DrawPath(border, path);
    }

    private void DrawFull(Graphics g, float s, int w, int h, JsonObject? sum, JsonObject? game, JsonObject d)
    {
        Panel(g, s, w, h);
        float pad = 14 * s, y = 12 * s;
        using var fTitle = new Font("Segoe UI Semibold", 11.5f * s, GraphicsUnit.Pixel);
        using var fLabel = new Font("Segoe UI Semibold", 10.5f * s, GraphicsUnit.Pixel);
        using var fVal = new Font("Segoe UI", 11.5f * s, FontStyle.Bold, GraphicsUnit.Pixel);
        using var fFps = new Font("Segoe UI", 38f * s, FontStyle.Bold, GraphicsUnit.Pixel);
        using var fSmall = new Font("Segoe UI", 10f * s, GraphicsUnit.Pixel);

        // ---- en-tête : jeu + puces (goulot, Boost)
        float chipsRight = w - pad;
        if (Bool(d["boost"])) chipsRight = Chip(g, s, "BOOST", chipsRight, y, Pink, true) - 6 * s;
        if (game is not null)
        {
            var (txt, col) = Str(game["bottleneck"]) switch
            {
                "gpu" => ("GPU 100 %", Cyan), "cpu" => ("LIMITÉ CPU", Amber), "capped" => ("PLAFONNÉ", Violet),
                "balanced" => ("ÉQUILIBRÉ", Green), _ => ("ANALYSE…", Dim),
            };
            chipsRight = Chip(g, s, txt, chipsRight, y, col, false) - 6 * s;
        }
        var title = game is not null ? Str(game["name"]) : "Système";
        Draw(g, Ellipsize(g, title, fTitle, chipsRight - pad - 4 * s), fTitle, Muted, pad, y);
        y += 20 * s;

        if (game is not null)
        {
            // ---- FPS
            double fps = Num(game["fps"]);
            var fpsCol = double.IsNaN(fps) ? Ink : fps >= 100 ? Cyan : fps >= 60 ? Green : fps >= 30 ? Amber : Red;
            var fpsText = double.IsNaN(fps) ? "—" : fps.ToString("0");
            var size = g.MeasureString(fpsText, fFps, PointF.Empty, StringFormat.GenericTypographic);
            using (var glow = new SolidBrush(Color.FromArgb(46, fpsCol)))
                g.DrawString(fpsText, fFps, glow, pad - 1 * s, y - 3 * s + 1.5f * s, StringFormat.GenericTypographic);
            Draw(g, fpsText, fFps, fpsCol, pad, y - 3 * s, typographic: true);
            Draw(g, "FPS", fLabel, Muted, pad + size.Width + 5 * s, y + 26 * s);

            float colX = w - pad - 86 * s;
            Draw(g, "1 % low", fSmall, Dim, colX, y + 2 * s);
            Draw(g, Fmt(Num(game["low1_fps"])), fVal, Ink, colX + 50 * s, y);
            Draw(g, "0,1 % low", fSmall, Dim, colX, y + 21 * s);
            Draw(g, Fmt(Num(game["low01_fps"])), fVal, Ink, colX + 50 * s, y + 19 * s);
            y += 50 * s;

            // ---- frametime
            Sparkline(g, s, new RectangleF(pad, y, w - 2 * pad, 38 * s), game["frametimes"] as JsonArray, fSmall);
            y += 48 * s;
        }

        // ---- CPU / GPU / VRAM
        Row(g, s, "CPU", Num(sum?["cpu_load"]), 100, Num(sum?["cpu_temp"]), Num(sum?["cpu_throttle"]) > 0, pad, ref y, w, fLabel, fVal, fSmall);
        Row(g, s, "GPU", Num(sum?["gpu_load"]), 100, Num(sum?["gpu_temp"]), Num(sum?["gpu_throttle"]) > 0, pad, ref y, w, fLabel, fVal, fSmall);
        double vu = Num(sum?["vram_used"]), vt = Num(sum?["vram_total"]);
        if (!double.IsNaN(vu) && vt > 0) Row(g, s, "VRAM", vu / vt * 100, 100, double.NaN, false, pad, ref y, w, fLabel, fVal, fSmall, $"{vu / 1024:0.0}/{vt / 1024:0} Go");
        else Row(g, s, "RAM", Num(sum?["ram_pct"]), 100, double.NaN, false, pad, ref y, w, fLabel, fVal, fSmall);

        // ---- ping
        double ping = Num(sum?["ping_ms"]), loss = Num(sum?["loss_pct"]);
        y += 2 * s;
        Draw(g, "PING", fLabel, Dim, pad, y + 1 * s);
        var pingCol = double.IsNaN(ping) ? Muted : ping < 50 ? Green : ping < 100 ? Amber : Red;
        Draw(g, double.IsNaN(ping) ? "—" : $"{ping:0} ms", fVal, pingCol, pad + 44 * s, y);
        if (loss > 0) Draw(g, $"perte {loss:0.#} %", fSmall, Red, pad + 100 * s, y + 2 * s);
        Draw(g, "Ctrl+Maj+F10", fSmall, Dim, w - pad - g.MeasureString("Ctrl+Maj+F10", fSmall).Width, y + 2 * s);
    }

    private void DrawCompact(Graphics g, float s, int w, int h, JsonObject? sum, JsonObject? game, JsonObject d)
    {
        Panel(g, s, w, h);
        using var fBig = new Font("Segoe UI", 20f * s, FontStyle.Bold, GraphicsUnit.Pixel);
        using var fLab = new Font("Segoe UI Semibold", 9.5f * s, GraphicsUnit.Pixel);
        using var fVal = new Font("Segoe UI", 12f * s, FontStyle.Bold, GraphicsUnit.Pixel);
        float x = 12 * s, y = 11 * s;
        if (game is not null)
        {
            double fps = Num(game["fps"]);
            var col = double.IsNaN(fps) ? Ink : fps >= 100 ? Cyan : fps >= 60 ? Green : fps >= 30 ? Amber : Red;
            var t = double.IsNaN(fps) ? "—" : fps.ToString("0");
            Draw(g, t, fBig, col, x, y - 4 * s);
            x += g.MeasureString(t, fBig).Width - 2 * s;
            Draw(g, "FPS", fLab, Muted, x, y + 9 * s);
            x += 34 * s;
        }
        void Item(string label, string value, Color c)
        {
            Draw(g, label, fLab, Dim, x, y + 3 * s);
            x += g.MeasureString(label, fLab).Width;
            Draw(g, value, fVal, c, x, y + 1 * s);
            x += g.MeasureString(value, fVal).Width + 8 * s;
        }
        double ct = Num(sum?["cpu_temp"]), gt = Num(sum?["gpu_temp"]), ping = Num(sum?["ping_ms"]);
        Item("CPU", double.IsNaN(ct) ? "—" : $"{ct:0}°", TempColor(ct));
        Item("GPU", double.IsNaN(gt) ? "—" : $"{gt:0}°", TempColor(gt));
        Item("", double.IsNaN(ping) ? "— ms" : $"{ping:0} ms", double.IsNaN(ping) ? Muted : ping < 50 ? Green : ping < 100 ? Amber : Red);
        if (Bool(d["boost"])) Chip(g, s, "BOOST", w - 10 * s, 13 * s, Pink, true);
    }

    private void Row(Graphics g, float s, string label, double value, double max, double temp, bool throttled, float pad, ref float y, int w,
                     Font fLabel, Font fVal, Font fSmall, string? valueText = null)
    {
        Draw(g, label, fLabel, Dim, pad, y + 1 * s);
        float barX = pad + 44 * s, barW = w - barX - pad - 96 * s, barY = y + 6 * s, barH = 5 * s;
        using (var track = new SolidBrush(Color.FromArgb(30, 255, 255, 255)))
            using (var tp = Rounded(new RectangleF(barX, barY, barW, barH), barH / 2)) g.FillPath(track, tp);
        if (!double.IsNaN(value) && value > 0)
        {
            float fw = Math.Max(barH, (float)(barW * Math.Clamp(value / max, 0, 1)));
            var c1 = value >= 95 ? Amber : Cyan;
            using var fill = new LinearGradientBrush(new RectangleF(barX, barY, Math.Max(1, fw), barH), c1, value >= 95 ? Red : Violet, 0f);
            using var fp = Rounded(new RectangleF(barX, barY, fw, barH), barH / 2);
            g.FillPath(fill, fp);
        }
        float vx = barX + barW + 8 * s;
        Draw(g, valueText ?? (double.IsNaN(value) ? "—" : $"{value:0} %"), fVal, Ink, vx, y);
        if (!double.IsNaN(temp))
        {
            var t = $"{temp:0}°";
            Draw(g, t, fVal, TempColor(temp), w - pad - g.MeasureString(t, fVal).Width + 3 * s, y);
        }
        if (throttled) Draw(g, "▼", fSmall, Amber, vx + 40 * s, y + 1 * s);
        y += 22 * s;
    }

    private static void Sparkline(Graphics g, float s, RectangleF r, JsonArray? arr, Font fSmall)
    {
        var vals = arr?.Select(Num).Where(v => !double.IsNaN(v) && v > 0).ToArray() ?? Array.Empty<double>();
        using (var bg = new SolidBrush(Color.FromArgb(18, 255, 255, 255)))
            using (var bp = Rounded(r, 8 * s)) g.FillPath(bg, bp);
        if (vals.Length < 3)
        {
            Draw(g, "frametime…", fSmall, Dim, r.X + 8 * s, r.Y + r.Height / 2 - 7 * s);
            return;
        }
        var sorted = vals.OrderBy(v => v).ToArray();
        double median = sorted[sorted.Length / 2];
        double max = Math.Max(median * 3, sorted[^1] * 1.05);
        var inner = RectangleF.Inflate(r, -4 * s, -4 * s);
        var pts = vals.Select((v, i) => new PointF(inner.Left + inner.Width * i / (vals.Length - 1),
                                                   inner.Bottom - (float)(Math.Min(v, max) / max) * inner.Height)).ToArray();
        using (var area = new GraphicsPath())
        {
            area.AddLine(pts[0].X, inner.Bottom, pts[0].X, pts[0].Y);
            area.AddLines(pts);
            area.AddLine(pts[^1].X, pts[^1].Y, pts[^1].X, inner.Bottom);
            area.CloseFigure();
            using var fill = new LinearGradientBrush(inner, Color.FromArgb(90, Cyan), Color.FromArgb(0, Cyan), 90f);
            g.FillPath(fill, area);
        }
        using (var line = new Pen(Cyan, 1.6f * s) { LineJoin = LineJoin.Round })
            g.DrawLines(line, pts);
        using (var spike = new Pen(Red, 2f * s))
            for (int i = 0; i < vals.Length; i++)
                if (vals[i] > median * 2 && vals[i] - median > 8) g.DrawLine(spike, pts[i].X, inner.Bottom, pts[i].X, pts[i].Y);
        var label = $"{vals[^1]:0.0} ms";
        var sz = g.MeasureString(label, fSmall);
        Draw(g, label, fSmall, Muted, r.Right - sz.Width - 4 * s, r.Y + 2 * s);
    }

    private static float Chip(Graphics g, float s, string text, float right, float y, Color c, bool filled)
    {
        using var f = new Font("Segoe UI", 9f * s, FontStyle.Bold, GraphicsUnit.Pixel);
        var sz = g.MeasureString(text, f);
        var r = new RectangleF(right - sz.Width - 8 * s, y - 1 * s, sz.Width + 8 * s, 17 * s);
        using var p = Rounded(r, 8.5f * s);
        if (filled)
        {
            using var b = new LinearGradientBrush(r, Color.FromArgb(249, 115, 22), c, 0f);
            g.FillPath(b, p);
            Draw(g, text, f, Color.White, r.X + 4 * s, r.Y + 1.5f * s);
        }
        else
        {
            using var b = new SolidBrush(Color.FromArgb(38, c));
            g.FillPath(b, p);
            Draw(g, text, f, c, r.X + 4 * s, r.Y + 1.5f * s);
        }
        return r.X;
    }

    private static void Draw(Graphics g, string t, Font f, Color c, float x, float y, bool typographic = false)
    {
        using var b = new SolidBrush(c);
        if (typographic) g.DrawString(t, f, b, x, y, StringFormat.GenericTypographic);
        else g.DrawString(t, f, b, x, y);
    }

    private static string Ellipsize(Graphics g, string t, Font f, float max)
    {
        if (g.MeasureString(t, f).Width <= max) return t;
        while (t.Length > 1 && g.MeasureString(t + "…", f).Width > max) t = t[..^1];
        return t + "…";
    }

    private static Color TempColor(double t) => double.IsNaN(t) ? Muted : t >= 90 ? Red : t >= 80 ? Amber : Ink;
    private static string Fmt(double v) => double.IsNaN(v) ? "—" : v.ToString("0");
    private static double Num(JsonNode? n) { try { return n?.GetValue<double>() ?? double.NaN; } catch { return double.NaN; } }
    private static bool Bool(JsonNode? n) { try { return n?.GetValue<bool>() ?? false; } catch { return false; } }
    private static string Str(JsonNode? n) { try { return n?.GetValue<string>() ?? ""; } catch { return ""; } }

    /// <summary>Envoie le bitmap (transparence par pixel) à la fenêtre layered.</summary>
    private void Push(Bitmap bmp, int x, int y)
    {
        IntPtr screenDc = GetDC(IntPtr.Zero), memDc = CreateCompatibleDC(screenDc), hBmp = IntPtr.Zero, old = IntPtr.Zero;
        try
        {
            hBmp = bmp.GetHbitmap(Color.FromArgb(0));
            old = SelectObject(memDc, hBmp);
            var size = new SIZE { cx = bmp.Width, cy = bmp.Height };
            var src = new POINT();
            var dst = new POINT { x = x, y = y };
            var blend = new BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
            UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, 2 /* ULW_ALPHA */);
        }
        finally
        {
            ReleaseDC(IntPtr.Zero, screenDc);
            if (hBmp != IntPtr.Zero) { SelectObject(memDc, old); DeleteObject(hBmp); }
            DeleteDC(memDc);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { _timer.Dispose(); _tray.Visible = false; _tray.Dispose(); _toast.Dispose(); }
        try { UnregisterHotKey(Handle, HotkeyId); UnregisterHotKey(Handle, HotkeyPings); } catch { }
        base.Dispose(disposing);
    }

    // ------------------------------------------------------------------ Win32
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] private struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] private struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)] private struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pprSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObject);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint mods, uint vk);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
}
