using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using System.Xml.Linq;
using Microsoft.EntityFrameworkCore;
using static PartyPlatform.ChiefDashboardApi;

namespace PartyPlatform;

internal sealed partial class TwilioTrialCalls(HttpClient client)
{
    private const string SampleAudioInstructions = "https://webhooks.twilio.com/v1/Voice/Template/voice_play_audio";

    internal static bool IsEnabled(IHostEnvironment environment, IConfiguration configuration) =>
        environment.IsDevelopment() || (environment.IsStaging() &&
            bool.TryParse(configuration["Twilio:EnableStagingTestCalls"], out var enabled) && enabled);

    internal static void Register(WebApplicationBuilder builder)
    {
        if (!IsEnabled(builder.Environment, builder.Configuration)) return;

        builder.Services.AddHttpClient<TwilioTrialCalls>(http =>
        {
            http.BaseAddress = new Uri("https://api.twilio.com/");
            http.Timeout = TimeSpan.FromSeconds(15);
        }).ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });

        builder.Services.AddSingleton(_ => new FixedWindowRateLimiter(new FixedWindowRateLimiterOptions
        {
            PermitLimit = 1,
            Window = TimeSpan.FromSeconds(20),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    }

    internal static void Map(WebApplication app)
    {
        app.MapGet("/api/chief/calls/trial", GetSetup);
        if (IsEnabled(app.Environment, app.Configuration))
            app.MapPost("/api/chief/calls/trial", Send);
    }

    private static IResult GetSetup(HttpContext http, IWebHostEnvironment environment, IConfiguration configuration)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (!IsEnabled(environment, configuration)) return Results.Ok(new { available = false });

        var settings = ReadSettings(configuration);
        return Results.Ok(new
        {
            available = true,
            staging = environment.IsStaging(),
            configured = settings is not null,
            customAudioConfigured = settings is not null && ReadCustomAudioInstructions(configuration) is not null,
            destinationLastFour = settings?.To[^4..]
        });
    }

    private static async Task<IResult> Send(bool? customAudio, int? voterId, [AsParameters] DashboardFilters filter,
        HttpContext http, IWebHostEnvironment environment, IConfiguration configuration, PlatformDb db, TwilioTrialCalls twilio,
        FixedWindowRateLimiter throttle, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (!IsEnabled(environment, configuration)) return Results.NotFound();
        if (ReadSettings(configuration) is not { } settings)
            return Results.BadRequest(new { message = "Check the Twilio settings in the server configuration." });
        if (voterId is int id)
        {
            if (id <= 0 || !ValidFilters(filter) || customAudio == true)
                return Results.BadRequest(new { message = "Select a matching voter and use the sample audio for this test." });

            var phone = await ChiefCallsApi.Candidates(db, filter).Where(voter => voter.Id == id)
                .Select(voter => voter.PhoneNumber).SingleOrDefaultAsync(cancellation);
            if (phone is null || phone != settings.To)
                return Results.Conflict(new { message = "This voter must match the current filters and have the configured test phone. Refresh the list and try again." });

            settings = settings with { To = phone };
        }
        var instructions = customAudio == true ? ReadCustomAudioInstructions(configuration) : null;
        if (customAudio == true && instructions is null)
            return Results.BadRequest(new { message = "Set Twilio:TestAudioUrl to a direct HTTPS audio URL in the server configuration." });

        using var permit = throttle.AttemptAcquire();
        if (!permit.IsAcquired) return Results.StatusCode(429);

        return await twilio.Call(settings, instructions, cancellation);
    }

    internal async Task<IResult> Call(TrialSettings settings, string? instructions, CancellationToken cancellation)
    {
        var fields = new Dictionary<string, string> { ["To"] = settings.To };
        if (instructions is null) fields["Url"] = SampleAudioInstructions;
        else fields["Twiml"] = instructions;
        if (settings.From is not null) fields["From"] = settings.From;

        using var request = new HttpRequestMessage(HttpMethod.Post, $"2010-04-01/Accounts/{settings.AccountSid}/Calls.json");
        request.Content = new FormUrlEncodedContent(fields);
        request.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.UTF8.GetBytes($"{settings.AccountSid}:{settings.AuthToken}")));

        try
        {
            using var response = await client.SendAsync(request, cancellation);
            if (!response.IsSuccessStatusCode)
                return await DescribeProviderFailure(response, instructions is not null, cancellation);

            using var payload = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellation),
                cancellationToken: cancellation);
            if (payload.RootElement.ValueKind != JsonValueKind.Object) return Uncertain();
            var body = payload.RootElement;

            if (!body.TryGetProperty("sid", out var sid) || sid.ValueKind != JsonValueKind.String || !CallSid().IsMatch(sid.GetString()!))
                return Uncertain();
            var status = body.TryGetProperty("status", out var reported) && reported.ValueKind == JsonValueKind.String
                ? reported.GetString() : null;
            return Results.Ok(new { callSid = sid.GetString(), status = status is "queued" or "ringing" or "in-progress"
                or "completed" or "busy" or "failed" or "no-answer" or "canceled" ? status : "accepted" });
        }
        catch (HttpRequestException) { return Uncertain(); }
        catch (IOException) { return Uncertain(); }
        catch (JsonException) { return Uncertain(); }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested) { return Uncertain(); }
    }

    private static async Task<IResult> DescribeProviderFailure(HttpResponseMessage response, bool customAudio,
        CancellationToken cancellation)
    {
        var httpStatus = (int)response.StatusCode;
        var description = httpStatus >= 500
            ? "The app could not confirm whether Twilio placed the call. Check Twilio Voice Logs before trying again."
            : customAudio ? "Twilio declined the custom-audio test call." : "Twilio declined the test call.";
        string? requestId = response.Headers.TryGetValues("Twilio-Request-Id", out var ids) ? ids.FirstOrDefault() : null;
        var message = $"{description} Twilio HTTP status: {httpStatus}.";
        if (requestId is not null && RequestId().IsMatch(requestId))
            message += $" Twilio request ID: {requestId}.";

        try
        {
            using var payload = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellation),
                cancellationToken: cancellation);
            var body = payload.RootElement;
            if (body.ValueKind == JsonValueKind.Object)
            {
                if (body.TryGetProperty("code", out var value) && value.ValueKind == JsonValueKind.Number &&
                    value.TryGetInt32(out var number) && number > 0)
                    message += $" Twilio error code: {number}.";
                if (customAudio && body.TryGetProperty("message", out var detail) && detail.ValueKind == JsonValueKind.String &&
                    detail.GetString()?.Contains("trial", StringComparison.OrdinalIgnoreCase) == true)
                    message += " Twilio’s reply mentions a trial-account restriction.";
            }
        }
        catch (JsonException) { } // Keep the status and request ID even when Twilio sends a non-JSON error.

        return Results.Json(new { message }, statusCode: 502);
    }

    private static string? ReadCustomAudioInstructions(IConfiguration configuration)
    {
        var value = configuration["Twilio:TestAudioUrl"]?.Trim();
        if (!Uri.TryCreate(value, UriKind.Absolute, out var audio) || audio.Scheme != Uri.UriSchemeHttps ||
            audio.IsLoopback || audio.HostNameType != UriHostNameType.Dns || !audio.IdnHost.Contains('.') ||
            audio.UserInfo.Length > 0 || audio.Fragment.Length > 0)
            return null;

        // Pass escaped XML inline so this test does not depend on a hosted TwiML Bin.
        var instructions = new XElement("Response",
            new XElement("Say", "Party Platform custom audio test."),
            new XElement("Play", audio.AbsoluteUri)).ToString(SaveOptions.DisableFormatting);
        return instructions.Length <= 4000 ? instructions : null;
    }

    internal static string? ConfiguredDestination(IConfiguration configuration) => ReadSettings(configuration)?.To;

    private static TrialSettings? ReadSettings(IConfiguration config)
    {
        var sid = config["Twilio:AccountSid"]?.Trim();
        var token = config["Twilio:AuthToken"]?.Trim();
        var to = BootstrapAdmin.NormalizePhone(config["Twilio:TestToNumber"]);
        var from = config["Twilio:FromNumber"]?.Trim();
        if (string.IsNullOrEmpty(from)) from = null;

        if (sid is null || !AccountSid().IsMatch(sid) || string.IsNullOrWhiteSpace(token) ||
            to is null || (from is not null && (!SenderNumber().IsMatch(from) || from.StartsWith("+91", StringComparison.Ordinal))))
            return null;
        return new(sid, token, to, from);
    }

    private static IResult Uncertain() => Results.Json(new
    {
        message = "The app could not confirm whether Twilio placed the call. Check Twilio Voice Logs before trying again."
    }, statusCode: 502);

    private static bool IsChief(HttpContext http) => AuthApi.User(http).Account.Role == AccountRole.PartyChief;

    [GeneratedRegex(@"\AAC[0-9a-fA-F]{32}\z")]
    private static partial Regex AccountSid();

    [GeneratedRegex(@"\ACA[0-9a-fA-F]{32}\z")]
    private static partial Regex CallSid();

    [GeneratedRegex(@"\A\+[1-9][0-9]{7,14}\z")]
    private static partial Regex SenderNumber();

    [GeneratedRegex(@"\A[a-zA-Z0-9_-]{1,80}\z")]
    private static partial Regex RequestId();

    internal sealed record TrialSettings(string AccountSid, string AuthToken, string To, string? From);
}

