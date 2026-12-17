using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using static PartyPlatform.ChiefDashboardApi;

namespace PartyPlatform;

internal sealed partial class VonageTrialCalls(HttpClient client, TimeProvider clock)
{
    private const string TrialCallerId = "12345678901";
    private const int SpeechLimit = 1500;
    private static readonly string JwtHeader = WebEncoders.Base64UrlEncode("{\"alg\":\"RS256\",\"typ\":\"JWT\"}"u8.ToArray());

    internal static bool IsEnabled(IHostEnvironment environment, IConfiguration config) =>
        environment.IsDevelopment() || (environment.IsStaging() &&
            bool.TryParse(config["Vonage:EnableStagingTestCalls"], out var enabled) && enabled);

    internal static void Register(WebApplicationBuilder builder)
    {
        if (!IsEnabled(builder.Environment, builder.Configuration)) return;
        builder.Services.AddHttpClient<VonageTrialCalls>(http =>
        {
            http.BaseAddress = new Uri("https://api.nexmo.com/");
            http.Timeout = TimeSpan.FromSeconds(15);
        }).ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });
        builder.Services.AddSingleton<VonageTestAudio>();

        builder.Services.AddSingleton(_ => new FixedWindowRateLimiter(new FixedWindowRateLimiterOptions
        {
            PermitLimit = 1, Window = TimeSpan.FromSeconds(20), QueueLimit = 0, AutoReplenishment = true,
        }));
    }

    internal static void Map(WebApplication app)
    {
        app.MapGet("/api/chief/calls/trial", GetSetup);
        if (!IsEnabled(app.Environment, app.Configuration)) return;
        app.MapPost("/api/chief/calls/trial", Send);
        app.MapPost("/api/chief/calls/trial/recording", SendRecording);
        app.MapMethods(VonageTestAudio.Route + "/{token}", [HttpMethods.Get, HttpMethods.Head],
            (string token, HttpContext http, VonageTestAudio audio) => audio.Read(token, http));
    }

    private static IResult GetSetup(HttpContext http, IWebHostEnvironment environment, IConfiguration config)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (!IsEnabled(environment, config)) return Results.Ok(new { available = false });
        var settings = ReadSettings(config);
        return Results.Ok(new
        {
            available = true,
            staging = environment.IsStaging(),
            configured = settings is not null,
            customAudioConfigured = settings is not null && ReadAudioUrl(config) is not null,
            uploadConfigured = settings is not null && ReadPublicAudioOrigin(config) is not null,
            destinationLastFour = settings?.To[^4..],
        });
    }

    private static async Task<IResult> Send(bool? customAudio, int? voterId, TrialSpeech? speech, [AsParameters] DashboardFilters filter,
        HttpContext http, IConfiguration config, PlatformDb db, VonageTrialCalls vonage, FixedWindowRateLimiter throttle,
        CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (ReadSettings(config) is not { } settings)
            return Results.BadRequest(new { message = "Check the Vonage Application ID, private key, and test number in the server configuration." });

        var spokenText = speech?.Text?.Trim();
        if ((spokenText is { } text && (text.Length is < 1 or > SpeechLimit ||
            text.Any(character => char.IsControl(character) && character is not ('\t' or '\r' or '\n')))) ||
            (speech?.Language is not (null or "en-IN" or "te-IN")))
            return Results.BadRequest(new { message = $"Enter 1–{SpeechLimit} characters in English or Telugu for the test call." });
        if (spokenText is not null && (customAudio == true || voterId.HasValue))
            return Results.BadRequest(new { message = "Use the text test button to call your configured test phone." });

        if (voterId is int id)
        {
            if (id <= 0 || !ValidFilters(filter) || customAudio == true)
                return Results.BadRequest(new { message = "Select a matching voter and use the sample audio for this test." });
            var phone = await ChiefCallsApi.Candidates(db, filter).Where(voter => voter.Id == id)
                .Select(voter => voter.PhoneNumber).SingleOrDefaultAsync(cancellation);
            if (phone != settings.To)
                return Results.Conflict(new { message = "The selected voter must match the current filters and have the configured test phone." });
        }

        var audioUrl = customAudio == true ? ReadAudioUrl(config) : null;
        if (customAudio == true && audioUrl is null)
            return Results.BadRequest(new { message = "Set Vonage:TestAudioUrl to a direct HTTPS URL for an MP3 or 16-bit WAV." });

        using var permit = throttle.AttemptAcquire();
        if (!permit.IsAcquired) return Results.StatusCode(429);
        var language = spokenText?.Any(character => character is >= '\u0c00' and <= '\u0c7f') == true ? "te-IN" : speech?.Language;
        return await vonage.Call(settings, audioUrl, spokenText, language, cancellation);
    }

    private static async Task<IResult> SendRecording(HttpContext http, IConfiguration config, VonageTrialCalls vonage,
        VonageTestAudio audio, FixedWindowRateLimiter throttle, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (ReadSettings(config) is not { } settings || ReadPublicAudioOrigin(config) is not { } origin)
            return Results.BadRequest(new { message = "Set Vonage:PublicAudioBaseUrl to the public HTTPS address of this app for recording uploads." });

        const int requestLimit = VonageTestAudio.Limit + 64 * 1024;
        if (!http.Request.HasFormContentType) return BadRecording();
        if (http.Request.ContentLength > requestLimit) return Results.StatusCode(413);
        if (http.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size)
            size.MaxRequestBodySize = requestLimit;

        IFormCollection form;
        try { form = await http.Request.ReadFormAsync(cancellation); }
        catch (InvalidDataException) { return BadRecording(); }
        catch (BadHttpRequestException error) { return Results.StatusCode(error.StatusCode); }
        var file = form.Files.GetFile("recording");
        if (file is null || form.Files.Count != 1 || file.Length is < 12 or > VonageTestAudio.Limit) return BadRecording();

        using var permit = throttle.AttemptAcquire();
        if (!permit.IsAcquired) return Results.StatusCode(429);
        await using var stream = file.OpenReadStream();
        var data = new byte[(int)file.Length];
        await stream.ReadExactlyAsync(data, cancellation);
        if (VonageTestAudio.MediaType(data) is not { } mediaType) return BadRecording();
        if (audio.Store(data, mediaType) is not { } token) return Results.StatusCode(429);
        return await vonage.Call(settings, origin + VonageTestAudio.Route + "/" + token, null, null, cancellation);
    }

    internal async Task<IResult> Call(TrialSettings settings, string? audioUrl, string? spokenText, string? language,
        CancellationToken cancellation)
    {
        string jwt;
        try { jwt = CreateToken(settings, clock.GetUtcNow()); }
        catch (ArgumentException) { return KeyError(); }
        catch (CryptographicException) { return KeyError(); }

        var talk = new { action = "talk", text = spokenText is null ? "This is a Party Platform test call from Vonage."
            : spokenText.StartsWith('<') ? $"<speak>{SecurityElement.Escape(spokenText)}</speak>" : spokenText,
            language = spokenText is null ? "en-US" : language ?? "en-IN" };
        object[] ncco = audioUrl is null ? [talk] : [new { action = "stream", streamUrl = new[] { audioUrl } }];
        using var request = new HttpRequestMessage(HttpMethod.Post, "v1/calls")
        {
            Content = JsonContent.Create(new
            {
                to = new[] { new { type = "phone", number = settings.To[1..] } },
                from = new { type = "phone", number = settings.From }, ncco,
            }),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", jwt);

        try
        {
            using var response = await client.SendAsync(request, cancellation);
            if (!response.IsSuccessStatusCode)
            {
                var statusCode = (int)response.StatusCode;
                if (statusCode is < 400 or >= 500) return Uncertain();
                var message = $"Vonage declined the test call (HTTP {statusCode}).";
                if (statusCode is 401 or 403) message += " Check that the private key belongs to the Voice application and that your account permits the call.";
                if (response.Headers.TryGetValues("X-Request-Id", out var ids) && ids.FirstOrDefault() is { } id && RequestId().IsMatch(id))
                    message += $" Vonage request ID: {id}.";
                return Results.Json(new { message }, statusCode: 502);
            }

            using var payload = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellation),
                cancellationToken: cancellation);
            var body = payload.RootElement;
            if (body.ValueKind != JsonValueKind.Object || !body.TryGetProperty("uuid", out var callId) ||
                callId.ValueKind != JsonValueKind.String || !Guid.TryParse(callId.GetString(), out _)) return Uncertain();
            var status = body.TryGetProperty("status", out var reported) && reported.ValueKind == JsonValueKind.String
                ? reported.GetString() : null;
            return Results.Ok(new { callId = callId.GetString(), status = status is "started" or "ringing" or "answered"
                or "completed" or "busy" or "failed" or "unanswered" or "cancelled" or "rejected" ? status : "accepted" });
        }
        catch (HttpRequestException) { return Uncertain(); }
        catch (IOException) { return Uncertain(); }
        catch (JsonException) { return Uncertain(); }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested) { return Uncertain(); }
    }

    private static string CreateToken(TrialSettings settings, DateTimeOffset now)
    {
        using var key = RSA.Create();
        key.ImportFromPem(settings.PrivateKey);
        var payload = WebEncoders.Base64UrlEncode(JsonSerializer.SerializeToUtf8Bytes(new
        {
            application_id = settings.ApplicationId, iat = now.ToUnixTimeSeconds(),
            exp = now.AddMinutes(2).ToUnixTimeSeconds(), jti = Guid.NewGuid().ToString("N"),
        }));
        var unsigned = $"{JwtHeader}.{payload}";
        var signature = key.SignData(System.Text.Encoding.ASCII.GetBytes(unsigned), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        return $"{unsigned}.{WebEncoders.Base64UrlEncode(signature)}";
    }

    private static string? ReadAudioUrl(IConfiguration config)
    {
        var value = config["Vonage:TestAudioUrl"]?.Trim();
        if (value is not { Length: <= 2048 } || !Uri.TryCreate(value, UriKind.Absolute, out var audio) ||
            audio.Scheme != Uri.UriSchemeHttps || audio.IsLoopback || audio.HostNameType != UriHostNameType.Dns ||
            !audio.IdnHost.Contains('.') || audio.UserInfo.Length > 0 || audio.Fragment.Length > 0) return null;
        return audio.AbsoluteUri;
    }

    private static string? ReadPublicAudioOrigin(IConfiguration config)
    {
        if (!Uri.TryCreate(config["Vonage:PublicAudioBaseUrl"], UriKind.Absolute, out var url) ||
            url.Scheme != Uri.UriSchemeHttps || url.IsLoopback || url.HostNameType != UriHostNameType.Dns ||
            !url.IdnHost.Contains('.') || url.AbsolutePath != "/" || url.UserInfo.Length > 0 || url.Query.Length > 0 ||
            url.Fragment.Length > 0) return null;
        return url.GetLeftPart(UriPartial.Authority);
    }

    private static IResult BadRecording() => Results.BadRequest(new { message = "Choose one MP3 or 16-bit PCM WAV recording up to 10 MB." });

    internal static string? ConfiguredDestination(IConfiguration config) => ReadSettings(config)?.To;

    private static TrialSettings? ReadSettings(IConfiguration config)
    {
        var to = BootstrapAdmin.NormalizePhone(config["Vonage:TestToNumber"]);
        var from = config["Vonage:FromNumber"]?.Trim().TrimStart('+');
        if (string.IsNullOrEmpty(from)) from = TrialCallerId;
        if (!Guid.TryParse(config["Vonage:ApplicationId"], out var applicationId) || applicationId == Guid.Empty || to is null ||
            !SenderNumber().IsMatch(from) || from.StartsWith("91", StringComparison.Ordinal)) return null;

        var privateKey = config["Vonage:PrivateKey"];
        if (string.IsNullOrWhiteSpace(privateKey))
        {
            var path = config["Vonage:PrivateKeyPath"]?.Trim();
            if (string.IsNullOrEmpty(path) || !Path.IsPathFullyQualified(path)) return null;
            try { privateKey = File.ReadAllText(path); }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
            catch (ArgumentException) { return null; }
        }
        return string.IsNullOrWhiteSpace(privateKey) ? null : new(applicationId.ToString(), privateKey, to, from);
    }

    private static IResult KeyError() => Results.BadRequest(new { message = "Vonage could not use the configured private key. Use the original PEM private key downloaded from your Voice application." });

    private static IResult Uncertain() => Results.Json(new
    {
        message = "The app could not confirm whether Vonage placed the call. Check the Vonage Voice logs before trying again.",
    }, statusCode: 502);

    private static bool IsChief(HttpContext http) => AuthApi.User(http).Account.Role == AccountRole.PartyChief;

    [GeneratedRegex(@"\A[1-9][0-9]{7,14}\z")]
    private static partial Regex SenderNumber();

    [GeneratedRegex(@"\A[a-zA-Z0-9_-]{1,80}\z")]
    private static partial Regex RequestId();

    internal sealed record TrialSettings(string ApplicationId, string PrivateKey, string To, string From);
    internal sealed record TrialSpeech(string? Text, string? Language);
}
