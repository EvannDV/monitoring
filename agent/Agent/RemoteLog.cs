using System.Collections.Concurrent;
using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>
/// Copie les messages de l'agent (Information et plus) dans une file envoyée au site toutes les ~2 s :
/// c'est le « journal en direct » de la fiche du PC. File bornée : si le PC est hors ligne, les plus
/// anciens messages sont abandonnés plutôt que de remplir la mémoire.
/// </summary>
public sealed class RemoteLogSink : ILoggerProvider
{
    public static readonly RemoteLogSink Instance = new();
    private const int MaxQueued = 400;
    private readonly ConcurrentQueue<JsonObject> _queue = new();

    public ILogger CreateLogger(string category) => new Logger(this, category);
    public void Dispose() { }

    public void Add(string level, string message)
    {
        message = new string(message.Select(ch => char.IsControl(ch) ? ' ' : ch).ToArray()).Trim();
        if (message.Length == 0) return;
        if (message.Length > 400) message = message[..400];
        _queue.Enqueue(new JsonObject { ["at"] = DateTimeOffset.UtcNow.ToString("O"), ["level"] = level, ["msg"] = message });
        while (_queue.Count > MaxQueued && _queue.TryDequeue(out _)) { }
    }

    public List<JsonObject> Drain(int max)
    {
        var list = new List<JsonObject>();
        while (list.Count < max && _queue.TryDequeue(out var l)) list.Add(l);
        return list;
    }

    /// <summary>Remet des lignes non envoyées en tête de file (en gardant l'ordre).</summary>
    public void Requeue(List<JsonObject> lines)
    {
        var rest = new List<JsonObject>();
        while (_queue.TryDequeue(out var l)) rest.Add(l);
        foreach (var l in lines.Concat(rest).TakeLast(MaxQueued)) _queue.Enqueue(l);
    }

    private sealed class Logger(RemoteLogSink sink, string category) : ILogger
    {
        // Nos messages (Information et plus) ; pour les bibliothèques, seulement les avertissements et erreurs.
        private readonly bool _ours = category.StartsWith("PcMonitorAgent", StringComparison.Ordinal);

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => level >= (_ours ? LogLevel.Information : LogLevel.Warning) && level != LogLevel.None;

        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? ex, Func<TState, Exception?, string> formatter)
        {
            if (!IsEnabled(level)) return;
            var msg = formatter(state, ex);
            if (ex is not null && !msg.Contains(ex.Message)) msg += " — " + ex.Message;
            sink.Add(level >= LogLevel.Error ? "error" : level == LogLevel.Warning ? "warn" : "info", msg);
        }
    }
}
