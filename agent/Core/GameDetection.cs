namespace PcMonitor.Core;

/// <summary>Un jeu installé, trouvé dans une bibliothèque (Steam, Epic, Battle.net, GOG…).</summary>
public sealed record InstalledGame(
    string Key, string Name, string Launcher, string InstallPath,
    long? SizeBytes = null, DateTimeOffset? LastPlayed = null, string? AppId = null);

/// <summary>Un processus qui affiche des images, observé via PresentMon.</summary>
public sealed record PresentingProcess(
    int Pid, string ExeName, string? ExePath, double Fps, bool FullscreenLike, double SecondsPresenting,
    bool ForegroundFullscreen = false);

public sealed record DetectedGame(int Pid, string Key, string Name, string? Launcher, string ExeName);

/// <summary>
/// Choisit « le jeu en cours » parmi les processus qui affichent des images :
/// priorité aux exécutables situés dans une bibliothèque de jeux connue,
/// sinon un processus plein écran inconnu qui tourne depuis au moins 60 s.
/// </summary>
public sealed class GameDetector
{
    // Applications qui affichent des images mais ne sont pas des jeux.
    private static readonly HashSet<string> NotGames = new(StringComparer.OrdinalIgnoreCase)
    {
        "dwm", "explorer", "chrome", "msedge", "msedgewebview2", "firefox", "opera", "opera_gx", "brave", "vivaldi",
        "discord", "steamwebhelper", "steam", "epicgameslauncher", "battle.net", "eadesktop", "eabackgroundservice",
        "galaxyclient", "upc", "ubisoftconnect", "obs64", "obs32", "streamlabs obs", "teams", "ms-teams", "slack",
        "spotify", "code", "devenv", "rider64", "applicationframehost", "searchhost", "shellexperiencehost",
        "startmenuexperiencehost", "textinputhost", "lockapp", "systemsettings", "nvidia app", "nvcontainer",
        "nvidia share", "radeonsoftware", "amdrsserv", "msiafterburner", "rtss", "vlc", "mpc-hc64", "mpv",
        "photos", "microsoft.photos", "winword", "excel", "powerpnt", "outlook", "olk", "zoom", "whatsapp",
        "telegram", "signal", "wallpaper64", "wallpaper32", "lively", "pcmonitoragent", "presentmon", "overwolf",
        "medal", "nvoverlay", "gamebar", "gamebarftserver", "xboxpcapp", "msiexec", "setup", "unitycrashhandler64",
    };

    private readonly Func<IReadOnlyList<InstalledGame>> _library;

    public GameDetector(Func<IReadOnlyList<InstalledGame>> library) => _library = library;

    /// <summary>Application connue qui n'est pas un jeu (navigateur, lecteur vidéo, lanceur…).</summary>
    public static bool IsNotGame(string exe) => NotGames.Contains(Normalize(exe));

    public static string Normalize(string exe) =>
        exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? exe[..^4] : exe;

    public DetectedGame? Pick(IEnumerable<PresentingProcess> processes)
    {
        var lib = _library();
        DetectedGame? best = null;
        double bestScore = 0;

        foreach (var p in processes)
        {
            var exe = Normalize(p.ExeName);
            if (NotGames.Contains(exe) || p.Fps < 10) continue;

            InstalledGame? match = null;
            if (!string.IsNullOrEmpty(p.ExePath))
            {
                match = lib.FirstOrDefault(g => !string.IsNullOrEmpty(g.InstallPath) && IsUnder(p.ExePath!, g.InstallPath));
            }

            double score;
            if (match is not null)
            {
                if (p.SecondsPresenting < 10) continue;
                score = 1000 + p.Fps;
            }
            else if (p.ForegroundFullscreen)
            {
                // Fenêtre au premier plan qui couvre tout l'écran et affiche des images : c'est un jeu.
                if (p.SecondsPresenting < 5 || p.Fps < 15) continue;
                score = 500 + p.Fps;
            }
            else
            {
                // Jeu hors bibliothèque (lanceur maison, émulateur…) : plus prudent.
                if (!p.FullscreenLike || p.SecondsPresenting < 60 || p.Fps < 20) continue;
                score = p.Fps;
            }

            if (score > bestScore)
            {
                bestScore = score;
                best = match is not null
                    ? new DetectedGame(p.Pid, match.Key, match.Name, match.Launcher, exe)
                    : new DetectedGame(p.Pid, "exe:" + exe.ToLowerInvariant(), exe, null, exe);
            }
        }
        return best;
    }

    public static bool IsUnder(string path, string dir)
    {
        static string N(string s) => s.Replace('/', '\\').TrimEnd('\\') + "\\";
        return N(path).StartsWith(N(dir), StringComparison.OrdinalIgnoreCase);
    }
}
