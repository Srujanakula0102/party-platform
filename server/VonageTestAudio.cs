using System.Buffers.Binary;
using System.Security.Cryptography;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Caching.Memory;

namespace PartyPlatform;

internal sealed class VonageTestAudio : IDisposable
{
    internal const string Route = "/api/voice-test-audio";
    internal const int Limit = 10 * 1024 * 1024;
    private readonly MemoryCache recordings = new(new MemoryCacheOptions { SizeLimit = 3L * Limit });

    internal string? Store(byte[] data, string mediaType)
    {
        var token = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        recordings.Set(token, new Recording(data, mediaType), new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5), Size = data.Length,
        });
        return recordings.TryGetValue(token, out _) ? token : null;
    }

    internal IResult Read(string token, HttpContext http)
    {
        if (token.Length != 43 || !recordings.TryGetValue<Recording>(token, out var recording) || recording is null)
            return Results.NotFound();
        http.Response.Headers.CacheControl = "private, no-store";
        http.Response.Headers.XContentTypeOptions = "nosniff";
        return Results.File(recording.Data, recording.MediaType, enableRangeProcessing: true);
    }

    internal static string? MediaType(ReadOnlySpan<byte> data)
    {
        if (data.Length < 12) return null;
        if (data.StartsWith("ID3"u8) || (data[0] == 0xff && (data[1] & 0xe0) == 0xe0 &&
            (data[1] & 0x18) != 0x08 && (data[1] & 0x06) != 0)) return "audio/mpeg";
        if (!data.StartsWith("RIFF"u8) || !data[8..].StartsWith("WAVE"u8)) return null;

        // WAV files may place metadata chunks before the format chunk.
        for (var offset = 12; offset <= data.Length - 8;)
        {
            var chunk = data[offset..];
            var size = BinaryPrimitives.ReadUInt32LittleEndian(chunk[4..]);
            if (size > chunk.Length - 8) return null;
            if (chunk.StartsWith("fmt "u8))
                return size >= 16 && BinaryPrimitives.ReadUInt16LittleEndian(chunk[8..]) == 1 &&
                    BinaryPrimitives.ReadUInt16LittleEndian(chunk[22..]) == 16 ? "audio/wav" : null;
            offset += 8 + (int)size + (int)(size % 2);
        }
        return null;
    }

    public void Dispose() => recordings.Dispose();

    private sealed record Recording(byte[] Data, string MediaType);
}
