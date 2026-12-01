namespace PcMonitor.Core;

/// <summary>Versions de l'agent publiées sous forme de Releases GitHub « agent-vX.Y.Z ».</summary>
public static class AgentVersion
{
    public static Version? FromTag(string? tag)
    {
        if (tag is null || !tag.StartsWith("agent-v", StringComparison.Ordinal)) return null;
        return Version.TryParse(tag[7..], out var v) ? Normalize(v) : null;
    }

    public static Version Normalize(Version v) => new(v.Major, v.Minor, Math.Max(0, v.Build));

    /// <summary>Uniquement vers une version strictement plus récente (jamais de retour en arrière).</summary>
    public static bool IsNewer(Version latest, Version current) => Normalize(latest) > Normalize(current);

    /// <summary>
    /// Lien de téléchargement acceptable : HTTPS, sur github.com, dans les Releases du dépôt figé à la compilation.
    /// </summary>
    public static bool IsTrustedAssetUrl(string? url, string repo, string tag, string file)
    {
        if (string.IsNullOrEmpty(url) || string.IsNullOrEmpty(repo)) return false;
        var expected = $"https://github.com/{repo}/releases/download/{tag}/{file}";
        return string.Equals(url, expected, StringComparison.OrdinalIgnoreCase) && !url.Contains("..");
    }

    /// <summary>Lit l'empreinte d'un fichier .sha256 (« HASH  nom »).</summary>
    public static string? ParseSha256File(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var first = text.Trim().Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)[0];
        return first.Length == 64 && first.All(Uri.IsHexDigit) ? first.ToLowerInvariant() : null;
    }
}
