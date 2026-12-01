using System.Text;
using System.Text.Json;

namespace PcMonitor.Core;

/// <summary>Analyseur du format texte KeyValues de Valve (.vdf / .acf).</summary>
public static class KeyValues
{
    public sealed class Node : Dictionary<string, object>
    {
        public Node() : base(StringComparer.OrdinalIgnoreCase) { }
        public string? Str(string key) => TryGetValue(key, out var v) ? v as string : null;
        public Node? Child(string key) => TryGetValue(key, out var v) ? v as Node : null;
        public long? Long(string key) => long.TryParse(Str(key), out var l) ? l : null;
    }

    public static Node Parse(string text)
    {
        int i = 0;
        var root = new Node();
        ParseInto(root, text, ref i, topLevel: true);
        return root;
    }

    private static void ParseInto(Node node, string s, ref int i, bool topLevel)
    {
        while (true)
        {
            SkipWs(s, ref i);
            if (i >= s.Length) return;
            if (s[i] == '}') { i++; if (!topLevel) return; continue; }
            var key = ReadToken(s, ref i);
            if (key is null) return;
            SkipWs(s, ref i);
            if (i < s.Length && s[i] == '{')
            {
                i++;
                var child = new Node();
                ParseInto(child, s, ref i, topLevel: false);
                node[key] = child;
            }
            else
            {
                var val = ReadToken(s, ref i);
                if (val is null) return;
                node[key] = val;
            }
        }
    }

    private static void SkipWs(string s, ref int i)
    {
        while (i < s.Length)
        {
            if (char.IsWhiteSpace(s[i])) { i++; continue; }
            if (s[i] == '/' && i + 1 < s.Length && s[i + 1] == '/')
            {
                while (i < s.Length && s[i] != '\n') i++;
                continue;
            }
            break;
        }
    }

    private static string? ReadToken(string s, ref int i)
    {
        SkipWs(s, ref i);
        if (i >= s.Length) return null;
        var sb = new StringBuilder();
        if (s[i] == '"')
        {
            i++;
            while (i < s.Length && s[i] != '"')
            {
                if (s[i] == '\\' && i + 1 < s.Length)
                {
                    char n = s[i + 1];
                    sb.Append(n switch { 'n' => '\n', 't' => '\t', _ => n });
                    i += 2;
                    continue;
                }
                sb.Append(s[i++]);
            }
            i++; // guillemet fermant
            return sb.ToString();
        }
        while (i < s.Length && !char.IsWhiteSpace(s[i]) && s[i] != '{' && s[i] != '}' && s[i] != '"') sb.Append(s[i++]);
        return sb.Length > 0 ? sb.ToString() : null;
    }
}

/// <summary>État d'un jeu Steam lu dans appmanifest_*.acf.</summary>
public sealed record SteamApp(
    string AppId, string Name, string InstallDir, string LibraryPath, long? SizeOnDisk,
    DateTimeOffset? LastPlayed, DateTimeOffset? LastUpdated, int StateFlags, long? BytesToDownload, long? BytesDownloaded)
{
    public string FullPath => Path.Combine(LibraryPath, "steamapps", "common", InstallDir);
    public bool FullyInstalled => (StateFlags & 4) != 0 && (StateFlags & ~4 & ~0x200) == 0;
    public bool Downloading => BytesToDownload > 0 && BytesDownloaded < BytesToDownload;
}

public static class SteamLibrary
{
    /// <summary>Chemins des bibliothèques depuis libraryfolders.vdf.</summary>
    public static IReadOnlyList<string> LibraryPaths(string libraryFoldersVdf)
    {
        var root = KeyValues.Parse(libraryFoldersVdf);
        var lf = root.Child("libraryfolders") ?? root.Child("LibraryFolders");
        if (lf is null) return Array.Empty<string>();
        var list = new List<string>();
        foreach (var kv in lf)
        {
            if (kv.Value is KeyValues.Node n && n.Str("path") is string p) list.Add(p);
            else if (kv.Value is string s && int.TryParse(kv.Key, out _)) list.Add(s); // ancien format
        }
        return list;
    }

    public static SteamApp? ParseManifest(string acf, string libraryPath)
    {
        var st = KeyValues.Parse(acf).Child("AppState");
        if (st is null) return null;
        var appid = st.Str("appid");
        var name = st.Str("name");
        var dir = st.Str("installdir");
        if (appid is null || name is null || dir is null) return null;
        static DateTimeOffset? Ts(long? v) => v is > 0 ? DateTimeOffset.FromUnixTimeSeconds(v.Value) : null;
        return new SteamApp(appid, name, dir, libraryPath, st.Long("SizeOnDisk"),
            Ts(st.Long("LastPlayed")), Ts(st.Long("LastUpdated")), (int)(st.Long("StateFlags") ?? 0),
            st.Long("BytesToDownload"), st.Long("BytesDownloaded"));
    }

    /// <summary>Outils Steam qui ne sont pas des jeux.</summary>
    public static bool IsTool(SteamApp a) =>
        a.AppId is "228980" or "1070560" or "1391110" or "1628350" or "1493710" or "2180100" ||
        a.Name.StartsWith("Steamworks", StringComparison.OrdinalIgnoreCase) ||
        a.Name.StartsWith("Proton", StringComparison.OrdinalIgnoreCase) ||
        a.Name.Contains("Redistributable", StringComparison.OrdinalIgnoreCase);
}

public sealed record EpicGame(string AppName, string DisplayName, string InstallLocation, long? InstallSize, string? LaunchExecutable);

public static class EpicLibrary
{
    public static EpicGame? ParseManifest(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var r = doc.RootElement;
            string? S(string k) => r.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            long? L(string k) => r.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var l) ? l : null;
            var app = S("AppName"); var name = S("DisplayName"); var loc = S("InstallLocation");
            if (app is null || name is null || loc is null) return null;
            // Les add-ons/DLC n'ont pas d'exécutable de lancement.
            var exe = S("LaunchExecutable");
            if (string.IsNullOrEmpty(exe)) return null;
            return new EpicGame(app, name, loc, L("InstallSize"), exe);
        }
        catch (JsonException) { return null; }
    }
}

/// <summary>Suggestions de désinstallation : gros jeux non lancés depuis longtemps.</summary>
public static class CleanupAdvisor
{
    public static IEnumerable<InstalledGame> Suggest(IEnumerable<InstalledGame> games, DateTimeOffset now,
                                                     IReadOnlyDictionary<string, DateTimeOffset>? ourLastPlayed = null,
                                                     int days = 90, long minBytes = 5L << 30)
    {
        foreach (var g in games)
        {
            DateTimeOffset? last = g.LastPlayed;
            if (ourLastPlayed is not null && ourLastPlayed.TryGetValue(g.Key, out var o) && (last is null || o > last)) last = o;
            if (g.SizeBytes is long size && size >= minBytes && (last is null || (now - last.Value).TotalDays >= days))
                yield return g with { LastPlayed = last };
        }
    }
}
