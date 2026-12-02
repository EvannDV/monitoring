using System.Diagnostics;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Hosting.WindowsServices;
using Microsoft.Win32;

namespace PcMonitorAgent;

public static class Program
{
    /// <summary>Version figée à la compilation (le workflow la tire du tag agent-vX.Y.Z).</summary>
    public static string Version { get; } = Updater.Current.ToString(3);
    private const string ServiceName = "PcMonitorAgent";
    private const string DisplayName = "PC Monitor Agent";
    private const string RunKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValue = "PcMonitorOverlay";

    public static AgentConfig? Config { get; private set; }

    [STAThread]
    public static int Main(string[] args)
    {
        if (WindowsServiceHelpers.IsWindowsService()) return RunHost(args);

        var command = args.Length > 0 ? args[0].ToLowerInvariant() : "wizard";
        if (command == "overlay") return RunOverlay();
        // Lancé par le service (SYSTEM) après le remplacement de l'exe : redémarre, vérifie, revient en arrière si besoin.
        if (command == "finish-update") return IsAdmin() ? Updater.Finish(args) : 1;

        // Les commandes d'installation exigent les droits administrateur : relance via l'UAC.
        if (command is "wizard" or "setup" or "install" or "uninstall" or "run" or "test" && !IsAdmin())
            return Elevated(args);

        // Exe sans console (WinExe) : on s'attache à la console du terminal, sinon on en crée une.
        if (command == "wizard" || !AttachConsole(-1)) AllocConsole();

        try
        {
            return command switch
            {
                "wizard" => Wizard(),
                "setup" => Setup(ParseOptions(args.Skip(1).ToArray())),
                "install" => Install(),
                "uninstall" => Uninstall(),
                "run" => RunHost(args),
                "test" => Test(),
                "status" => Sc("query", ServiceName),
                _ => Help(),
            };
        }
        catch (Exception ex)
        {
            Console.ForegroundColor = ConsoleColor.Red;
            Console.Error.WriteLine("Erreur : " + ex.Message);
            Console.ResetColor();
            if (command == "wizard") Pause();
            return 1;
        }
    }

    // ------------------------------------------------------------------ modes

    private static int RunHost(string[] args)
    {
        var cfg = AgentConfig.Load();
        Config = cfg;
        Updater.Cleanup();
        var builder = Host.CreateApplicationBuilder(args);
        builder.Services.AddWindowsService(o => o.ServiceName = ServiceName);
        builder.Services.AddSingleton(cfg);
        builder.Services.AddHostedService<Worker>();
        builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = TimeSpan.FromSeconds(15));
        builder.Logging.ClearProviders();
        builder.Logging.AddSimpleConsole(o => { o.SingleLine = true; o.TimestampFormat = "HH:mm:ss "; });
        builder.Logging.AddEventLog(s => { s.SourceName = ServiceName; s.LogName = "Application"; });
        builder.Logging.AddProvider(RemoteLogSink.Instance);   // journal en direct sur le site
        builder.Logging.SetMinimumLevel(LogLevel.Information);
        builder.Build().Run();
        return 0;
    }

    private static int RunOverlay()
    {
        using var mutex = new Mutex(true, @"Local\PcMonitorAgentOverlay", out var first);
        if (!first) return 0;
        Application.EnableVisualStyles();
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.Run(new OverlayForm());
        return 0;
    }

    private static int Help()
    {
        Console.WriteLine($"""
            PC Monitor Agent {Version}

            Utilisation :
              PcMonitorAgent.exe                 Assistant interactif (configuration + installation)
              PcMonitorAgent.exe setup --url https://xxx.supabase.co --key <clé publique> --token pcm_...
                                       [--interval 2] [--no-processes] [--allow-remote] [--allow-drivers] [--no-auto-update]
              PcMonitorAgent.exe install         Installe et démarre le service + l'overlay
              PcMonitorAgent.exe uninstall       Supprime le service et l'overlay
              PcMonitorAgent.exe test            Affiche une mesure (JSON) sans rien envoyer
              PcMonitorAgent.exe run             Exécute l'agent dans la console (debug)
              PcMonitorAgent.exe status          État du service
              PcMonitorAgent.exe overlay         Overlay en jeu (lancé automatiquement à l'ouverture de session)

            --allow-remote autorise les actions demandées depuis le panneau (Boost, benchmark, mode jeu,
            installation Steam). --allow-drivers autorise l'installation de pilotes Windows Update.
            Sans ces options, l'agent ne fait qu'envoyer des mesures.
            Mises à jour : l'agent s'installe tout seul les nouvelles versions publiées sur
            github.com/{Updater.Repo} (empreinte vérifiée). --no-auto-update les désactive.
            """);
        return 0;
    }

    private static int Wizard()
    {
        Console.WriteLine($"=== PC Monitor Agent {Version} — installation ===\n");
        var url = Ask("URL du projet Supabase (https://xxxx.supabase.co) : ").TrimEnd('/');
        var key = Ask("Clé publique Supabase (anon / publishable) : ");
        var token = AskSecret("Token de l'agent (pcm_..., généré dans le panneau) : ");
        Console.WriteLine("\nActions à distance : permettre au panneau de lancer un benchmark, d'activer le mode jeu");
        Console.WriteLine("ou de demander une installation Steam sur ce PC (aucune autre commande n'existe).");
        var remote = Ask("Autoriser ces actions (dont le bouton Boost) ? (o/N) : ").Trim().ToLowerInvariant() is "o" or "oui" or "y" or "yes";
        Console.WriteLine("\nPilotes : permettre d'installer depuis le panneau les pilotes proposés par Windows Update");
        Console.WriteLine("(uniquement des pilotes signés Microsoft pour ce PC, jamais de redémarrage forcé).");
        var drivers = Ask("Autoriser ? (o/N) : ").Trim().ToLowerInvariant() is "o" or "oui" or "y" or "yes";
        Console.WriteLine($"\nMises à jour : installer automatiquement les nouvelles versions de l'agent publiées sur");
        Console.WriteLine($"github.com/{Updater.Repo} (empreinte vérifiée, jamais pendant une partie).");
        var auto = Ask("Activer les mises à jour automatiques ? (O/n) : ").Trim().ToLowerInvariant() is not ("n" or "non" or "no");
        var cfg = BuildConfig(url, key, token, 2, true, remote);
        cfg.AllowDriverUpdates = drivers;
        cfg.AutoUpdate = auto;
        cfg.Save();
        Console.WriteLine($"\nConfiguration enregistrée (token chiffré) dans {AgentConfig.FilePath}");
        Install();
        Pause();
        return 0;
    }

    private static int Setup(Dictionary<string, string?> o)
    {
        var interval = o.TryGetValue("interval", out var i) && int.TryParse(i, out var n) ? n : 2;
        var cfg = BuildConfig(Get(o, "url").TrimEnd('/'), Get(o, "key"), Get(o, "token"), interval,
                              !o.ContainsKey("no-processes"), o.ContainsKey("allow-remote"));
        cfg.AllowDriverUpdates = o.ContainsKey("allow-drivers");
        cfg.AutoUpdate = !o.ContainsKey("no-auto-update");
        cfg.Save();
        Console.WriteLine($"Configuration enregistrée (token chiffré DPAPI) : {AgentConfig.FilePath}");
        return 0;
    }

    private static AgentConfig BuildConfig(string url, string key, string token, int interval, bool processes, bool remote)
    {
        if (!AgentConfig.IsValidUrl(url)) throw new ArgumentException("URL invalide : elle doit commencer par https://");
        if (!AgentConfig.IsValidToken(token)) throw new ArgumentException("Token invalide : format attendu pcm_ + 64 caractères hexadécimaux.");
        var cfg = new AgentConfig
        {
            SupabaseUrl = url, PublicKey = key.Trim(), IntervalSeconds = interval, SendProcesses = processes, AllowRemoteActions = remote,
        };
        cfg.SetToken(token);
        cfg.Validate();
        return cfg;
    }

    private static int Install()
    {
        AgentConfig.Load(); // vérifie la configuration
        var targetDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PcMonitorAgent");
        Directory.CreateDirectory(targetDir);
        var target = Path.Combine(targetDir, "PcMonitorAgent.exe");
        var self = Environment.ProcessPath ?? throw new InvalidOperationException("Chemin de l'exécutable introuvable.");

        ScQuiet("stop", ServiceName);
        KillOverlays();
        Thread.Sleep(2000);
        if (!string.Equals(Path.GetFullPath(self), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
            File.Copy(self, target, overwrite: true);
        var pm = FrameMonitor.ExtractPresentMon(targetDir);
        Console.WriteLine(pm ? "PresentMon installé (FPS / frametimes)." : "PresentMon absent de cette version : les FPS ne seront pas mesurés.");

        if (ScQuiet("query", ServiceName) != 0)
        {
            Sc("create", ServiceName, "binPath=", $"\"{target}\"", "start=", "delayed-auto", "obj=", "LocalSystem", "DisplayName=", DisplayName);
            Sc("description", ServiceName, "Envoie les mesures matérielles, réseau et de jeu au panneau PC Monitor.");
            Sc("failure", ServiceName, "reset=", "86400", "actions=", "restart/10000/restart/30000/restart/60000");
        }
        Sc("start", ServiceName);

        // Overlay en jeu : démarré à chaque ouverture de session, en utilisateur normal.
        using (var run = Registry.LocalMachine.CreateSubKey(RunKey))
            run.SetValue(RunValue, $"\"{target}\" overlay");
        // Tâche planifiée : lance l'overlay à chaque ouverture de session, en utilisateur normal,
        // et tout de suite pour la session en cours (sans attendre une déconnexion).
        if (!RegisterOverlayTask(target))
        {
            try { Process.Start(new ProcessStartInfo("runas.exe", $"/trustlevel:0x20000 \"\\\"{target}\\\" overlay\"") { UseShellExecute = false, CreateNoWindow = true }); }
            catch { /* l'overlay démarrera à la prochaine ouverture de session */ }
        }

        Console.WriteLine($"Service « {DisplayName} » installé et démarré ({target}).");
        Console.WriteLine("Overlay en jeu : Ctrl+Maj+F10 pour l'afficher ou le masquer ; clic droit sur l'icône PC Monitor (près de l'horloge) pour la position, la taille et le mode.");
        return 0;
    }

    private static int Uninstall()
    {
        ScQuiet("stop", ServiceName);
        Thread.Sleep(2000);
        Sc("delete", ServiceName);
        using (var run = Registry.LocalMachine.OpenSubKey(RunKey, writable: true)) run?.DeleteValue(RunValue, false);
        RunQuiet("schtasks", "/delete", "/tn", OverlayTask, "/f");
        KillOverlays();
        Console.WriteLine("Service et overlay supprimés. Pour effacer la configuration : supprimez " + AgentConfig.Directory);
        return 0;
    }

    private static int Test()
    {
        using var c = new Collector();
        c.Collect(false, true);
        Thread.Sleep(1000);
        var json = c.Collect(true, true).ToJsonString(new JsonSerializerOptions { WriteIndented = true });
        Console.WriteLine(json);
        var wifi = Wlan.Current();
        if (wifi is not null) Console.WriteLine($"\nWi-Fi : {wifi.Ssid} · signal {wifi.SignalPct} % · {wifi.Phy} · {wifi.Band}");
        Console.Error.WriteLine($"\nTaille : {json.Length / 1024.0:F1} Ko · PresentMon : {(FrameMonitor.PresentMonPath() ?? "non installé")}");
        return 0;
    }

    // ------------------------------------------------------------------ utilitaires

    private static bool IsAdmin()
    {
        using var id = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator);
    }

    /// <summary>Relance la commande en administrateur (UAC).</summary>
    private static int Elevated(string[] args)
    {
        var psi = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = true, Verb = "runas" };
        foreach (var a in args) psi.ArgumentList.Add(a);
        try
        {
            using var p = Process.Start(psi);
            p?.WaitForExit();
            return p?.ExitCode ?? 1;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            MessageBox.Show("Les droits administrateur sont nécessaires pour installer PC Monitor Agent.", "PC Monitor", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll")] private static extern bool AttachConsole(int pid);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] private static extern bool AllocConsole();

    private static void KillOverlays()
    {
        foreach (var p in Process.GetProcessesByName("PcMonitorAgent"))
        {
            using (p)
            {
                if (p.Id == Environment.ProcessId) continue;
                try { if (p.SessionId != 0) p.Kill(); } catch { }
            }
        }
    }

    private const string OverlayTask = "PC Monitor Overlay";

    private static bool RegisterOverlayTask(string exe)
    {
        try
        {
            var xml = $"""
                <?xml version="1.0" encoding="UTF-16"?>
                <Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
                  <RegistrationInfo><Description>Overlay en jeu et notifications de PC Monitor</Description></RegistrationInfo>
                  <Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers>
                  <Principals><Principal id="Users"><GroupId>S-1-5-32-545</GroupId><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
                  <Settings>
                    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
                    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
                    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
                    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
                    <Priority>7</Priority>
                  </Settings>
                  <Actions Context="Users"><Exec><Command>"{System.Security.SecurityElement.Escape(exe)}"</Command><Arguments>overlay</Arguments></Exec></Actions>
                </Task>
                """;
            var file = Path.Combine(Path.GetTempPath(), "pcmonitor-overlay-task.xml");
            File.WriteAllText(file, xml, Encoding.Unicode);
            var ok = RunQuiet("schtasks", "/create", "/tn", OverlayTask, "/xml", file, "/f") == 0;
            try { File.Delete(file); } catch { }
            if (ok) RunQuiet("schtasks", "/run", "/tn", OverlayTask);
            return ok;
        }
        catch { return false; }
    }

    private static int RunQuiet(string exe, params string[] args)
    {
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        p.StandardOutput.ReadToEnd(); p.StandardError.ReadToEnd();
        p.WaitForExit();
        return p.ExitCode;
    }

    private static int Sc(params string[] args) => RunSc(false, args);
    private static int ScQuiet(params string[] args) => RunSc(true, args);

    private static int RunSc(bool quiet, string[] args)
    {
        var psi = new ProcessStartInfo("sc.exe") { UseShellExecute = false, RedirectStandardOutput = quiet, RedirectStandardError = quiet };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        if (quiet) { p.StandardOutput.ReadToEnd(); p.StandardError.ReadToEnd(); }
        p.WaitForExit();
        return p.ExitCode;
    }

    private static Dictionary<string, string?> ParseOptions(string[] a)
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

    private static string Get(Dictionary<string, string?> o, string k) =>
        o.TryGetValue(k, out var v) && !string.IsNullOrWhiteSpace(v) ? v.Trim() : throw new ArgumentException($"Option --{k} manquante.");

    private static string Ask(string prompt)
    {
        Console.Write(prompt);
        return (Console.ReadLine() ?? "").Trim();
    }

    private static string AskSecret(string prompt)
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

    private static void Pause()
    {
        Console.WriteLine("\nAppuyez sur une touche pour fermer…");
        try { Console.ReadKey(true); } catch { }
    }
}
