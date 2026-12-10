using System.Data;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;
using static PartyPlatform.ChiefDashboardApi;

namespace PartyPlatform;

public sealed class TestCallBatch
{
    public Guid Id { get; set; }
    public Guid CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public int MatchingVoters { get; set; }
    public string[] PhoneNumbers { get; set; } = [];
    public string ContentHash { get; set; } = "";
    public string Channel { get; set; } = "PhoneCall";
    public string? FilterSnapshot { get; set; }
    public bool HasCallQueue { get; set; }
}

internal static class ChiefCallsApi
{
    private const int PageSize = 30;
    private const int AudioLimit = 10 * 1024 * 1024;
    private const int MessageLimit = 4096;
    private const string PhoneCall = "PhoneCall";
    private const string WhatsApp = "WhatsApp";
    private static readonly byte[] PreviewKey = RandomNumberGenerator.GetBytes(32);

    internal static void Map(WebApplication app)
    {
        app.MapGet("/api/chief/calls/preview", Preview);
        app.MapGet("/api/chief/batches", ListBatches);
        app.MapPost("/api/chief/batches/{id:guid}/delete", DeleteBatch);
        app.MapPost("/api/chief/calls/test", Simulate);
        app.MapGet("/api/chief/calls/test/{id:guid}", (Guid id, int? page, HttpContext http, PlatformDb db,
            CancellationToken cancellation) => GetBatch(id, PhoneCall, page, http, db, cancellation));
        app.MapPost("/api/chief/whatsapp/test", SimulateWhatsApp);
        app.MapGet("/api/chief/whatsapp/test/{id:guid}", (Guid id, HttpContext http, PlatformDb db,
            CancellationToken cancellation) => GetBatch(id, WhatsApp, null, http, db, cancellation));
    }

    private static async Task<IResult> DeleteBatch(Guid id, HttpContext http, PlatformDb db,
        TimeProvider clock, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        var actorId = AuthApi.User(http).Account.Id;
        await using var tx = await db.Database.BeginTransactionAsync(cancellation);
        var deleted = await db.TestCallBatches.Where(batch => batch.Id == id && batch.CreatedBy == actorId &&
            (batch.Channel == PhoneCall || batch.Channel == WhatsApp)).ExecuteDeleteAsync(cancellation);
        if (deleted == 0) return Results.NotFound();

        AuthApi.Audit(db, actorId, "TestBatchDeleted", id.ToString(), clock.GetUtcNow());
        await db.SaveChangesAsync(cancellation);
        await tx.CommitAsync(cancellation);
        return Results.NoContent();
    }

    private static async Task<IResult> ListBatches(string? channel, int? page, HttpContext http,
        PlatformDb db, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        var selected = page ?? 1;
        if ((channel is not (null or PhoneCall or WhatsApp)) || selected is < 1 or > int.MaxValue / PageSize)
            return Bad("Select a valid batch channel and page.");

        var actorId = AuthApi.User(http).Account.Id;
        var query = db.TestCallBatches.AsNoTracking().Where(batch => batch.CreatedBy == actorId);
        if (channel is not null) query = query.Where(batch => batch.Channel == channel);
        var rows = await query.OrderByDescending(batch => batch.CreatedAt).ThenByDescending(batch => batch.Id)
            .Skip((selected - 1) * PageSize).Take(PageSize + 1)
            .Select(batch => new { batch.Id, batch.Channel, batch.CreatedAt, batch.MatchingVoters,
                uniquePhones = batch.PhoneNumbers.Length, status = batch.HasCallQueue &&
                    db.TestCallJobs.Any(job => job.BatchId == batch.Id && job.Outcome == null) ? "Simulating" : "Simulated" })
            .ToListAsync(cancellation);
        return Results.Ok(new { page = selected, hasNext = rows.Count > PageSize, batches = rows.Take(PageSize) });
    }

    private static async Task<IResult> Preview([AsParameters] DashboardFilters filter, int? page, string? channel, HttpContext http,
        PlatformDb db, IWebHostEnvironment environment, IConfiguration configuration, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (!ValidFilters(filter) || channel is not (null or PhoneCall or WhatsApp)) return Bad("Select valid dashboard filters.");
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellation);
        var voters = Candidates(db, filter);
        var matchingVoters = await voters.CountAsync(cancellation);
        var withPhone = await voters.CountAsync(row => row.PhoneNumber != null, cancellation);
        var eligible = Eligible(voters, channel ?? PhoneCall);
        var recipients = await Recipients(eligible, cancellation);
        var pageCount = (int)Math.Ceiling(matchingVoters / (double)PageSize);
        var selected = Math.Clamp(page ?? 1, 1, Math.Max(pageCount, 1));
        var people = await (from voter in voters
                            join village in db.Villages.AsNoTracking() on voter.VillageId equals village.Id
                            orderby voter.Id
                            select new { voter.Id, voter.Name, voter.PhoneNumber, voter.VoiceCallConsentAt,
                                village = village.Name, village.TeluguName })
            .Skip((selected - 1) * PageSize).Take(PageSize).ToListAsync(cancellation);
        var scope = await ResolveScope(db, filter, cancellation);
        await tx.CommitAsync(cancellation);
        var trialNumber = TwilioTrialCalls.IsEnabled(environment, configuration) ? TwilioTrialCalls.ConfiguredDestination(configuration) : null;
        return Results.Ok(new
        {
            matchingVoters, withPhone, missingPhone = matchingVoters - withPhone,
            uniquePhones = recipients.Length, token = PreviewToken(recipients), page = selected, pageCount, scope,
            people = people.Select(person => new { person.Id, person.Name, person.PhoneNumber, person.village,
                person.TeluguName, eligibleForCalls = person.VoiceCallConsentAt != null && person.PhoneNumber is not null &&
                    BootstrapAdmin.NormalizePhone(person.PhoneNumber) == person.PhoneNumber,
                canTestCall = trialNumber is not null && person.PhoneNumber == trialNumber })
        });
    }

    private static async Task<IResult> Simulate([AsParameters] DashboardFilters filter, Guid id, HttpContext http,
        PlatformDb db, TimeProvider clock, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (id == Guid.Empty || !ValidFilters(filter)) return Bad("Select valid dashboard filters.");
        var actorId = AuthApi.User(http).Account.Id;
        var existing = await FindBatch(db, id, actorId, PhoneCall, cancellation);
        if (existing is not null) return await BatchReceipt(existing, null, db, cancellation);

        var maxBody = AudioLimit + 64 * 1024;
        if (!http.Request.HasFormContentType) return Bad("Upload an MP3 or WAV recording.");
        if (http.Request.ContentLength > maxBody) return Results.StatusCode(413);
        if (http.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size)
            size.MaxRequestBodySize = maxBody;

        IFormCollection form;
        try { form = await http.Request.ReadFormAsync(cancellation); }
        catch (InvalidDataException) { return Bad("Upload a valid MP3 or WAV recording."); }
        catch (BadHttpRequestException error) { return Results.StatusCode(error.StatusCode); }
        var file = form.Files.GetFile("recording");
        if (file is null || form.Files.Count != 1 || file.Length < 12 || file.Length > AudioLimit)
            return Bad("Upload one MP3 or WAV recording, up to 10 MB.");

        await using var audio = file.OpenReadStream();
        var signature = new byte[12];
        await audio.ReadExactlyAsync(signature, cancellation);
        if (!IsAudio(signature)) return Bad("The recording must be an MP3 or WAV file.");
        audio.Position = 0;
        var contentHash = Convert.ToHexString(await SHA256.HashDataAsync(audio, cancellation));
        return await SaveBatch(db, filter, id, actorId, PhoneCall, form["previewToken"].ToString(), contentHash, clock, cancellation);
    }

    private static async Task<IResult> SimulateWhatsApp([AsParameters] DashboardFilters filter, Guid id, TextInput input,
        HttpContext http, PlatformDb db, TimeProvider clock, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        if (id == Guid.Empty || !ValidFilters(filter)) return Bad("Select valid dashboard filters.");
        var actorId = AuthApi.User(http).Account.Id;
        var existing = await FindBatch(db, id, actorId, WhatsApp, cancellation);
        if (existing is not null) return Receipt(existing);
        var message = input.Message?.Trim();
        if (string.IsNullOrEmpty(message) || message.Length > MessageLimit)
            return Bad("Enter a message between 1 and 4,096 characters.");
        var contentHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(message)));
        return await SaveBatch(db, filter, id, actorId, WhatsApp, input.PreviewToken, contentHash, clock, cancellation);
    }

    private static async Task<IResult> SaveBatch(PlatformDb db, DashboardFilters filter, Guid id, Guid actorId,
        string channel, string? token, string contentHash, TimeProvider clock, CancellationToken cancellation)
    {
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellation);
        var voters = Candidates(db, filter);
        var recipients = await Recipients(Eligible(voters, channel), cancellation);
        if (!string.Equals(token, PreviewToken(recipients), StringComparison.Ordinal))
            return Results.Conflict(new { message = "The eligible phone numbers changed. Refresh and review the list before simulating." });
        if (recipients.Length == 0) return Bad("No eligible phone numbers are available.");

        var now = clock.GetUtcNow();
        var batch = new TestCallBatch
        {
            Id = id, CreatedBy = actorId,
            CreatedAt = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond)),
            MatchingVoters = await voters.CountAsync(cancellation),
            PhoneNumbers = recipients, ContentHash = contentHash, Channel = channel, HasCallQueue = channel == PhoneCall,
            FilterSnapshot = JsonSerializer.Serialize(new AppliedFilters(filter, await ResolveScope(db, filter, cancellation)))
        };
        db.TestCallBatches.Add(batch);
        if (batch.HasCallQueue)
            db.TestCallJobs.AddRange(recipients.Select((_, position) => new TestCallJob { BatchId = id, Position = position }));
        try
        {
            await db.SaveChangesAsync(cancellation);
            await tx.CommitAsync(cancellation);
        }
        catch (DbUpdateException)
        {
            await tx.RollbackAsync(cancellation);
            var replay = await FindBatch(db, id, actorId, channel, cancellation);
            if (replay is null) throw;
            return await BatchReceipt(replay, null, db, cancellation);
        }
        return Receipt(batch);
    }

    private static async Task<IResult> GetBatch(Guid id, string channel, int? page, HttpContext http, PlatformDb db, CancellationToken cancellation)
    {
        if (!IsChief(http)) return Results.StatusCode(403);
        var batch = await FindBatch(db, id, AuthApi.User(http).Account.Id, channel, cancellation);
        return batch is null ? Results.NotFound() : await BatchReceipt(batch, page, db, cancellation);
    }

    private static async Task<IResult> BatchReceipt(TestCallBatch batch, int? page, PlatformDb db, CancellationToken cancellation)
    {
        if (!batch.HasCallQueue) return Receipt(batch);
        var pageCount = (int)Math.Ceiling(batch.PhoneNumbers.Length / (double)PageSize);
        var selected = Math.Clamp(page ?? 1, 1, Math.Max(pageCount, 1));
        var jobs = db.TestCallJobs.AsNoTracking().Where(job => job.BatchId == batch.Id);
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellation);
        var pending = await jobs.CountAsync(job => job.Outcome == null, cancellation);
        var rows = await jobs.OrderBy(job => job.Position).Skip((selected - 1) * PageSize).Take(PageSize).ToListAsync(cancellation);
        await tx.CommitAsync(cancellation);
        return Receipt(batch, new CallProgress(pending, selected, pageCount, rows.Select(job =>
            new CallOutcome(job.Position, batch.PhoneNumbers[job.Position][^4..], job.Outcome ?? "Queued")).ToArray()));
    }

    internal static IQueryable<FilteredVoter> Candidates(PlatformDb db, DashboardFilters filter)
    {
        var reviews = from review in db.VillageReviews.AsNoTracking()
                      join village in db.Villages on review.VillageId equals village.Id
                      join mandal in db.Mandals on village.MandalId equals mandal.Id
                      where (!filter.VillageId.HasValue || village.Id == filter.VillageId) &&
                            (!filter.MandalId.HasValue || mandal.Id == filter.MandalId) &&
                            (!filter.DistrictId.HasValue || mandal.DistrictId == filter.DistrictId)
                      select review;
        return FilterVoters(db, FinalizedReviews(reviews, filter), filter);
    }

    private static IQueryable<FilteredVoter> Eligible(IQueryable<FilteredVoter> voters, string channel) => channel == PhoneCall
        ? voters.Where(row => row.PhoneNumber != null && row.VoiceCallConsentAt != null && Regex.IsMatch(row.PhoneNumber, @"^\+91[6-9][0-9]{9}$"))
        : voters.Where(row => row.PhoneNumber != null);

    private static Task<string[]> Recipients(IQueryable<FilteredVoter> voters, CancellationToken cancellation) =>
        voters.Select(row => row.PhoneNumber!).Distinct().OrderBy(phone => phone).ToArrayAsync(cancellation);

    private static string PreviewToken(string[] phones) =>
        Convert.ToHexString(HMACSHA256.HashData(PreviewKey, Encoding.UTF8.GetBytes(string.Join('\n', phones))));

    private static bool IsAudio(byte[] signature) =>
        (signature.AsSpan(0, 4).SequenceEqual("RIFF"u8) && signature.AsSpan(8, 4).SequenceEqual("WAVE"u8)) ||
        signature.AsSpan(0, 3).SequenceEqual("ID3"u8) ||
        (signature[0] == 0xff && (signature[1] & 0xe0) == 0xe0 &&
            (signature[1] & 0x18) != 0x08 && (signature[1] & 0x06) == 0x02);

    private static Task<TestCallBatch?> FindBatch(PlatformDb db, Guid id, Guid actorId, string channel, CancellationToken cancellation) =>
        db.TestCallBatches.AsNoTracking().SingleOrDefaultAsync(batch => batch.Id == id && batch.CreatedBy == actorId &&
            batch.Channel == channel, cancellation);

    private static async Task<FilterNames> ResolveScope(PlatformDb db, DashboardFilters filter, CancellationToken cancellation) => new(
        filter.DistrictId is int districtId ? await db.Districts.Where(x => x.Id == districtId)
            .Select(x => new ScopeName(x.Name, x.TeluguName)).SingleOrDefaultAsync(cancellation) : null,
        filter.MandalId is int mandalId ? await db.Mandals.Where(x => x.Id == mandalId)
            .Select(x => new ScopeName(x.Name, x.TeluguName)).SingleOrDefaultAsync(cancellation) : null,
        filter.VillageId is int villageId ? await db.Villages.Where(x => x.Id == villageId)
            .Select(x => new ScopeName(x.Name, x.TeluguName)).SingleOrDefaultAsync(cancellation) : null,
        filter.SchemeId is int schemeId ? await db.Schemes.Where(x => x.Id == schemeId)
            .Select(x => new ScopeName(x.Name, x.TeluguName)).SingleOrDefaultAsync(cancellation) : null);

    private static bool IsChief(HttpContext http) => AuthApi.User(http).Account.Role == AccountRole.PartyChief;
    private static IResult Bad(string message) => Results.BadRequest(new { message });
    private static IResult Receipt(TestCallBatch batch, CallProgress? progress = null) => Results.Ok(new
    {
        batch.Id, batch.CreatedAt, batch.MatchingVoters, batch.Channel,
        simulatedCalls = batch.Channel == PhoneCall ? batch.PhoneNumbers.Length - Pending(batch, progress) : (int?)null,
        simulatedMessages = batch.Channel == WhatsApp ? batch.PhoneNumbers.Length : (int?)null,
        applied = batch.FilterSnapshot is null ? null : JsonSerializer.Deserialize<AppliedFilters>(batch.FilterSnapshot),
        status = Pending(batch, progress) > 0 ? "Simulating" : "Simulated",
        totalCalls = batch.Channel == PhoneCall ? batch.PhoneNumbers.Length : (int?)null,
        progress
    });
    private static int Pending(TestCallBatch batch, CallProgress? progress) => progress?.Pending ?? (batch.HasCallQueue ? batch.PhoneNumbers.Length : 0);
    private sealed record CallProgress(int Pending, int Page, int PageCount, CallOutcome[] Outcomes);
    private sealed record CallOutcome(int Position, string LastFour, string Status);
    private sealed record TextInput(string? Message, string? PreviewToken);
    private sealed record AppliedFilters(DashboardFilters Filters, FilterNames Scope);
    private sealed record FilterNames(ScopeName? District, ScopeName? Mandal, ScopeName? Village, ScopeName? Scheme);
    private sealed record ScopeName(string Name, string? TeluguName);
}

