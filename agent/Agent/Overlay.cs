using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json.Nodes;

namespace PcMonitorAgent;

/// <summary>
/// Côté service : diffuse les mesures en local (named pipe) à l'overlay de la session
/// utilisateur. Le pipe est en sortie seule (Out) : un client ne peut rien envoyer au service.
/// </summary>
public sealed class OverlayBroadcaster : IDisposable
{
    public const string PipeName = "PcMonitorAgent.Overlay.v2";
    private readonly ILogger _log;
    private readonly List<NamedPipeServerStream> _clients = new();
    private readonly object _lock = new();
    private readonly CancellationTokenSource _cts = new();

    public const string PresencePipe = "PcMonitorAgent.Presence.v2";
    private long _idleSeconds = -1;
    private DateTime _presenceAt;

    public int Clients { get { lock (_lock) return _clients.Count; } }

    /// <summary>Inactivité clavier/souris de l'utilisateur (secondes), null si inconnue.</summary>
    public long? IdleSeconds => DateTime.UtcNow - _presenceAt < TimeSpan.FromSeconds(30) && _idleSeconds >= 0 ? _idleSeconds : null;

    private int _fgPid;
    private bool _fgFullscreen;
    /// <summary>Processus de la fenêtre au premier plan et si elle couvre tout l'écran (vu par l'overlay).</summary>
    public (int? Pid, bool Fullscreen) Foreground =>
        DateTime.UtcNow - _presenceAt < TimeSpan.FromSeconds(15) && _fgPid > 0 ? (_fgPid, _fgFullscreen) : (null, false);

    public OverlayBroadcaster(ILogger log) => _log = log;

    public void Start()
    {
        _ = Task.Run(AcceptLoop);
        _ = Task.Run(PresenceLoop);
    }

    /// <summary>L'overlay (session utilisateur) envoie seulement un entier : les secondes d'inactivité.</summary>
    private async Task PresenceLoop()
    {
        while (!_cts.IsCancellationRequested)
        {
            try
            {
                using var p = NamedPipeServerStreamAcl.Create(PresencePipe, PipeDirection.In, 1, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous, 1024, 0, Security());
                await p.WaitForConnectionAsync(_cts.Token);
                using var reader = new StreamReader(p, Encoding.UTF8);
                while (!_cts.IsCancellationRequested)
                {
                    var line = await reader.ReadLineAsync(_cts.Token);
                    if (line is null) break;
                    // Format : « inactivité;pid au premier plan;plein écran(0/1) » — uniquement des entiers.
                    if (line.Length > 40) continue;
                    var parts = line.Split(';');
                    if (long.TryParse(parts[0], out var idle) && idle is >= 0 and < 100_000_000)
                    {
                        _idleSeconds = idle;
                        _fgPid = parts.Length > 1 && int.TryParse(parts[1], out var fp) && fp > 4 ? fp : 0;
                        _fgFullscreen = parts.Length > 2 && parts[2] == "1";
                        _presenceAt = DateTime.UtcNow;
                    }
                }
            }
            catch (OperationCanceledException) { break; }
            catch (Exception ex)
            {
                _log.LogDebug("Pipe présence : {M}", ex.Message);
                try { await Task.Delay(2000, _cts.Token); } catch { break; }
            }
        }
    }

    private static PipeSecurity Security()
    {
        var s = new PipeSecurity();
        s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        s.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.InteractiveSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));
        return s;
    }

    private async Task AcceptLoop()
    {
        while (!_cts.IsCancellationRequested)
        {
            NamedPipeServerStream? p = null;
            try
            {
                p = NamedPipeServerStreamAcl.Create(PipeName, PipeDirection.Out, 4, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous, 0, 64 * 1024, Security());
                await p.WaitForConnectionAsync(_cts.Token);
                lock (_lock) _clients.Add(p);
            }
            catch (OperationCanceledException) { p?.Dispose(); break; }
            catch (Exception ex)
            {
                p?.Dispose();
                _log.LogDebug("Pipe overlay : {M}", ex.Message);
                try { await Task.Delay(2000, _cts.Token); } catch { break; }
            }
        }
    }

    /// <summary>Envoie un message JSON (une ligne) à tous les overlays connectés.</summary>
    public void Broadcast(JsonObject msg)
    {
        var bytes = Encoding.UTF8.GetBytes(msg.ToJsonString() + "\n");
        lock (_lock)
        {
            for (int i = _clients.Count - 1; i >= 0; i--)
            {
                try { _clients[i].Write(bytes); _clients[i].Flush(); }
                catch { _clients[i].Dispose(); _clients.RemoveAt(i); }
            }
        }
    }

    public void Dispose()
    {
        _cts.Cancel();
        lock (_lock) { foreach (var c in _clients) c.Dispose(); _clients.Clear(); }
    }
}
