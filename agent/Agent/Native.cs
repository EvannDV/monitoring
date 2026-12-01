using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace PcMonitorAgent;

/// <summary>Compteur de performance Windows lu par son nom ANGLAIS (indépendant de la langue du système).</summary>
public sealed class PdhCounter : IDisposable
{
    private IntPtr _query, _counter;
    public bool Ok { get; }

    public PdhCounter(string englishPath)
    {
        if (PdhOpenQuery(null, IntPtr.Zero, out _query) != 0) return;
        if (PdhAddEnglishCounter(_query, englishPath, IntPtr.Zero, out _counter) != 0) { PdhCloseQuery(_query); _query = IntPtr.Zero; return; }
        PdhCollectQueryData(_query);
        Ok = true;
    }

    public double? Read()
    {
        if (!Ok) return null;
        if (PdhCollectQueryData(_query) != 0) return null;
        if (PdhGetFormattedCounterValue(_counter, 0x200 /* PDH_FMT_DOUBLE */, out _, out var v) != 0 || v.CStatus != 0) return null;
        return v.DoubleValue;
    }

    public void Dispose()
    {
        if (_query != IntPtr.Zero) PdhCloseQuery(_query);
        _query = IntPtr.Zero;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct PDH_FMT_COUNTERVALUE
    {
        [FieldOffset(0)] public uint CStatus;
        [FieldOffset(8)] public double DoubleValue;
    }

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)] private static extern int PdhOpenQuery(string? src, IntPtr user, out IntPtr query);
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)] private static extern int PdhAddEnglishCounter(IntPtr query, string path, IntPtr user, out IntPtr counter);
    [DllImport("pdh.dll")] private static extern int PdhCollectQueryData(IntPtr query);
    [DllImport("pdh.dll")] private static extern int PdhGetFormattedCounterValue(IntPtr counter, uint fmt, out uint type, out PDH_FMT_COUNTERVALUE value);
    [DllImport("pdh.dll")] private static extern int PdhCloseQuery(IntPtr query);
}

/// <summary>NVML (fourni avec le pilote NVIDIA) : raisons de baisse de fréquence du GPU.</summary>
public static class Nvml
{
    private static bool _init, _ok;
    private static IntPtr _dev;
    private delegate int InitFn();
    private delegate int HandleFn(uint idx, out IntPtr dev);
    private delegate int ReasonsFn(IntPtr dev, out ulong reasons);
    private static ReasonsFn? _reasons;

    public static ulong? ThrottleReasons()
    {
        if (!_init)
        {
            _init = true;
            try
            {
                var path = Path.Combine(Environment.SystemDirectory, "nvml.dll");
                if (NativeLibrary.TryLoad(path, out var lib) || NativeLibrary.TryLoad("nvml.dll", out lib))
                {
                    var init = Marshal.GetDelegateForFunctionPointer<InitFn>(NativeLibrary.GetExport(lib, "nvmlInit_v2"));
                    var handle = Marshal.GetDelegateForFunctionPointer<HandleFn>(NativeLibrary.GetExport(lib, "nvmlDeviceGetHandleByIndex_v2"));
                    var fn = NativeLibrary.TryGetExport(lib, "nvmlDeviceGetCurrentClocksEventReasons", out var p)
                        ? p : NativeLibrary.GetExport(lib, "nvmlDeviceGetCurrentClocksThrottleReasons");
                    _reasons = Marshal.GetDelegateForFunctionPointer<ReasonsFn>(fn);
                    _ok = init() == 0 && handle(0, out _dev) == 0;
                }
            }
            catch { _ok = false; }
        }
        if (!_ok || _reasons is null) return null;
        return _reasons(_dev, out var r) == 0 ? r : null;
    }
}

/// <summary>Informations Wi-Fi via l'API Native Wifi (wlanapi.dll).</summary>
public static class Wlan
{
    public sealed record WifiInfo(string? Ssid, int SignalPct, double RxMbps, double TxMbps, string Phy, int? Channel, string? Band);

    public static WifiInfo? Current()
    {
        IntPtr client = IntPtr.Zero, list = IntPtr.Zero;
        try
        {
            if (WlanOpenHandle(2, IntPtr.Zero, out _, out client) != 0) return null;
            if (WlanEnumInterfaces(client, IntPtr.Zero, out list) != 0) return null;
            int count = Marshal.ReadInt32(list);
            const int itemSize = 16 + 512 + 4;
            for (int i = 0; i < count; i++)
            {
                var item = list + 8 + i * itemSize;
                var guid = Marshal.PtrToStructure<Guid>(item);
                int state = Marshal.ReadInt32(item + 16 + 512);
                if (state != 1 /* connected */) continue;

                if (WlanQueryInterface(client, ref guid, 7 /* current_connection */, IntPtr.Zero, out _, out var data, out _) != 0) continue;
                try
                {
                    var attr = Marshal.PtrToStructure<WLAN_CONNECTION_ATTRIBUTES>(data);
                    var a = attr.assoc;
                    string? ssid = a.ssid.len > 0 && a.ssid.ssid is not null
                        ? Encoding.UTF8.GetString(a.ssid.ssid, 0, (int)Math.Min(a.ssid.len, 32u)) : null;
                    int? channel = null;
                    if (WlanQueryInterface(client, ref guid, 8 /* channel_number */, IntPtr.Zero, out _, out var ch, out _) == 0)
                    {
                        channel = Marshal.ReadInt32(ch);
                        WlanFreeMemory(ch);
                    }
                    string phy = a.phyType switch
                    {
                        7 => "Wi-Fi 4 (802.11n)", 8 => "Wi-Fi 5 (802.11ac)", 10 => "Wi-Fi 6 (802.11ax)", 11 => "Wi-Fi 7 (802.11be)",
                        4 => "802.11a", 5 => "802.11b", 6 => "802.11g", _ => "Wi-Fi",
                    };
                    string? band = channel switch
                    {
                        null => null,
                        <= 14 => "2,4 GHz",
                        >= 36 and <= 177 => "5 GHz",
                        _ => "6 GHz",
                    };
                    return new WifiInfo(ssid, (int)a.signalQuality, a.rxRate / 1000.0, a.txRate / 1000.0, phy, channel, band);
                }
                finally { WlanFreeMemory(data); }
            }
            return null;
        }
        catch { return null; }
        finally
        {
            if (list != IntPtr.Zero) WlanFreeMemory(list);
            if (client != IntPtr.Zero) WlanCloseHandle(client, IntPtr.Zero);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DOT11_SSID { public uint len; [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] ssid; }

    [StructLayout(LayoutKind.Sequential)]
    private struct WLAN_ASSOCIATION_ATTRIBUTES
    {
        public DOT11_SSID ssid;
        public int bssType;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 6)] public byte[] bssid;
        public int phyType;
        public uint phyIndex;
        public uint signalQuality;
        public uint rxRate;
        public uint txRate;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WLAN_SECURITY_ATTRIBUTES { public int enabled; public int oneX; public int auth; public int cipher; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WLAN_CONNECTION_ATTRIBUTES
    {
        public int isState;
        public int mode;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string profileName;
        public WLAN_ASSOCIATION_ATTRIBUTES assoc;
        public WLAN_SECURITY_ATTRIBUTES sec;
    }

    [DllImport("wlanapi.dll")] private static extern int WlanOpenHandle(uint ver, IntPtr reserved, out uint negotiated, out IntPtr handle);
    [DllImport("wlanapi.dll")] private static extern int WlanCloseHandle(IntPtr handle, IntPtr reserved);
    [DllImport("wlanapi.dll")] private static extern int WlanEnumInterfaces(IntPtr handle, IntPtr reserved, out IntPtr list);
    [DllImport("wlanapi.dll")] private static extern int WlanQueryInterface(IntPtr handle, ref Guid iface, int opcode, IntPtr reserved, out int size, out IntPtr data, out int type);
    [DllImport("wlanapi.dll")] private static extern void WlanFreeMemory(IntPtr p);
}

public static class ProcessUtil
{
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint PROCESS_SUSPEND_RESUME = 0x0800;

    /// <summary>Chemin complet de l'exécutable, y compris pour les processus protégés (anti-triche).</summary>
    public static string? ImagePath(int pid)
    {
        var h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            var sb = new StringBuilder(1024);
            int size = sb.Capacity;
            return QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : null;
        }
        finally { CloseHandle(h); }
    }

    public static bool Suspend(int pid) => SuspendResume(pid, true);
    public static bool Resume(int pid) => SuspendResume(pid, false);

    private static bool SuspendResume(int pid, bool suspend)
    {
        var h = OpenProcess(PROCESS_SUSPEND_RESUME, false, pid);
        if (h == IntPtr.Zero) return false;
        try { return (suspend ? NtSuspendProcess(h) : NtResumeProcess(h)) == 0; }
        finally { CloseHandle(h); }
    }

    public static string Run(string exe, string args, int timeoutMs = 15000)
    {
        var psi = new System.Diagnostics.ProcessStartInfo(exe, args)
        {
            UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true,
        };
        using var p = System.Diagnostics.Process.Start(psi) ?? throw new Win32Exception("Impossible de lancer " + exe);
        var output = p.StandardOutput.ReadToEnd();
        if (!p.WaitForExit(timeoutMs)) { try { p.Kill(); } catch { } }
        return output;
    }

    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);
    [DllImport("ntdll.dll")] private static extern int NtSuspendProcess(IntPtr h);
    [DllImport("ntdll.dll")] private static extern int NtResumeProcess(IntPtr h);
}

/// <summary>Vidage de la liste de mémoire « en veille » (comme ISLC / RAMMap).</summary>
public static class MemoryTools
{
    public static bool PurgeStandbyList()
    {
        try
        {
            if (!EnablePrivilege("SeProfileSingleProcessPrivilege")) return false;
            int cmd = 4; // MemoryPurgeStandbyList
            return NtSetSystemInformation(80 /* SystemMemoryListInformation */, ref cmd, sizeof(int)) == 0;
        }
        catch { return false; }
    }

    private static bool EnablePrivilege(string name)
    {
        if (!OpenProcessToken(System.Diagnostics.Process.GetCurrentProcess().Handle, 0x20 | 0x8, out var token)) return false;
        try
        {
            if (!LookupPrivilegeValue(null, name, out var luid)) return false;
            var tp = new TOKEN_PRIVILEGES { Count = 1, Luid = luid, Attributes = 2 /* SE_PRIVILEGE_ENABLED */ };
            return AdjustTokenPrivileges(token, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero) && Marshal.GetLastWin32Error() == 0;
        }
        finally { CloseHandle(token); }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct TOKEN_PRIVILEGES { public uint Count; public long Luid; public uint Attributes; }

    [DllImport("ntdll.dll")] private static extern int NtSetSystemInformation(int infoClass, ref int info, int length);
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool LookupPrivilegeValue(string? system, string name, out long luid);
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGES state, int len, IntPtr prev, IntPtr retLen);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
}
