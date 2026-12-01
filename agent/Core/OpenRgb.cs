using System.Buffers.Binary;
using System.Text;

namespace PcMonitor.Core;

/// <summary>
/// Client minimal du protocole réseau OpenRGB (SDK Server, port 6742), version 0.
/// Référence : https://gitlab.com/CalcProgrammer1/OpenRGB/-/wikis/OpenRGB-SDK-Documentation
/// </summary>
public static class OpenRgbProtocol
{
    public const uint RequestControllerCount = 0;
    public const uint RequestControllerData = 1;
    public const uint SetClientName = 50;
    public const uint UpdateLeds = 1050;
    public const uint SetCustomMode = 1100;

    public static byte[] Packet(uint deviceIndex, uint packetId, ReadOnlySpan<byte> data)
    {
        var buf = new byte[16 + data.Length];
        "ORGB"u8.CopyTo(buf);
        BinaryPrimitives.WriteUInt32LittleEndian(buf.AsSpan(4), deviceIndex);
        BinaryPrimitives.WriteUInt32LittleEndian(buf.AsSpan(8), packetId);
        BinaryPrimitives.WriteUInt32LittleEndian(buf.AsSpan(12), (uint)data.Length);
        data.CopyTo(buf.AsSpan(16));
        return buf;
    }

    public static (uint device, uint id, uint size) ParseHeader(ReadOnlySpan<byte> h)
    {
        if (h.Length < 16 || !h[..4].SequenceEqual("ORGB"u8)) throw new InvalidDataException("En-tête OpenRGB invalide");
        return (BinaryPrimitives.ReadUInt32LittleEndian(h[4..]),
                BinaryPrimitives.ReadUInt32LittleEndian(h[8..]),
                BinaryPrimitives.ReadUInt32LittleEndian(h[12..]));
    }

    /// <summary>Corps de UPDATELEDS : toutes les LED d'un contrôleur dans la même couleur.</summary>
    public static byte[] UpdateLedsBody(int ledCount, byte r, byte g, byte b)
    {
        int size = 4 + 2 + 4 * ledCount;
        var buf = new byte[size];
        BinaryPrimitives.WriteUInt32LittleEndian(buf, (uint)size);
        BinaryPrimitives.WriteUInt16LittleEndian(buf.AsSpan(4), (ushort)ledCount);
        for (int i = 0; i < ledCount; i++)
        {
            int o = 6 + 4 * i;
            buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = 0;
        }
        return buf;
    }

    public sealed record ControllerInfo(string Name, int LedCount);

    /// <summary>Décode les données d'un contrôleur (protocole 0) pour en extraire le nom et le nombre de LED.</summary>
    public static ControllerInfo ParseControllerData(ReadOnlySpan<byte> d)
    {
        int o = 0;
        uint U32(ReadOnlySpan<byte> s) { var v = BinaryPrimitives.ReadUInt32LittleEndian(s[o..]); o += 4; return v; }
        ushort U16(ReadOnlySpan<byte> s) { var v = BinaryPrimitives.ReadUInt16LittleEndian(s[o..]); o += 2; return v; }
        string Str(ReadOnlySpan<byte> s)
        {
            int len = U16(s);
            var str = len > 0 ? Encoding.UTF8.GetString(s.Slice(o, len)).TrimEnd('\0') : "";
            o += len;
            return str;
        }

        U32(d);              // taille totale
        U32(d);              // type
        var name = Str(d);
        Str(d); Str(d); Str(d); Str(d);   // description, version, serial, location
        int modes = U16(d);
        U32(d);              // mode actif
        for (int m = 0; m < modes; m++)
        {
            Str(d);          // nom du mode
            o += 4 * 9;      // value, flags, speed_min, speed_max, colors_min, colors_max, speed, direction, color_mode
            int c = U16(d);
            o += 4 * c;
        }
        int zones = U16(d);
        for (int z = 0; z < zones; z++)
        {
            Str(d);
            o += 4 * 4;      // type, leds_min, leds_max, leds_count
            int matrixLen = U16(d);
            o += matrixLen;  // hauteur + largeur + données
        }
        int leds = U16(d);
        return new ControllerInfo(name, leds);
    }
}

public static class ColorMath
{
    public static (byte r, byte g, byte b) ParseHex(string hex)
    {
        hex = hex.TrimStart('#');
        if (hex.Length != 6) return (255, 255, 255);
        return (Convert.ToByte(hex[..2], 16), Convert.ToByte(hex[2..4], 16), Convert.ToByte(hex[4..], 16));
    }

    /// <summary>Dégradé linéaire entre deux couleurs selon la température.</summary>
    public static (byte r, byte g, byte b) ForTemperature(double temp, double cool, double hot, string coolHex, string hotHex)
    {
        var (r1, g1, b1) = ParseHex(coolHex);
        var (r2, g2, b2) = ParseHex(hotHex);
        double t = hot <= cool ? 1 : Math.Clamp((temp - cool) / (hot - cool), 0, 1);
        byte L(byte a, byte b) => (byte)Math.Round(a + (b - a) * t);
        return (L(r1, r2), L(g1, g2), L(b1, b2));
    }
}
