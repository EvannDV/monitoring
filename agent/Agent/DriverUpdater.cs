using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>
/// Mises à jour de pilotes via l'API Windows Update (WUA). Seuls des pilotes signés et
/// proposés par Microsoft pour CE PC peuvent être installés : aucun exécutable arbitraire.
/// Aucun redémarrage n'est jamais forcé.
/// </summary>
public static class DriverUpdater
{
    private const string Criteria = "IsInstalled=0 and Type='Driver' and IsHidden=0";

    private static dynamic NewSession()
    {
        var t = Type.GetTypeFromProgID("Microsoft.Update.Session") ?? throw new PlatformNotSupportedException("Windows Update indisponible");
        dynamic s = Activator.CreateInstance(t)!;
        s.ClientApplicationID = "PC Monitor Agent";
        return s;
    }

    /// <summary>Liste les pilotes disponibles (peut prendre plusieurs minutes).</summary>
    public static JsonArray Scan()
    {
        dynamic session = NewSession();
        dynamic searcher = session.CreateUpdateSearcher();
        searcher.Online = true;
        dynamic result = searcher.Search(Criteria);
        var arr = new JsonArray();
        int n = result.Updates.Count;
        for (int i = 0; i < n && i < 50; i++)
        {
            dynamic u = result.Updates[i];
            string id = u.Identity.UpdateID;
            string? date = null;
            try { date = ((DateTime)u.DriverVerDate).ToString("yyyy-MM-dd"); } catch { }
            double? size = null;
            try { size = Convert.ToDouble(u.MaxDownloadSize); } catch { }
            arr.Add(new JsonObject
            {
                ["id"] = id.ToLowerInvariant(),
                ["title"] = Collector.Trunc((string)u.Title, 200),
                ["class"] = Collector.Trunc(SafeStr(() => (string)u.DriverClass), 40),
                ["manufacturer"] = Collector.Trunc(SafeStr(() => (string)u.DriverManufacturer), 80),
                ["model"] = Collector.Trunc(SafeStr(() => (string)u.DriverModel), 120),
                ["date"] = date,
                ["size"] = size,
            });
        }
        return arr;
    }

    /// <summary>Télécharge et installe les mises à jour demandées (identifiants Windows Update).</summary>
    public static JsonObject Install(IReadOnlyCollection<string> ids)
    {
        var wanted = new HashSet<string>(ids.Select(x => x.ToLowerInvariant()));
        dynamic session = NewSession();
        dynamic searcher = session.CreateUpdateSearcher();
        searcher.Online = true;
        dynamic result = searcher.Search(Criteria);

        var collType = Type.GetTypeFromProgID("Microsoft.Update.UpdateColl")!;
        dynamic coll = Activator.CreateInstance(collType)!;
        var titles = new List<string>();
        int n = result.Updates.Count;
        for (int i = 0; i < n; i++)
        {
            dynamic u = result.Updates[i];
            string id = ((string)u.Identity.UpdateID).ToLowerInvariant();
            if (!wanted.Contains(id)) continue;
            if (!(bool)u.EulaAccepted) u.AcceptEula();
            coll.Add(u);
            titles.Add((string)u.Title);
        }
        if ((int)coll.Count == 0) throw new InvalidOperationException("Ces mises à jour ne sont plus proposées par Windows Update (déjà installées ?).");

        dynamic downloader = session.CreateUpdateDownloader();
        downloader.Updates = coll;
        downloader.Download();

        dynamic installer = session.CreateUpdateInstaller();
        installer.Updates = coll;
        dynamic r = installer.Install();
        int code = (int)r.ResultCode;
        bool reboot = (bool)r.RebootRequired;
        var details = new JsonArray();
        for (int i = 0; i < titles.Count; i++)
        {
            int c = (int)r.GetUpdateResult(i).ResultCode;
            details.Add(new JsonObject { ["title"] = Collector.Trunc(titles[i], 200), ["ok"] = c is 2 or 3 });
        }
        return new JsonObject
        {
            ["ok"] = code is 2 or 3,
            ["reboot_required"] = reboot,
            ["installed"] = details,
        };
    }

    private static string SafeStr(Func<string> f) { try { return f() ?? ""; } catch { return ""; } }
}
