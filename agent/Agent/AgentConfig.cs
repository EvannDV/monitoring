using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PcMonitorAgent;

/// <summary>
/// Configuration stockée dans %ProgramData%\PcMonitorAgent\config.json.
/// Le token est chiffré avec DPAPI (portée machine) et le dossier n'est
/// accessible qu'à SYSTEM et aux Administrateurs.
/// </summary>
public sealed partial class AgentConfig
{
    public string SupabaseUrl { get; set; } = "";
    public string PublicKey { get; set; } = "";
    public string EncryptedToken { get; set; } = "";
    public int IntervalSeconds { get; set; } = 2;
    public bool SendProcesses { get; set; } = true;

    /// <summary>
    /// Autorise les actions demandées depuis le panneau (benchmark, mode jeu, installation Steam…).
    /// Désactivé par défaut : c'est le propriétaire du PC qui décide, localement.
    /// </summary>
    public bool AllowRemoteActions { get; set; }

    /// <summary>
    /// Autorise l'installation à distance de pilotes proposés par Windows Update
    /// (par le propriétaire du PC ou un admin, depuis le panneau). Désactivé par défaut.
    /// </summary>
    public bool AllowDriverUpdates { get; set; }

    /// <summary>
    /// Installe les nouvelles versions de l'agent publiées dans les Releases GitHub du dépôt officiel
    /// (automatiquement, ou à la demande depuis le panneau). Activé par défaut.
    /// </summary>
    public bool AutoUpdate { get; set; } = true;

    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("PcMonitorAgent/v1/token");
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    public static string Directory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PcMonitorAgent");

    public static string FilePath => Path.Combine(Directory, "config.json");

    [GeneratedRegex("^pcm_[0-9a-f]{64}$")]
    private static partial Regex TokenRegex();

    [GeneratedRegex(@"^https://[a-z0-9-]+(\.[a-z0-9-]+)+/?$")]
    private static partial Regex UrlRegex();

    public static bool IsValidToken(string t) => TokenRegex().IsMatch(t);
    public static bool IsValidUrl(string u) => UrlRegex().IsMatch(u);

    public string GetToken()
    {
        var data = ProtectedData.Unprotect(Convert.FromBase64String(EncryptedToken), Entropy, DataProtectionScope.LocalMachine);
        return Encoding.UTF8.GetString(data);
    }

    public void SetToken(string token)
    {
        var data = ProtectedData.Protect(Encoding.UTF8.GetBytes(token), Entropy, DataProtectionScope.LocalMachine);
        EncryptedToken = Convert.ToBase64String(data);
    }

    public void Validate()
    {
        if (!IsValidUrl(SupabaseUrl)) throw new InvalidOperationException("URL Supabase invalide (https:// obligatoire).");
        if (string.IsNullOrWhiteSpace(PublicKey) || PublicKey.Length > 1024) throw new InvalidOperationException("Clé publique invalide.");
        if (string.IsNullOrEmpty(EncryptedToken)) throw new InvalidOperationException("Token manquant.");
        IntervalSeconds = Math.Clamp(IntervalSeconds, 1, 300);
    }

    public static AgentConfig Load()
    {
        if (!File.Exists(FilePath))
            throw new FileNotFoundException($"Configuration absente ({FilePath}). Lancez d'abord : PcMonitorAgent.exe setup");
        var cfg = JsonSerializer.Deserialize<AgentConfig>(File.ReadAllText(FilePath))
                  ?? throw new InvalidOperationException("Configuration illisible.");
        cfg.Validate();
        return cfg;
    }

    public void Save()
    {
        Validate();
        System.IO.Directory.CreateDirectory(Directory);
        LockDown(Directory);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(this, JsonOpts));
    }

    /// <summary>Dossier : héritage coupé, accès complet SYSTEM + Administrateurs uniquement.</summary>
    private static void LockDown(string dir)
    {
        var info = new DirectoryInfo(dir);
        var sec = new DirectorySecurity();
        sec.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        const InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        foreach (var sid in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
        {
            sec.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null),
                FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        }
        info.SetAccessControl(sec);
    }
}
