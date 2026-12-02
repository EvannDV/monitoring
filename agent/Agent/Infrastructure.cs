using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>Appels HTTPS vers les 3 fonctions Supabase réservées à l'agent.</summary>
public sealed class SupabaseApi : IDisposable
{
    private readonly HttpClient _http;
    private readonly string _token;

    public SupabaseApi(AgentConfig cfg)
    {
        _token = cfg.GetToken();
        _http = new HttpClient(new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(10),
            AutomaticDecompression = DecompressionMethods.All,
        })
        {
            BaseAddress = new Uri(cfg.SupabaseUrl.TrimEnd('/') + "/rest/v1/rpc/"),
            Timeout = TimeSpan.FromSeconds(20),
            DefaultRequestVersion = HttpVersion.Version20,
            DefaultVersionPolicy = HttpVersionPolicy.RequestVersionOrLower,
        };
        _http.DefaultRequestHeaders.Add("apikey", cfg.PublicKey);
        _http.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("PcMonitorAgent", Program.Version));
    }

    public Task<JsonNode?> Ingest(JsonObject payload, CancellationToken ct) =>
        Call("ingest_metrics", new JsonObject { ["p_token"] = _token, ["p_data"] = payload }, ct);

    public Task<JsonNode?> Sync(DateTimeOffset? since, CancellationToken ct) =>
        Call("agent_sync", new JsonObject { ["p_token"] = _token, ["p_since"] = since?.ToString("O") }, ct);

    public Task<JsonNode?> Log(List<JsonObject> lines, CancellationToken ct) =>
        Call("agent_log", new JsonObject { ["p_token"] = _token, ["p_lines"] = new JsonArray(lines.Select(l => (JsonNode)l.DeepClone()).ToArray()) }, ct);

    public Task<JsonNode?> Health(JsonObject payload, CancellationToken ct) =>
        Call("agent_health", new JsonObject { ["p_token"] = _token, ["p_payload"] = payload }, ct);

    public Task<JsonNode?> Report(string kind, JsonObject payload, CancellationToken ct) =>
        Call("agent_report", new JsonObject { ["p_token"] = _token, ["p_kind"] = kind, ["p_payload"] = payload }, ct);

    private async Task<JsonNode?> Call(string fn, JsonObject body, CancellationToken ct)
    {
        using var content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        using var resp = await _http.PostAsync(fn, content, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new ApiException((int)resp.StatusCode, text.Length > 300 ? text[..300] : text);
        return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
    }

    public void Dispose() => _http.Dispose();
}

public sealed class ApiException : Exception
{
    public int Status { get; }
    public bool InvalidToken => Message.Contains("invalid token");
    public bool RateLimited => Message.Contains("rate limited");
    public ApiException(int status, string body) : base(body) => Status = status;
}

/// <summary>Politique reçue du serveur (déjà nettoyée côté serveur, revalidée ici).</summary>
public sealed class Policy
{
    public bool GameModeEnabled { get; init; }
    public bool GameModePowerPlan { get; init; } = true;
    public string[] Suspend { get; init; } = Array.Empty<string>();
    public string[] Close { get; init; } = Array.Empty<string>();
    public bool RgbEnabled { get; init; }
    public string RgbSource { get; init; } = "gpu_temp";
    public double RgbCool { get; init; } = 50;
    public double RgbHot { get; init; } = 80;
    public string RgbCoolColor { get; init; } = "#00d4ff";
    public string RgbHotColor { get; init; } = "#ff2d55";
    public string[] PingTargets { get; init; } = Array.Empty<string>();
    public double AlertCpuTemp { get; init; } = 95;
    public double AlertGpuTemp { get; init; } = 88;
    public double AlertSsdTemp { get; init; } = 70;
    public double AlertPingMs { get; init; } = 150;
    public double AlertLossPct { get; init; } = 5;
    public bool SendProcesses { get; init; } = true;

    public static Policy From(JsonNode? p)
    {
        if (p is not JsonObject o) return new Policy();
        static string[] Arr(JsonNode? n) => n is JsonArray a
            ? a.Select(x => x?.GetValue<string>() ?? "").Where(s => s.Length is > 0 and <= 253).Take(30).ToArray()
            : Array.Empty<string>();
        static double D(JsonNode? n, double d) { try { return n?.GetValue<double>() ?? d; } catch { return d; } }
        static bool B(JsonNode? n, bool d) { try { return n?.GetValue<bool>() ?? d; } catch { return d; } }
        static string S(JsonNode? n, string d) { try { return n?.GetValue<string>() ?? d; } catch { return d; } }
        var gm = o["game_mode"]; var rgb = o["rgb"]; var al = o["alerts"];
        return new Policy
        {
            GameModeEnabled = B(gm?["enabled"], false),
            GameModePowerPlan = B(gm?["power_plan"], true),
            Suspend = Arr(gm?["suspend"]),
            Close = Arr(gm?["close"]),
            RgbEnabled = B(rgb?["enabled"], false),
            RgbSource = S(rgb?["source"], "gpu_temp"),
            RgbCool = D(rgb?["cool"], 50),
            RgbHot = D(rgb?["hot"], 80),
            RgbCoolColor = S(rgb?["cool_color"], "#00d4ff"),
            RgbHotColor = S(rgb?["hot_color"], "#ff2d55"),
            PingTargets = Arr(o["net"]?["targets"]),
            AlertCpuTemp = D(al?["cpu_temp"], 95),
            AlertGpuTemp = D(al?["gpu_temp"], 88),
            AlertSsdTemp = D(al?["ssd_temp"], 70),
            AlertPingMs = D(al?["ping_ms"], 150),
            AlertLossPct = D(al?["loss_pct"], 5),
            SendProcesses = B(o["privacy"]?["send_processes"], true),
        };
    }
}

/// <summary>Petit état persistant (dernières parties, dernier contrôle des plantages…).</summary>
public sealed class LocalState
{
    public Dictionary<string, DateTimeOffset> LastPlayed { get; set; } = new();
    public DateTime? LastCrashCheckUtc { get; set; }
    public Dictionary<string, long> DirSizes { get; set; } = new();
    public DateTime? DirSizesAtUtc { get; set; }
    public DateTime? LastDiskSpaceAlertUtc { get; set; }
    public string? UltimatePlanGuid { get; set; }

    private static readonly object Lock = new();
    private static string FilePath => Path.Combine(AgentConfig.Directory, "state.json");

    public static LocalState Load()
    {
        try { return JsonSerializer.Deserialize<LocalState>(File.ReadAllText(FilePath)) ?? new(); }
        catch { return new(); }
    }

    public void Save()
    {
        lock (Lock)
        {
            try
            {
                var tmp = FilePath + ".tmp";
                File.WriteAllText(tmp, JsonSerializer.Serialize(this));
                File.Move(tmp, FilePath, overwrite: true);
            }
            catch { /* non bloquant */ }
        }
    }
}

/// <summary>File d'événements à envoyer au serveur (alertes), traitée par le Worker.</summary>
public sealed class EventQueue
{
    private readonly System.Collections.Concurrent.ConcurrentQueue<JsonObject> _q = new();

    public void Raise(string kind, string severity, string title, string? message = null, JsonObject? data = null)
    {
        if (_q.Count > 100) return;
        var o = new JsonObject { ["kind"] = kind, ["severity"] = severity, ["title"] = title };
        if (message is not null) o["message"] = message;
        if (data is not null) o["data"] = data;
        _q.Enqueue(o);
    }

    public bool TryDequeue(out JsonObject e) => _q.TryDequeue(out e!);
    public void Requeue(JsonObject e) => _q.Enqueue(e);
}
