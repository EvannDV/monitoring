using System.Diagnostics;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.ServiceProcess;
using System.Text.Json.Nodes;
using PcMonitor.Core;

namespace PcMonitorAgent;

/// <summary>
/// Mise à jour de l'agent depuis les Releases GitHub du dépôt figé à la compilation (UpdateRepo).
/// Garde-fous : HTTPS vers github.com uniquement, dépôt non modifiable par configuration, version strictement
/// plus récente, empreinte SHA-256 publiée avec la Release, version inscrite dans l'exe téléchargé vérifiée,
/// et retour automatique à l'ancienne version si la nouvelle ne démarre pas.
/// </summary>
public static class Updater
{
    public const string ExeName = "PcMonitorAgent.exe";
    private const long MaxSize = 250L * 1024 * 1024;
    private const string ServiceName = "PcMonitorAgent";
    private const string OverlayTask = "PC Monitor Overlay";

    public static string Repo =>
        typeof(Updater).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == "UpdateRepo")?.Value
        ?? "EvannDV/monitoring";

    public static Version Current => AgentVersion.Normalize(typeof(Updater).Assembly.GetName().Version ?? new Version(0, 0, 0));

    private static string WorkDir => Path.Combine(AgentConfig.Directory, "update");
    private static string HealthFile => Path.Combine(WorkDir, "healthy.txt");

    public sealed record Release(string Tag, Version Version, string ExeUrl, string ShaUrl);

    private static HttpClient NewHttp()
    {
        var http = new HttpClient { Timeout = TimeSpan.FromMinutes(5) };
        http.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("PcMonitorAgent", Program.Version));
        http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        return http;
    }

    /// <summary>Dernière Release « agent-v… » publiée (null si aucune ou si elle n'a pas les fichiers attendus).</summary>
    public static async Task<Release?> Latest(CancellationToken ct)
    {
        using var http = NewHttp();
        var json = JsonNode.Parse(await http.GetStringAsync($"https://api.github.com/repos/{Repo}/releases/latest", ct));
        var tag = json?["tag_name"]?.GetValue<string>();
        var version = AgentVersion.FromTag(tag);
        if (tag is null || version is null || json?["draft"]?.GetValue<bool>() == true || json?["prerelease"]?.GetValue<bool>() == true) return null;
        string? Url(string file) => (json?["assets"] as JsonArray)?.OfType<JsonObject>()
            .Where(a => a["name"]?.GetValue<string>() == file)
            .Select(a => a["browser_download_url"]?.GetValue<string>()).FirstOrDefault();
        var exe = Url(ExeName);
        var sha = Url(ExeName + ".sha256");
        if (!AgentVersion.IsTrustedAssetUrl(exe, Repo, tag, ExeName) || !AgentVersion.IsTrustedAssetUrl(sha, Repo, tag, ExeName + ".sha256")) return null;
        return new Release(tag, version, exe!, sha!);
    }

    /// <summary>Télécharge et vérifie la nouvelle version. Renvoie le chemin du fichier prêt à installer.</summary>
    public static async Task<string> Download(Release r, CancellationToken ct)
    {
        Directory.CreateDirectory(WorkDir);
        using var http = NewHttp();
        var expected = AgentVersion.ParseSha256File(await http.GetStringAsync(r.ShaUrl, ct))
                       ?? throw new InvalidOperationException("Empreinte SHA-256 de la Release illisible.");
        var file = Path.Combine(WorkDir, $"PcMonitorAgent-{r.Version}.exe");
        using (var resp = await http.GetAsync(r.ExeUrl, HttpCompletionOption.ResponseHeadersRead, ct))
        {
            resp.EnsureSuccessStatusCode();
            if (resp.Content.Headers.ContentLength > MaxSize) throw new InvalidOperationException("Fichier trop gros.");
            await using var src = await resp.Content.ReadAsStreamAsync(ct);
            await using var dst = File.Create(file);
            var buf = new byte[81920];
            long total = 0;
            int n;
            while ((n = await src.ReadAsync(buf, ct)) > 0)
            {
                total += n;
                if (total > MaxSize) throw new InvalidOperationException("Fichier trop gros.");
                await dst.WriteAsync(buf.AsMemory(0, n), ct);
            }
        }
        try
        {
            string hash;
            await using (var f = File.OpenRead(file))
            {
                var head = new byte[2];
                if (await f.ReadAsync(head, ct) != 2 || head[0] != 'M' || head[1] != 'Z') throw new InvalidOperationException("Le fichier téléchargé n'est pas un exécutable Windows.");
                f.Position = 0;
                hash = Convert.ToHexString(await SHA256.HashDataAsync(f, ct)).ToLowerInvariant();
            }
            if (hash != expected) throw new InvalidOperationException("Empreinte SHA-256 différente de celle de la Release : fichier rejeté.");
            // La version inscrite dans l'exe doit être celle du tag (évite toute boucle de mise à jour).
            var fv = FileVersionInfo.GetVersionInfo(file);
            var inner = new Version(fv.FileMajorPart, fv.FileMinorPart, fv.FileBuildPart);
            if (inner != r.Version) throw new InvalidOperationException($"L'exe de la Release annonce la version {inner}, pas {r.Version}.");
            return file;
        }
        catch { TryDelete(file); throw; }
    }

    /// <summary>
    /// Remplace l'exe installé puis confie la suite (redémarrage du service, vérification, retour arrière)
    /// à la nouvelle version lancée avec « finish-update ». Le service actuel est arrêté par celle-ci.
    /// </summary>
    public static void Apply(string downloaded)
    {
        var target = InstalledExe();
        var old = target + ".old";
        TryDelete(old);
        File.Move(target, old);                 // un exe en cours d'exécution peut être renommé
        try { File.Copy(downloaded, target, overwrite: false); }
        catch { File.Move(old, target); throw; }
        TryDelete(downloaded);
        TryDelete(HealthFile);
        var psi = new ProcessStartInfo(target) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(target)! };
        psi.ArgumentList.Add("finish-update");
        psi.ArgumentList.Add(Environment.ProcessId.ToString());
        Process.Start(psi)?.Dispose();
    }

    public static string InstalledExe() =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PcMonitorAgent", ExeName);

    /// <summary>Appelé par la nouvelle version une fois sa boucle démarrée : confirme que la mise à jour a réussi.</summary>
    public static void MarkHealthy()
    {
        try { Directory.CreateDirectory(WorkDir); File.WriteAllText(HealthFile, Program.Version); } catch { }
    }

    /// <summary>
    /// Journal de la dernière mise à jour (écrit par « finish-update ») : renvoyé une fois au démarrage
    /// pour apparaître dans le journal en direct du site, puis archivé.
    /// </summary>
    public static IReadOnlyList<string> TakeUpdateLog()
    {
        var file = Path.Combine(WorkDir, "update.log");
        try
        {
            if (!File.Exists(file)) return Array.Empty<string>();
            var lines = File.ReadAllLines(file).TakeLast(20).ToList();
            File.AppendAllLines(Path.Combine(WorkDir, "update-history.log"), lines);
            File.Delete(file);
            return lines;
        }
        catch { return Array.Empty<string>(); }
    }

    /// <summary>Supprime les restes d'une mise à jour précédente (au démarrage du service).</summary>
    public static void Cleanup()
    {
        TryDelete(InstalledExe() + ".old");
        try
        {
            if (Directory.Exists(WorkDir))
                foreach (var f in Directory.GetFiles(WorkDir, "PcMonitorAgent-*.exe")) TryDelete(f);
        }
        catch { }
    }

    // ------------------------------------------------------------------ « finish-update » (nouvelle version, compte SYSTEM)

    public static int Finish(string[] args)
    {
        var log = Path.Combine(WorkDir, "update.log");
        void Log(string m) { try { File.AppendAllText(log, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {m}{Environment.NewLine}"); } catch { } }

        var target = InstalledExe();
        var old = target + ".old";
        if (!string.Equals(Environment.ProcessPath, target, StringComparison.OrdinalIgnoreCase)) { Log("finish-update ignoré : exe hors du dossier d'installation."); return 1; }
        Log($"Mise à jour vers {Program.Version}…");

        // 1. Arrêt de l'ancien service (il a déjà envoyé le résultat de la commande).
        StopService();
        if (args.Length > 1 && int.TryParse(args[1], out var pid)) WaitExit(pid, TimeSpan.FromSeconds(45));
        foreach (var p in Process.GetProcessesByName("PresentMon")) using (p) { try { if (Path.GetDirectoryName(p.MainModule?.FileName) == Path.GetDirectoryName(target)) p.Kill(); } catch { } }
        Thread.Sleep(1500);
        try { FrameMonitor.ExtractPresentMon(Path.GetDirectoryName(target)!); } catch (Exception ex) { Log("PresentMon : " + ex.Message); }

        // 2. Démarrage de la nouvelle version, qui doit confirmer qu'elle tourne.
        if (StartService() && WaitHealthy(TimeSpan.FromSeconds(90)))
        {
            Log("Nouvelle version opérationnelle.");
            RestartOverlays();
            TryDelete(old);
            return 0;
        }

        // 3. Échec : retour à l'ancienne version.
        Log("La nouvelle version n'a pas démarré : retour à la version précédente.");
        StopService();
        Thread.Sleep(3000);
        if (File.Exists(old))
        {
            try
            {
                var bad = target + ".failed";
                TryDelete(bad);
                File.Move(target, bad);   // l'exe de ce processus : renommer est permis
                File.Move(old, target);
            }
            catch (Exception ex) { Log("Retour arrière impossible : " + ex.Message); }
        }
        StartService();
        RestartOverlays();
        return 2;
    }

    private static bool WaitHealthy(TimeSpan timeout)
    {
        var until = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < until)
        {
            Thread.Sleep(2000);
            try
            {
                using var sc = new ServiceController(ServiceName);
                if (sc.Status is ServiceControllerStatus.Stopped) return false;
                if (File.Exists(HealthFile) && File.ReadAllText(HealthFile).Trim() == Program.Version) return true;
            }
            catch { }
        }
        return false;
    }

    private static void StopService()
    {
        try
        {
            using var sc = new ServiceController(ServiceName);
            if (sc.Status != ServiceControllerStatus.Stopped) { sc.Stop(); sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(45)); }
        }
        catch { }
    }

    private static bool StartService()
    {
        try
        {
            using var sc = new ServiceController(ServiceName);
            sc.Refresh();
            if (sc.Status == ServiceControllerStatus.Stopped) sc.Start();
            sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
            return true;
        }
        catch { return false; }
    }

    private static void WaitExit(int pid, TimeSpan timeout)
    {
        try
        {
            using var p = Process.GetProcessById(pid);
            if (!p.WaitForExit(timeout)) p.Kill();
        }
        catch { /* déjà terminé */ }
    }

    /// <summary>Les overlays tournent encore sur l'ancien exe : on les relance sur le nouveau.</summary>
    private static void RestartOverlays()
    {
        foreach (var p in Process.GetProcessesByName("PcMonitorAgent"))
            using (p) { try { if (p.SessionId != 0 && p.Id != Environment.ProcessId) p.Kill(); } catch { } }
        Thread.Sleep(1000);
        try
        {
            var psi = new ProcessStartInfo("schtasks") { UseShellExecute = false, CreateNoWindow = true };
            foreach (var a in new[] { "/run", "/tn", OverlayTask }) psi.ArgumentList.Add(a);
            using var p = Process.Start(psi);
            p?.WaitForExit(15000);
        }
        catch { }
    }

    private static void TryDelete(string f) { try { if (File.Exists(f)) File.Delete(f); } catch { } }
}
