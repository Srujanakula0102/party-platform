using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

public sealed class PartyBranding
{
    public int Id { get; set; }
    public string? PartyName { get; set; }
    public byte[]? Logo { get; set; }
    public string? LogoMediaType { get; set; }
    public string? ThemeColor { get; set; }
    public string? SchemeHeadingMode { get; set; }
    public Guid Revision { get; set; }
}

internal static class BrandingApi
{
    internal const int SettingsId = 1;
    internal const string DefaultThemeColor = "#591b57";
    private const int LogoLimit = 1024 * 1024;
    private const string ImageError = "Choose a PNG, JPEG, or WebP image up to 1 MB.";

    internal static void MapPublic(WebApplication app)
    {
        app.MapGet("/api/branding", Read);
        app.MapGet("/api/branding/logo", ReadLogo);
    }

    internal static void MapAdmin(RouteGroupBuilder admin) => admin.MapPost("/branding", Save);

    private static async Task<IResult> Read(PlatformDb db, CancellationToken cancellation)
    {
        var branding = await db.PartyBranding.Where(x => x.Id == SettingsId)
            .Select(x => new { x.PartyName, x.LogoMediaType, x.ThemeColor, x.SchemeHeadingMode, x.Revision }).SingleAsync(cancellation);
        return Metadata(branding.PartyName, branding.LogoMediaType, branding.ThemeColor, branding.SchemeHeadingMode, branding.Revision);
    }

    private static async Task<IResult> ReadLogo(PlatformDb db, HttpContext http, CancellationToken cancellation)
    {
        var branding = await db.PartyBranding.Where(x => x.Id == SettingsId)
            .Select(x => new { x.Logo, x.LogoMediaType }).SingleAsync(cancellation);
        if (branding.Logo is null || branding.LogoMediaType is null) return Results.NotFound();
        http.Response.Headers.XContentTypeOptions = "nosniff";
        return Results.File(branding.Logo, branding.LogoMediaType);
    }

    private static async Task<IResult> Save(HttpContext http, PlatformDb db, TimeProvider clock, CancellationToken cancellation)
    {
        const int requestLimit = LogoLimit + 16 * 1024;
        if (!http.Request.HasFormContentType) return Bad("Submit the party name and optional logo as a form.");
        if (http.Request.ContentLength > requestLimit) return Bad(ImageError);
        if (http.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size)
            size.MaxRequestBodySize = requestLimit;

        IFormCollection form;
        try { form = await http.Request.ReadFormAsync(cancellation); }
        catch (InvalidDataException) { return Bad(ImageError); }
        catch (BadHttpRequestException) { return Bad(ImageError); }

        var name = form.TryGetValue("partyName", out var submittedName) ? submittedName.ToString().Trim() : null;
        var removeName = form["removePartyName"].ToString() == "true";
        if (name is not null && (removeName || name.Length is < 1 or > 120 || name.Any(char.IsControl)))
            return Bad("Enter a party name of 1–120 characters or choose to remove it.");
        var themeColor = form.TryGetValue("themeColor", out var submittedColor) ? submittedColor.ToString().Trim() : null;
        if (themeColor is not null && (submittedColor.Count != 1 || !IsThemeColor(themeColor)))
            return Bad("Choose a theme color in #RRGGBB format.");
        var schemeHeadingMode = form.TryGetValue("schemeHeadingMode", out var submittedMode) ? submittedMode.ToString() : null;
        if (schemeHeadingMode is not null && (submittedMode.Count != 1 || schemeHeadingMode is not ("General" or "Required")))
            return Bad("Choose General or Required for the scheme heading.");
        if (!Guid.TryParse(form["revision"].ToString(), out var revision)) return Bad("Reload the branding settings before saving.");
        var remove = form["removeLogo"].ToString() == "true";
        var file = form.Files.GetFile("logo");
        if (form.Files.Count != (file is null ? 0 : 1) || (remove && file is not null)) return Bad(ImageError);

        byte[]? logo = null;
        string? mediaType = null;
        if (file is not null)
        {
            if (file.Length is < 12 or > LogoLimit) return Bad(ImageError);
            logo = new byte[(int)file.Length];
            await using var stream = file.OpenReadStream();
            await stream.ReadExactlyAsync(logo, cancellation);
            mediaType = LogoType(logo);
            if (mediaType is null) return Bad(ImageError);
        }

        var branding = await db.PartyBranding.SingleAsync(x => x.Id == SettingsId, cancellation);
        if (branding.Revision != revision) return Changed();
        if (removeName || name is not null) branding.PartyName = name;
        if (themeColor is not null) branding.ThemeColor = themeColor.ToLowerInvariant();
        if (schemeHeadingMode is not null) branding.SchemeHeadingMode = schemeHeadingMode;
        if (remove || logo is not null)
        {
            branding.Logo = logo;
            branding.LogoMediaType = mediaType;
        }
        branding.Revision = Guid.NewGuid();
        AuthApi.Audit(db, AuthApi.User(http).Account.Id, "PartyBrandingUpdated", SettingsId.ToString(), clock.GetUtcNow());
        try { await db.SaveChangesAsync(cancellation); }
        catch (DbUpdateConcurrencyException) { return Changed(); }
        return Metadata(branding.PartyName, branding.LogoMediaType, branding.ThemeColor, branding.SchemeHeadingMode, branding.Revision);
    }

    private static string? LogoType(ReadOnlySpan<byte> data)
    {
        if (data[..8].SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) && data[12..].StartsWith("IHDR"u8)) return "image/png";
        if (data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff && data[^2] == 0xff && data[^1] == 0xd9) return "image/jpeg";
        if (data[..4].SequenceEqual("RIFF"u8) && data[8..].StartsWith("WEBP"u8) &&
            (data[12..].StartsWith("VP8 "u8) || data[12..].StartsWith("VP8L"u8) || data[12..].StartsWith("VP8X"u8))) return "image/webp";
        return null;
    }

    private static bool IsThemeColor(string color) =>
        color.Length == 7 && color[0] == '#' && color.Skip(1).All(char.IsAsciiHexDigit);

    internal static string EffectiveThemeColor(string? color) =>
        color is not null && IsThemeColor(color) ? color : DefaultThemeColor;

    private static IResult Metadata(string? partyName, string? logoType, string? themeColor, string? schemeHeadingMode,
        Guid revision) => Results.Ok(new
    {
        partyName, logoUrl = logoType is null ? null : $"/api/branding/logo?v={revision:N}",
        themeColor = EffectiveThemeColor(themeColor), schemeHeadingMode = schemeHeadingMode ?? "General", revision
    });

    private static IResult Bad(string message) => Results.BadRequest(new { message });
    private static IResult Changed() => Results.Conflict(new { message = "Another administrator changed the branding. Reload the settings and try again." });
}
