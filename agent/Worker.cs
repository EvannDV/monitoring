using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>
/// Boucle principale : collecte puis envoi HTTPS sortant vers Supabase.
/// L'agent n'ouvre aucun port et n'exécute aucune commande reçue : il ne fait qu'envoyer.
/// </summary>
public sealed class Worker : BackgroundService
{
    private readonly ILogger<Worker> _log;
    private readonly AgentConfig _cfg;

    public Worker(ILogger<Worker> log, AgentConfig cfg)
    {
        _log = log;
        _cfg = cfg;
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var token = _cfg.GetToken();
        using var http = new HttpClient(new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(10),
            AutomaticDecompression = DecompressionMethods.All,
        })
        {
            BaseAddress = new Uri(_cfg.SupabaseUrl.TrimEnd('/') + "/"),
            Timeout = TimeSpan.FromSeconds(15),
            DefaultRequestVersion = HttpVersion.Version20,
            DefaultVersionPolicy = HttpVersionPolicy.RequestVersionOrLower,
        };
        http.DefaultRequestHeaders.Add("apikey", _cfg.PublicKey);
        http.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("PcMonitorAgent", Collector.Version));

        using var collector = new Collector(_cfg.SendProcesses);
        var interval = TimeSpan.FromSeconds(_cfg.IntervalSeconds);
        var failures = 0;
        _log.LogInformation("Agent démarré — envoi toutes les {Interval}s vers {Url}", _cfg.IntervalSeconds, _cfg.SupabaseUrl);

        while (!ct.IsCancellationRequested)
        {
            var delay = interval;
            try
            {
                var payload = collector.Collect();
                var body = new JsonObject { ["p_token"] = token, ["p_data"] = payload };
                using var content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
                using var resp = await http.PostAsync("rest/v1/rpc/ingest_metrics", content, ct);

                if (resp.IsSuccessStatusCode)
                {
                    if (failures > 0) _log.LogInformation("Connexion rétablie.");
                    failures = 0;
                }
                else
                {
                    var text = await resp.Content.ReadAsStringAsync(ct);
                    failures++;
                    if (text.Contains("invalid token"))
                    {
                        _log.LogError("Token refusé (révoqué ou incorrect). Nouvel essai dans 5 min.");
                        delay = TimeSpan.FromMinutes(5);
                    }
                    else
                    {
                        _log.LogWarning("Envoi refusé ({Status}) : {Body}", (int)resp.StatusCode, Truncate(text, 300));
                        delay = Backoff(failures, interval);
                    }
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                failures++;
                delay = Backoff(failures, interval);
                _log.LogWarning("Erreur d'envoi ({Count}) : {Message}", failures, ex.Message);
            }

            try { await Task.Delay(delay, ct); } catch (OperationCanceledException) { break; }
        }
    }

    private static TimeSpan Backoff(int failures, TimeSpan baseInterval)
    {
        var secs = Math.Min(300, baseInterval.TotalSeconds * Math.Pow(2, Math.Min(failures, 8)));
        return TimeSpan.FromSeconds(secs + Random.Shared.NextDouble() * 3);
    }

    private static string Truncate(string s, int n) => s.Length <= n ? s : s[..n];
}
