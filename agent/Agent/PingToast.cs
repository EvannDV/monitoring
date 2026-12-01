using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace PcMonitorAgent;

/// <summary>
/// Bannière « ping » d'un pote, en haut de l'écran du jeu : fenêtre layered toujours au premier plan,
/// traversée par la souris, qui ne prend jamais le focus (rien n'est injecté dans le jeu).
/// Entrée en glissant, 6 s d'affichage, sortie en fondu ; les pings suivants attendent leur tour.
/// </summary>
public sealed class PingToast : Form
{
    public sealed record Ping(string From, string Body, Color Color, string? Avatar);

    private readonly Queue<Ping> _queue = new();
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 16 };
    private Bitmap? _bmp;
    private DateTime _start;
    private Rectangle _screen;
    private bool _running;

    private const double InMs = 260, HoldMs = 6000, OutMs = 320;

    private static readonly Color Bg = Color.FromArgb(255, 16, 18, 27);
    private static readonly Color Ink = Color.FromArgb(244, 246, 255);
    private static readonly Color Muted = Color.FromArgb(150, 160, 184);
    private static readonly Color Cyan = Color.FromArgb(34, 211, 238);
    private static readonly Color Violet = Color.FromArgb(167, 139, 250);

    public PingToast()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-32000, -32000);
        Size = new Size(1, 1);
        _timer.Tick += (_, _) => Frame();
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

    /// <summary>À appeler sur le thread de l'interface.</summary>
    public void Enqueue(Ping p)
    {
        if (_queue.Count >= 5) return;   // anti-rafale côté PC aussi
        _queue.Enqueue(p);
        if (!_running) Next();
    }

    private void Next()
    {
        _bmp?.Dispose();
        _bmp = null;
        if (!_queue.TryDequeue(out var p)) { _running = false; _timer.Stop(); Hide(); return; }
        _running = true;
        var fg = GetForegroundWindow();
        _screen = (fg != IntPtr.Zero ? Screen.FromHandle(fg) : Screen.PrimaryScreen!).Bounds;
        float s = Math.Max(1f, DeviceDpi / 96f);
        _bmp = Render(p, s);
        _start = DateTime.UtcNow;
        if (!Visible) Show();
        _timer.Start();
        Frame();
    }

    private void Frame()
    {
        if (_bmp is null) { Next(); return; }
        double t = (DateTime.UtcNow - _start).TotalMilliseconds;
        double alpha, slide;
        if (t < InMs) { var k = EaseOut(t / InMs); alpha = k; slide = 1 - k; }
        else if (t < InMs + HoldMs) { alpha = 1; slide = 0; }
        else if (t < InMs + HoldMs + OutMs) { var k = (t - InMs - HoldMs) / OutMs; alpha = 1 - k; slide = -0.4 * k; }
        else { Next(); return; }

        float s = Math.Max(1f, DeviceDpi / 96f);
        int x = _screen.Left + (_screen.Width - _bmp.Width) / 2;
        int y = _screen.Top + (int)(26 * s) - (int)(slide * 40 * s);
        Push(_bmp, x, y, (byte)Math.Clamp(alpha * 255, 0, 255));
        SetWindowPos(Handle, (IntPtr)(-1) /* HWND_TOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0040);
    }

    private static double EaseOut(double k) => 1 - Math.Pow(1 - Math.Clamp(k, 0, 1), 3);

    // ------------------------------------------------------------------ rendu

    private static Bitmap Render(Ping p, float s)
    {
        int w = (int)(400 * s), h = (int)(76 * s);
        var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(bmp);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.Clear(Color.Transparent);

        // Ombre douce, carte opaque, liseré dégradé cyan → violet.
        var card = new RectangleF(6 * s, 4 * s, w - 12 * s, h - 12 * s);
        for (int i = 4; i >= 1; i--)
        {
            using var sp = Rounded(new RectangleF(card.X - i * s, card.Y + (3 - i) * s, card.Width + 2 * i * s, card.Height + 2 * i * s), 18 * s);
            using var sb = new SolidBrush(Color.FromArgb(18, 0, 0, 0));
            g.FillPath(sb, sp);
        }
        using (var path = Rounded(card, 16 * s))
        {
            using var fill = new SolidBrush(Bg);
            g.FillPath(fill, path);
            using var grad = new LinearGradientBrush(card, Cyan, Violet, LinearGradientMode.Horizontal);
            using var pen = new Pen(grad, 1.6f * s);
            g.DrawPath(pen, path);
        }

        // Avatar : pastille de la couleur du pote, emoji ou initiale.
        float d = 44 * s, ax = card.X + 14 * s, ay = card.Y + (card.Height - d) / 2;
        using (var b = new SolidBrush(p.Color)) g.FillEllipse(b, ax, ay, d, d);
        var glyph = string.IsNullOrWhiteSpace(p.Avatar) ? (p.From.Length > 0 ? p.From[..1].ToUpperInvariant() : "?") : p.Avatar!;
        int gs = (int)(d * 0.68f);
        DrawText(g, glyph, new Font("Segoe UI", gs * 0.62f, FontStyle.Bold, GraphicsUnit.Pixel), Color.White, p.Color,
                 new Rectangle((int)(ax + (d - gs) / 2), (int)(ay + (d - gs) / 2), gs, gs), center: true);

        // Textes (TextRenderer : gère les emojis via la police Segoe UI Emoji).
        int tx = (int)(ax + d + 14 * s), tw = (int)(card.Right - tx - 14 * s);
        using (var f1 = new Font("Segoe UI Semibold", 11f * s, GraphicsUnit.Pixel))
            DrawText(g, "📣 PING · " + p.From.ToUpperInvariant(), f1, Cyan, Bg, new Rectangle(tx, (int)(card.Y + 12 * s), tw, (int)(18 * s)));
        using (var f2 = new Font("Segoe UI", 17f * s, FontStyle.Bold, GraphicsUnit.Pixel))
            DrawText(g, p.Body, f2, Ink, Bg, new Rectangle(tx, (int)(card.Y + 30 * s), tw, (int)(28 * s)));
        return bmp;
    }

    /// <summary>
    /// GDI ne sait pas écrire dans un bitmap transparent : on dessine sur un bitmap opaque de la couleur
    /// du fond, qu'on recopie ensuite sur la carte (le fond étant uni, le résultat est identique).
    /// </summary>
    private static void DrawText(Graphics g, string text, Font font, Color fore, Color back, Rectangle r, bool center = false)
    {
        using (font)
        {
            if (r.Width <= 0 || r.Height <= 0) return;
            using var tmp = new Bitmap(r.Width, r.Height, PixelFormat.Format24bppRgb);
            using (var tg = Graphics.FromImage(tmp))
            {
                tg.Clear(back);
                var flags = TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding
                            | (center ? TextFormatFlags.HorizontalCenter : TextFormatFlags.Left);
                TextRenderer.DrawText(tg, text, font, new Rectangle(0, 0, r.Width, r.Height), fore, back, flags);
            }
            g.DrawImageUnscaled(tmp, r.X, r.Y);
        }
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

    public static Color ParseColor(string? hex)
    {
        if (hex is { Length: 7 } && hex[0] == '#' && int.TryParse(hex[1..], System.Globalization.NumberStyles.HexNumber, null, out var v))
            return Color.FromArgb(255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
        return Cyan;
    }

    private void Push(Bitmap bmp, int x, int y, byte alpha)
    {
        IntPtr screenDc = GetDC(IntPtr.Zero), memDc = CreateCompatibleDC(screenDc), hBmp = IntPtr.Zero, old = IntPtr.Zero;
        try
        {
            hBmp = bmp.GetHbitmap(Color.FromArgb(0));
            old = SelectObject(memDc, hBmp);
            var size = new SIZE { cx = bmp.Width, cy = bmp.Height };
            var src = new POINT();
            var dst = new POINT { x = x, y = y };
            var blend = new BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = alpha, AlphaFormat = 1 };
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
        if (disposing) { _timer.Dispose(); _bmp?.Dispose(); }
        base.Dispose(disposing);
    }

    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] private struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] private struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }

    [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pprSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObject);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
}
