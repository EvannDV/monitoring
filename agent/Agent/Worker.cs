using System.Text.Json.Nodes;
using PcMonitor.Core;

namespace PcMonitorAgent;

/// <summary>
/// Orchestrateur : collecte toutes les ~2 s, synchronisation (politique + commandes) toutes les
/// 20 s, inventaire toutes les 6 h. Connexions sortantes HTTPS uniquement.
/// </summary>
public sealed class Worker : BackgroundService
{
    private readonly ILogger<Worker> _log;
    private readonly AgentConfig _cfg;
    private readonly LocalState _state = LocalState.Load();
    private readonly EventQueue _events = new();
    private Policy _policy = new();

    // Alertes soutenues (évitent de réagir à un simple pic).
    private readonly SustainedCondition _cpuHot = new(TimeSpan.FromSeconds(20));
    private readonly SustainedCondition _gpuHot = new(TimeSpan.FromSeconds(20));
    private readonly SustainedCondition _ssdHot = new(TimeSpan.FromSeconds(60));
    private readonly SustainedCondition _throttle = new(TimeSpan.FromSeconds(60));
    private readonly SustainedCondition _netBad = new(TimeSpan.FromSeconds(30));
    private readonly SustainedCondition _hog = new(TimeSpan.FromSeconds(30));

    public Worker(ILogger<Worker> log, AgentConfig cfg) { _log = log; _cfg = cfg; }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var api = new SupabaseApi(_cfg);
        using var collector = new Collector();
        var inventory = new Inventory(_log, _state, _events);
        using var net = new NetworkMonitor(_log);
        using var overlay = new OverlayBroadcaster(_log);
        using var frames = new FrameMonitor(_log, () => inventory.Games, () => overlay.Foreground);
        using var gameMode = new GameMode(_log, _events);
        using var boost = new BoostEngine(_log, _state);
        DateTime nextBoostMaintain = DateTime.MinValue;
        using var rgb = new RgbController(_log);
        var commandsBusy = 0;
        var driversBusy = 0;
        var healthy = false;
        var updateBusy = 0;
        var pendingCommands = new System.Collections.Concurrent.ConcurrentQueue<JsonObject>();
        DateTimeOffset? syncSince = null;

        // Démarrage
        _ = Task.Run(() => { try { inventory.ScanGames(); } catch (Exception ex) { _log.LogWarning("Inventaire : {M}", ex.Message); } }, ct);
        net.Start();
        overlay.Start();
        CrashDetector.Check(_state, _events, _log);

        frames.GameStarted += s =>
        {
            net.SetGamePid(s.Game.Pid);
            if (_policy.GameModeEnabled) gameMode.Enter(_policy, s.Game.Pid, manual: false);
            if (boost.Active) boost.Maintain(s.Game.Pid);   // Boost déjà actif : le jeu passe en priorité
        };
        frames.GameEnded += s =>
        {
            net.SetGamePid(null);
            if (gameMode.Active && !gameMode.Manual) gameMode.Exit();
            if (boost.Active) boost.Stop();   // le Boost se termine avec la partie
            _state.LastPlayed[s.Game.Key] = DateTimeOffset.UtcNow;
            _state.Save();
            var report = FrameMonitor.BuildSessionReport(s, inventory.GpuDriverFriendly);
            _ = Task.Run(async () =>
            {
                for (int i = 0; i < 5; i++)
                {
                    try { await api.Report("session", report, ct); return; }
                    catch (Exception ex) { _log.LogWarning("Envoi de session : {M}", ex.Message); await Task.Delay(TimeSpan.FromSeconds(30 * (i + 1)), ct); }
                }
            }, ct);
        };

        var interval = TimeSpan.FromSeconds(_cfg.IntervalSeconds);
        DateTime nextSync = DateTime.MinValue, nextInventory = DateTime.UtcNow.AddSeconds(45), nextSensors = DateTime.MinValue,
                 nextSteam = DateTime.UtcNow.AddSeconds(60), nextRescan = DateTime.UtcNow.AddHours(6),
                 nextDrivers = DateTime.UtcNow.AddMinutes(10), nextUpdate = DateTime.UtcNow.AddMinutes(5);
        int failures = 0;
        foreach (var line in Updater.TakeUpdateLog()) _log.LogInformation("Mise à jour · {Line}", line.Length > 20 ? line[20..] : line);
        _log.LogInformation("Agent {V} démarré (actions à distance : {R}).", Program.Version, _cfg.AllowRemoteActions ? "autorisées" : "refusées");

        while (!ct.IsCancellationRequested)
        {
            var delay = interval;
            var now = DateTime.UtcNow;
            try
            {
                // ---------------- collecte
                bool sensors = now >= nextSensors;
                if (sensors) nextSensors = now.AddSeconds(10);
                var payload = collector.Collect(sensors, _policy.SendProcesses && _cfg.SendProcesses);
                var hw = collector.Last;
                if (!healthy) { healthy = true; Updater.MarkHealthy(); }   // confirme une éventuelle mise à jour
                net.Sample();
                var gameStats = net.GameStats;
                var pingNow = gameStats is { LossPct: < 100 } ? gameStats.AvgMs : net.InternetStats?.AvgMs;
                frames.Tick(hw, pingNow, collector.LastProcesses, net.LastNetByPid);
                rgb.Update(_policy, hw);

                var pidNames = collector.LastProcesses.ToDictionary(p => p.Pid, p => p.Name);
                string? PidName(int pid) => pidNames.TryGetValue(pid, out var n) ? n : null;

                var summary = (JsonObject)payload["summary"]!;
                summary["net_down"] = Math.Round(net.RxPerSec);
                summary["net_up"] = Math.Round(net.TxPerSec);
                summary["ping_ms"] = pingNow;
                summary["jitter_ms"] = (gameStats is { LossPct: < 100 } ? gameStats : net.InternetStats)?.JitterMs;
                summary["loss_pct"] = (gameStats is { LossPct: < 100 } ? gameStats : net.InternetStats)?.LossPct;
                var game = frames.LiveJson();
                summary["fps"] = game?["fps"]?.DeepClone();

                payload["v"] = 2;
                payload["agent_version"] = Program.Version;
                payload["collected_at"] = now.ToString("O");
                payload["game"] = game;
                payload["network"] = net.ToJson(PidName);
                var gm = gameMode.ToJson();
                gm["boost"] = boost.Active;
                gm["boost_since"] = boost.Since?.ToString("O");
                gm["boost_report"] = boost.Report?.DeepClone();
                payload["game_mode"] = gm;
                payload["presence"] = new JsonObject { ["idle_s"] = overlay.IdleSeconds };
                payload["rgb"] = rgb.ToJson();
                payload["features"] = new JsonObject
                {
                    ["presentmon"] = frames.PresentMonStatus,
                    ["remote_actions"] = _cfg.AllowRemoteActions,
                    ["driver_updates"] = _cfg.AllowDriverUpdates,
                    ["auto_update"] = _cfg.AutoUpdate,
                    ["overlay_clients"] = overlay.Clients,
                };

                EvaluateAlerts(hw, net, frames, collector, now);

                // ---------------- overlay local (avant l'envoi : aucune dépendance réseau)
                if (overlay.Clients > 0)
                    overlay.Broadcast(new JsonObject { ["type"] = "stats", ["summary"] = summary.DeepClone(), ["game"] = game?.DeepClone(), ["boost"] = boost.Active,
                                                       ["presentmon"] = frames.PresentMonStatus, ["agent_version"] = Program.Version });

                // ---------------- envoi
                await api.Ingest(payload, ct);
                if (failures > 0) _log.LogInformation("Connexion rétablie.");
                failures = 0;
                await FlushLogs(api, ct);

                // ---------------- événements en attente
                for (int i = 0; i < 5 && _events.TryDequeue(out var ev); i++)
                {
                    try { await api.Report("event", ev, ct); }
                    catch (ApiException ex) when (ex.Status < 500) { _log.LogWarning("Événement refusé : {M}", ex.Message); }
                    catch { _events.Requeue(ev); break; }
                }

                // ---------------- synchronisation : politique + commandes
                if (now >= nextSync)
                {
                    nextSync = now.AddSeconds(5);   // les pings des potes arrivent en ~5 s
                    var sync = await api.Sync(syncSince, ct);
                    if (sync?["server_time"]?.GetValue<string>() is string st && DateTimeOffset.TryParse(st, out var stv)) syncSince = stv;
                    if (sync?["notify"] is JsonArray notes)
                        foreach (var n in notes.OfType<JsonObject>().Take(8))
                            overlay.Broadcast(n["type"]?.GetValue<string>() == "ping"
                                ? new JsonObject { ["type"] = "ping", ["title"] = n["title"]?.DeepClone(), ["body"] = n["body"]?.DeepClone(),
                                                   ["color"] = n["color"]?.DeepClone(), ["avatar"] = n["avatar"]?.DeepClone() }
                                : new JsonObject { ["type"] = "notify", ["title"] = n["title"]?.DeepClone(), ["body"] = n["body"]?.DeepClone() });
                    _policy = Policy.From(sync?["policy"]);
                    net.Targets = _policy.PingTargets;
                    // Les commandes reçues sont marquées « envoyées » côté serveur : on les garde en file
                    // même si une commande précédente (benchmark…) est encore en cours.
                    if (sync?["commands"] is JsonArray cmds)
                        foreach (var c in cmds.OfType<JsonObject>()) pendingCommands.Enqueue((JsonObject)c.DeepClone());
                    if (!pendingCommands.IsEmpty && Interlocked.Exchange(ref commandsBusy, 1) == 0)
                    {
                        _ = Task.Run(async () =>
                        {
                            try { while (pendingCommands.TryDequeue(out var c)) await HandleCommand(c, api, frames, gameMode, boost, inventory, overlay, () => collector.Last, ct); }
                            finally { Interlocked.Exchange(ref commandsBusy, 0); }
                        }, ct);
                    }
                }

                // ---------------- tâches lentes
                if (now >= nextSteam) { nextSteam = now.AddSeconds(60); inventory.CheckSteamDownloads(); }
                // Boost / mode jeu manuel : jamais plus de 4 h sans partie.
                if (gameMode.Active && gameMode.Manual && frames.Current is null && gameMode.Since < now.AddHours(-4)) gameMode.Exit();
                if (boost.Active && frames.Current is null && boost.Since < now.AddHours(-4)) boost.Stop();
                if (boost.Active && now >= nextBoostMaintain)
                {
                    nextBoostMaintain = now.AddSeconds(20);
                    boost.Maintain(frames.Current?.Game.Pid);   // applis lancées entre-temps
                }
                if (now >= nextDrivers && Interlocked.Exchange(ref driversBusy, 1) == 0)
                {
                    nextDrivers = now.AddHours(12);
                    _ = Task.Run(async () =>
                    {
                        try { await api.Report("driver_updates", new JsonObject { ["updates"] = DriverUpdater.Scan() }, ct); }
                        catch (Exception ex) { _log.LogDebug("Windows Update : {M}", ex.Message); }
                        finally { Interlocked.Exchange(ref driversBusy, 0); }
                    }, ct);
                }
                // Mise à jour automatique : toutes les 6 h, jamais pendant une partie ni un Boost.
                if (_cfg.AutoUpdate && now >= nextUpdate && frames.Current is null && !boost.Active && !gameMode.Active
                    && Interlocked.Exchange(ref updateBusy, 1) == 0)
                {
                    nextUpdate = now.AddHours(6);
                    _ = Task.Run(async () =>
                    {
                        try { await SelfUpdate(api, null, ct); }
                        catch (Exception ex) { _log.LogWarning("Mise à jour automatique : {M}", ex.Message); }
                        finally { Interlocked.Exchange(ref updateBusy, 0); }
                    }, ct);
                }
                if (now >= nextRescan) { nextRescan = now.AddHours(6); _ = Task.Run(inventory.ScanGames, ct); }
                if (now >= nextInventory)
                {
                    nextInventory = now.AddHours(6);
                    var inv = inventory.Build();
                    await api.Report("inventory", inv, ct);
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (ApiException ex) when (ex.InvalidToken)
            {
                _log.LogError("Token refusé (révoqué ou incorrect). Nouvel essai dans 5 min.");
                delay = TimeSpan.FromMinutes(5);
            }
            catch (ApiException ex) when (ex.RateLimited) { }
            catch (Exception ex)
            {
                failures++;
                delay = TimeSpan.FromSeconds(Math.Min(120, interval.TotalSeconds * Math.Pow(2, Math.Min(failures, 6))));
                _log.LogWarning("Erreur ({N}) : {M}", failures, ex.Message);
            }

            var spent = DateTime.UtcNow - now;
            var wait = delay - spent;
            if (wait > TimeSpan.Zero) { try { await Task.Delay(wait, ct); } catch (OperationCanceledException) { break; } }
        }

        // Arrêt propre : restauration + signal au serveur (évite une fausse alerte « injoignable »).
        frames.EndSession();
        gameMode.Exit();
        boost.Stop();
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await api.Report("event", new JsonObject { ["kind"] = "agent_stopping" }, cts.Token);
        }
        catch { }
    }

    private void EvaluateAlerts(HardwareSnapshot hw, NetworkMonitor net, FrameMonitor frames, Collector collector, DateTime now)
    {
        var p = _policy;
        if (_cpuHot.Update(hw.CpuTemp >= p.AlertCpuTemp, now))
            _events.Raise("temp_critical", "critical", $"CPU à {hw.CpuTemp:F0} °C", $"Le processeur dépasse {p.AlertCpuTemp:F0} °C depuis 20 s. Vérifie le refroidissement.");
        if (_gpuHot.Update(hw.GpuTemp >= p.AlertGpuTemp, now))
            _events.Raise("temp_critical", "critical", $"GPU à {hw.GpuTemp:F0} °C", $"La carte graphique dépasse {p.AlertGpuTemp:F0} °C depuis 20 s.");
        if (_ssdHot.Update(hw.SsdTemp >= p.AlertSsdTemp, now))
            _events.Raise("temp_critical", "warning", $"SSD à {hw.SsdTemp:F0} °C", "Le SSD chauffe : il peut ralentir pour se protéger (dissipateur NVMe conseillé).");

        var game = frames.Current;
        bool throttling = game is not null && (hw.CpuThrottle != ThrottleReason.None || hw.GpuThrottle != ThrottleReason.None);
        if (_throttle.Update(throttling, now))
        {
            var who = hw.GpuThrottle != ThrottleReason.None ? $"GPU ({Throttling.Describe(hw.GpuThrottle)})" : $"CPU ({Throttling.Describe(hw.CpuThrottle)})";
            _events.Raise("throttling", "warning", $"Baisse de fréquence en jeu : {who}",
                $"Pendant {game!.Game.Name}, le {who} réduit sa fréquence depuis plus d'une minute : les performances sont bridées.");
        }

        var gs = net.GameStats is { LossPct: < 100 } ? net.GameStats : net.InternetStats;
        bool netBad = game is not null && gs is not null && gs.IsBad(p.AlertPingMs, p.AlertLossPct);
        if (_netBad.Update(netBad, now))
        {
            var hogs = net.LastTop.Where(x => x.Pid != game!.Game.Pid && x.Rx + x.Tx > 300_000).Take(3)
                .Select(x => collector.LastProcesses.FirstOrDefault(pp => pp.Pid == x.Pid).Name ?? $"pid {x.Pid}").ToList();
            var extra = hogs.Count > 0 ? $" En arrière-plan : {string.Join(", ", hogs)} utilise(nt) la bande passante." : "";
            _events.Raise("network_degraded", "warning", "Connexion dégradée en jeu",
                $"Ping {gs!.AvgMs:F0} ms, gigue {gs.JitterMs:F0} ms, perte {gs.LossPct:F0} %. {net.Diagnosis?.Message}{extra}");
        }

        if (game is not null)
        {
            var hog = net.LastTop.FirstOrDefault(x => x.Pid != game.Game.Pid && x.Rx + x.Tx > 1_000_000);
            if (_hog.Update(hog.Pid != 0, now))
            {
                var name = collector.LastProcesses.FirstOrDefault(pp => pp.Pid == hog.Pid).Name ?? $"pid {hog.Pid}";
                _events.Raise("bandwidth_hog", "info", $"{name} consomme la connexion pendant que tu joues",
                    $"{name} utilise {(hog.Rx + hog.Tx) / 1e6:F1} Mo/s en arrière-plan (mise à jour, synchronisation…).");
            }
        }
        else _hog.Update(false, now);

        // Espace disque système (au plus une fois par jour).
        if (_state.LastDiskSpaceAlertUtc is null || now - _state.LastDiskSpaceAlertUtc > TimeSpan.FromDays(1))
        {
            try
            {
                var sys = new DriveInfo(Path.GetPathRoot(Environment.SystemDirectory)!);
                if (sys.TotalSize > 0 && sys.AvailableFreeSpace < sys.TotalSize * 0.08)
                {
                    _state.LastDiskSpaceAlertUtc = now;
                    _state.Save();
                    _events.Raise("disk_space", "warning", $"Disque {sys.Name} presque plein",
                        $"Il reste {sys.AvailableFreeSpace / 1e9:F0} Go. Consulte les suggestions de jeux à désinstaller dans le panneau.");
                }
            }
            catch { }
        }
    }

    /// <summary>
    /// Vérifie la dernière Release et l'installe si elle est plus récente. Renvoie l'état « à jour »,
    /// ou null si la mise à jour est lancée (le résultat de la commande est alors déjà envoyé).
    /// </summary>
    private readonly SemaphoreSlim _updateLock = new(1, 1);

    /// <summary>Envoie au site les messages de l'agent en attente (journal en direct).</summary>
    private static async Task FlushLogs(SupabaseApi api, CancellationToken ct)
    {
        var lines = RemoteLogSink.Instance.Drain(50);
        if (lines.Count == 0) return;
        try { await api.Log(lines, ct); }
        catch (ApiException ex) when (ex.Status is >= 400 and < 500 && !ex.RateLimited) { /* fonction absente (base pas à jour) : on abandonne ces lignes */ }
        catch { RemoteLogSink.Instance.Requeue(lines); }
    }

    private async Task<JsonObject?> SelfUpdate(SupabaseApi api, long? commandId, CancellationToken ct)
    {
        if (!await _updateLock.WaitAsync(0, ct)) throw new InvalidOperationException("Une mise à jour est déjà en cours.");
        try { return await SelfUpdateCore(api, commandId, ct); }
        finally { _updateLock.Release(); }
    }

    private async Task<JsonObject?> SelfUpdateCore(SupabaseApi api, long? commandId, CancellationToken ct)
    {
        var current = Updater.Current;
        var latest = await Updater.Latest(ct);
        if (latest is null || !AgentVersion.IsNewer(latest.Version, current))
            return new JsonObject { ["up_to_date"] = true, ["version"] = Program.Version, ["latest"] = latest?.Version.ToString(3) };

        _log.LogInformation("Mise à jour {From} → {To} : téléchargement…", Program.Version, latest.Version.ToString(3));
        var file = await Updater.Download(latest, ct);
        var info = new JsonObject { ["from"] = Program.Version, ["to"] = latest.Version.ToString(3), ["restarting"] = true };
        if (commandId is long cid)
        {
            try { await api.Report("command_result", new JsonObject { ["id"] = cid, ["ok"] = true, ["result"] = info.DeepClone() }, ct); }
            catch (Exception ex) { _log.LogWarning("Résultat de commande : {M}", ex.Message); }
        }
        _log.LogInformation("Empreinte SHA-256 vérifiée : installation de la v{To} et redémarrage du service…", latest.Version.ToString(3));
        await FlushLogs(api, ct);
        Updater.Apply(file);   // la nouvelle version arrête ce service puis prend le relais
        return null;
    }

    private async Task HandleCommand(JsonObject c, SupabaseApi api, FrameMonitor frames, GameMode gameMode, BoostEngine boost,
                                     Inventory inventory, OverlayBroadcaster overlay, Func<HardwareSnapshot> sensors, CancellationToken ct)
    {
        long id = c["id"]?.GetValue<long>() ?? 0;
        var kind = c["kind"]?.GetValue<string>() ?? "";
        var result = new JsonObject { ["id"] = id };
        string? refusal = kind switch
        {
            "driver_scan" => null,
            "health_check" => null,   // lecture seule + benchmark : demandé par le propriétaire pour son certificat
            "driver_install" when !_cfg.AllowDriverUpdates => "Installation de pilotes à distance désactivée sur ce PC (PcMonitorAgent.exe setup … --allow-drivers).",
            "driver_install" => null,
            "agent_update" when !_cfg.AutoUpdate => "Mises à jour désactivées sur ce PC (réinstaller sans --no-auto-update).",
            "agent_update" => null,
            _ when !_cfg.AllowRemoteActions => "Actions à distance désactivées sur ce PC (PcMonitorAgent.exe setup … --allow-remote).",
            _ => null,
        };
        if (refusal is not null)
        {
            result["ok"] = false; result["status"] = "rejected";
            result["result"] = new JsonObject { ["error"] = refusal };
            await api.Report("command_result", result, ct);
            return;
        }
        _log.LogInformation("Commande reçue : {Kind}", kind);
        try
        {
            JsonObject? r;
            switch (kind)
            {
                case "run_benchmark":
                    if (frames.Current is not null) throw new InvalidOperationException("Une partie est en cours : benchmark reporté.");
                    r = await Task.Run(() => BenchmarkRunner.Run(ct), ct);
                    if (c["args"]?["challenge_id"] is JsonNode ch) r["challenge_id"] = ch.DeepClone();
                    await api.Report("benchmark", r, ct);
                    break;
                case "net_speedtest":
                    r = await BenchmarkRunner.SpeedTest(ct);
                    await api.Report("benchmark", r, ct);
                    break;
                case "game_mode_on":
                    gameMode.Enter(_policy, frames.Current?.Game.Pid, manual: true);
                    r = gameMode.ToJson();
                    break;
                case "boost_on":
                    await Task.Run(() => boost.Start(_policy, frames.Current?.Game.Pid), ct);
                    r = boost.ToJson();
                    break;
                case "boost_off":
                    boost.Stop();
                    r = boost.ToJson();
                    break;
                case "driver_scan":
                    var found = await Task.Run(DriverUpdater.Scan, ct);
                    await api.Report("driver_updates", new JsonObject { ["updates"] = found.DeepClone() }, ct);
                    r = new JsonObject { ["available"] = found.Count };
                    break;
                case "driver_install":
                    if (frames.Current is not null) throw new InvalidOperationException("Une partie est en cours : installation reportée (relance-la après la partie).");
                    var ids = (c["args"]?["update_ids"] as JsonArray)?.Select(x => x?.GetValue<string>() ?? "")
                              .Where(x => Guid.TryParse(x, out _)).Take(10).ToList() ?? new();
                    if (ids.Count == 0) throw new ArgumentException("Aucune mise à jour valide");
                    r = await Task.Run(() => DriverUpdater.Install(ids), ct);
                    var okInstall = r["ok"]?.GetValue<bool>() == true;
                    var reboot = r["reboot_required"]?.GetValue<bool>() == true;
                    _events.Raise("driver_update", okInstall ? "info" : "warning",
                        okInstall ? "Pilote(s) installé(s)" : "Échec de l'installation de pilote",
                        string.Join(", ", (r["installed"] as JsonArray ?? new()).Select(x => x?["title"]?.GetValue<string>())) + (reboot ? " — redémarrage nécessaire." : ""));
                    try { await api.Report("driver_updates", new JsonObject { ["updates"] = DriverUpdater.Scan() }, ct); } catch { }
                    if (!okInstall) throw new InvalidOperationException("Windows Update a signalé un échec.");
                    break;
                case "health_check":
                    if (frames.Current is not null) throw new InvalidOperationException("Une partie est en cours : bilan reporté (relance-le après la partie).");
                    try { await api.Report("inventory", inventory.Build(), ct); } catch (Exception ex) { _log.LogWarning("Inventaire : {M}", ex.Message); }
                    var health = await Task.Run(() => HealthCheck.Run(sensors, ct), ct);
                    await api.Health(health, ct);
                    r = new JsonObject { ["ok"] = true, ["benchmark"] = health["benchmark"]?.DeepClone() };
                    break;
                case "agent_update":
                    if (frames.Current is not null) throw new InvalidOperationException("Une partie est en cours : mise à jour reportée (relance-la après la partie).");
                    r = await SelfUpdate(api, id, ct);
                    if (r is null) return;   // résultat déjà envoyé, le service redémarre
                    break;
                case "game_mode_off":
                    gameMode.Exit();
                    r = gameMode.ToJson();
                    break;
                case "rescan":
                    inventory.ScanGames();
                    await api.Report("inventory", inventory.Build(), ct);
                    r = new JsonObject { ["games"] = inventory.Games.Count };
                    break;
                case "steam_install":
                    var appid = c["args"]?["appid"]?.GetValue<long>() ?? 0;
                    if (appid is < 1 or > 100_000_000) throw new ArgumentException("appid invalide");
                    if (overlay.Clients == 0) throw new InvalidOperationException("Aucune session utilisateur ouverte (l'overlay doit tourner pour ouvrir Steam).");
                    overlay.Broadcast(new JsonObject { ["type"] = "steam_install", ["appid"] = appid });
                    r = new JsonObject { ["sent"] = true, ["note"] = "Steam affiche une confirmation sur le PC." };
                    break;
                default:
                    throw new InvalidOperationException("Commande inconnue");
            }
            result["ok"] = true; result["result"] = r;
        }
        catch (Exception ex)
        {
            result["ok"] = false; result["result"] = new JsonObject { ["error"] = Collector.Trunc(ex.Message, 300) };
        }
        try { await api.Report("command_result", result, ct); } catch (Exception ex) { _log.LogWarning("Résultat de commande : {M}", ex.Message); }
    }
}
