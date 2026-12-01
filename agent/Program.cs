using System.Diagnostics;
using System.Security.Principal;
using System.Text.Json;
using Microsoft.Extensions.Hosting.WindowsServices;
using PcMonitorAgent;

const string ServiceName = "PcMonitorAgent";
const string DisplayName = "PC Monitor Agent";

if (WindowsServiceHelpers.IsWindowsService())
{
    return RunHost(args);
}

var command = args.Length > 0 ? args[0].ToLowerInvariant() : "wizard";
try
{
    switch (command)
    {
        case "wizard": return Wizard();
        case "setup": return Setup(ParseOptions(args.Skip(1).ToArray()));
        case "install": return Install();
        case "uninstall": return Uninstall();
        case "run": return RunHost(args);
        case "test": return Test();
        case "status": return Sc("query", ServiceName);
        default: return Help();
    }
}
catch (Exception ex)
{
    Console.ForegroundColor = ConsoleColor.Red;
    Console.Error.WriteLine("Erreur : " + ex.Message);
    Console.ResetColor();
    if (command == "wizard") Pause();
    return 1;
}

// -------------------------------------------------------------------------------- commandes

static int RunHost(string[] args)
{
    var cfg = AgentConfig.Load();
    var builder = Host.CreateApplicationBuilder(args);
    builder.Services.AddWindowsService(o => o.ServiceName = ServiceName);
    builder.Services.AddSingleton(cfg);
    builder.Services.AddHostedService<Worker>();
    builder.ConfigureAgentLogging();
    builder.Build().Run();
    return 0;
}

static int Help()
{
    Console.WriteLine($"""
        PC Monitor Agent {Collector.Version}

        Utilisation :
          PcMonitorAgent.exe                 Assistant interactif (configuration + installation)
          PcMonitorAgent.exe setup --url https://xxx.supabase.co --key <clé publique> --token pcm_... [--interval 5] [--no-processes]
          PcMonitorAgent.exe install         Installe et démarre le service Windows
          PcMonitorAgent.exe uninstall       Arrête et supprime le service
          PcMonitorAgent.exe test            Affiche une mesure (JSON) sans rien envoyer
          PcMonitorAgent.exe run             Exécute l'agent dans la console (debug)
          PcMonitorAgent.exe status          État du service
        """);
    return 0;
}

static int Wizard()
{
    RequireAdmin();
    Console.WriteLine($"=== PC Monitor Agent {Collector.Version} — installation ===\n");
    var url = Ask("URL du projet Supabase (https://xxxx.supabase.co) : ").TrimEnd('/');
    var key = Ask("Clé publique Supabase (anon / publishable) : ");
    var token = AskSecret("Token de l'agent (pcm_..., généré dans le panneau) : ");
    var cfg = BuildConfig(url, key, token, 5, true);
    cfg.Save();
    Console.WriteLine($"\nConfiguration enregistrée (token chiffré) dans {AgentConfig.FilePath}");
    Install();
    Pause();
    return 0;
}

static int Setup(Dictionary<string, string?> o)
{
    RequireAdmin();
    var interval = o.TryGetValue("interval", out var i) && int.TryParse(i, out var n) ? n : 5;
    var cfg = BuildConfig(Get(o, "url").TrimEnd('/'), Get(o, "key"), Get(o, "token"), interval, !o.ContainsKey("no-processes"));
    cfg.Save();
    Console.WriteLine($"Configuration enregistrée (token chiffré DPAPI) : {AgentConfig.FilePath}");
    return 0;
}

static AgentConfig BuildConfig(string url, string key, string token, int interval, bool processes)
{
    if (!AgentConfig.IsValidUrl(url)) throw new ArgumentException("URL invalide : elle doit commencer par https://");
    if (!AgentConfig.IsValidToken(token)) throw new ArgumentException("Token invalide : format attendu pcm_ + 64 caractères hexadécimaux.");
    var cfg = new AgentConfig { SupabaseUrl = url, PublicKey = key.Trim(), IntervalSeconds = interval, SendProcesses = processes };
    cfg.SetToken(token);
    cfg.Validate();
    return cfg;
}

static int Install()
{
    RequireAdmin();
    AgentConfig.Load(); // vérifie que la configuration existe

    // Copie dans Program Files (dossier non modifiable par un utilisateur standard).
    var targetDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PcMonitorAgent");
    Directory.CreateDirectory(targetDir);
    var target = Path.Combine(targetDir, "PcMonitorAgent.exe");
    var self = Environment.ProcessPath ?? throw new InvalidOperationException("Chemin de l'exécutable introuvable.");
    if (!string.Equals(Path.GetFullPath(self), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
    {
        ScQuiet("stop", ServiceName);
        Thread.Sleep(1500);
        File.Copy(self, target, overwrite: true);
    }

    if (ScQuiet("query", ServiceName) != 0)
    {
        Sc("create", ServiceName, "binPath=", $"\"{target}\"", "start=", "delayed-auto", "obj=", "LocalSystem", "DisplayName=", DisplayName);
        Sc("description", ServiceName, "Envoie les mesures matérielles (températures, charge…) au panneau PC Monitor.");
        Sc("failure", ServiceName, "reset=", "86400", "actions=", "restart/10000/restart/30000/restart/60000");
    }
    Sc("start", ServiceName);
    Console.WriteLine($"Service « {DisplayName} » installé et démarré ({target}).");
    return 0;
}

static int Uninstall()
{
    RequireAdmin();
    ScQuiet("stop", ServiceName);
    Thread.Sleep(1500);
    Sc("delete", ServiceName);
    Console.WriteLine("Service supprimé. Pour effacer la configuration : supprimez " + AgentConfig.Directory);
    return 0;
}

static int Test()
{
    RequireAdmin();
    using var c = new Collector(true);
    c.Collect();          // 1re passe : initialise les compteurs
    Thread.Sleep(1000);
    var json = c.Collect().ToJsonString(new JsonSerializerOptions { WriteIndented = true });
    Console.WriteLine(json);
    Console.Error.WriteLine($"\nTaille : {json.Length / 1024.0:F1} Ko");
    return 0;
}

// -------------------------------------------------------------------------------- utilitaires

static void RequireAdmin()
{
    using var id = WindowsIdentity.GetCurrent();
    if (!new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator))
        throw new UnauthorizedAccessException("Lancez cette commande en tant qu'administrateur.");
}

static int Sc(params string[] args) => RunSc(false, args);
static int ScQuiet(params string[] args) => RunSc(true, args);

static int RunSc(bool quiet, string[] args)
{
    var psi = new ProcessStartInfo("sc.exe") { UseShellExecute = false, RedirectStandardOutput = quiet, RedirectStandardError = quiet };
    foreach (var a in args) psi.ArgumentList.Add(a);
    using var p = Process.Start(psi)!;
    if (quiet) { p.StandardOutput.ReadToEnd(); p.StandardError.ReadToEnd(); }
    p.WaitForExit();
    return p.ExitCode;
}

static Dictionary<string, string?> ParseOptions(string[] a)
{
    var d = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
    for (var i = 0; i < a.Length; i++)
    {
        if (!a[i].StartsWith("--")) continue;
        var k = a[i][2..];
        d[k] = i + 1 < a.Length && !a[i + 1].StartsWith("--") ? a[++i] : null;
    }
    return d;
}

static string Get(Dictionary<string, string?> o, string k) =>
    o.TryGetValue(k, out var v) && !string.IsNullOrWhiteSpace(v) ? v.Trim() : throw new ArgumentException($"Option --{k} manquante.");

static string Ask(string prompt)
{
    Console.Write(prompt);
    return (Console.ReadLine() ?? "").Trim();
}

static string AskSecret(string prompt)
{
    Console.Write(prompt);
    var chars = new List<char>();
    while (true)
    {
        var k = Console.ReadKey(intercept: true);
        if (k.Key == ConsoleKey.Enter) break;
        if (k.Key == ConsoleKey.Backspace) { if (chars.Count > 0) { chars.RemoveAt(chars.Count - 1); Console.Write("\b \b"); } continue; }
        if (!char.IsControl(k.KeyChar)) { chars.Add(k.KeyChar); Console.Write('•'); }
    }
    Console.WriteLine();
    return new string(chars.ToArray()).Trim();
}

static void Pause()
{
    Console.WriteLine("\nAppuyez sur une touche pour fermer…");
    try { Console.ReadKey(true); } catch { }
}

static class HostExtensions
{
    public static void ConfigureAgentLogging(this HostApplicationBuilder b)
    {
        b.Logging.ClearProviders();
        b.Logging.AddSimpleConsole(o => { o.SingleLine = true; o.TimestampFormat = "HH:mm:ss "; });
        if (OperatingSystem.IsWindows())
            b.Logging.AddEventLog(s => { s.SourceName = "PcMonitorAgent"; s.LogName = "Application"; });
        b.Logging.SetMinimumLevel(LogLevel.Information);
    }
}
