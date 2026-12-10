using System.Data;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

internal static class VillageApi
{
    private const int PageSize = 100;
    private const int VoterPageSize = 25;
    private const int MaxHouseholdSchemeItems = 100_000;

    internal static void Map(WebApplication app)
    {
        app.MapGet("/api/villages", List);
        app.MapGet("/api/villages/{id:int}/summary", Summary);
        app.MapGet("/api/villages/{id:int}/work", (int id, int? page, bool? unansweredOnly, HttpContext http, PlatformDb db) =>
            Work(id, page, unansweredOnly, false, http, db));
        app.MapPost("/api/villages/{id:int}/marks", SaveMarks);
        app.MapGet("/api/villages/{id:int}/finalized-answers", (int id, int? page, HttpContext http, PlatformDb db) =>
            Work(id, page, null, true, http, db));
        app.MapPost("/api/villages/{id:int}/finalized-answers", SaveFinalizedAnswers);
        app.MapGet("/api/villages/{id:int}/phones", ReadPhones);
        app.MapPost("/api/villages/{id:int}/phones", SavePhones);
        app.MapPost("/api/villages/{id:int}/submit", Submit);

        var admin = app.MapGroup("/api/admin");
        admin.AddEndpointFilter(async (context, next) =>
            IsAdmin(context.HttpContext) ? await next(context) : Results.StatusCode(403));
        admin.MapGet("/template", (bool? telugu) => VoterWorkbook.Template(telugu == true));
        admin.MapGet("/schemes", async (PlatformDb db) => await db.Schemes.OrderBy(x => x.Name).ToListAsync());
        admin.MapPost("/schemes/{id:int?}", SaveScheme);
        admin.MapPost("/villages/{id:int}/preview", Preview);
        admin.MapPost("/villages/{id:int}/import", Import);
        admin.MapPost("/villages/{id:int}/delete-import", DeleteImport);
        admin.MapPost("/villages/{id:int}/start", Start);
    }

    private static IQueryable<Village> VisibleVillages(PlatformDb db, Account account) => account.Role switch
    {
        AccountRole.Admin or AccountRole.PartyChief => db.Villages,
        AccountRole.DistrictHead => db.Villages.Where(v => db.Mandals.Any(m => m.Id == v.MandalId && m.DistrictId == account.DistrictId)),
        AccountRole.MandalHead => db.Villages.Where(v => v.MandalId == account.MandalId),
        AccountRole.VillageHead => db.Villages.Where(v => v.Id == account.VillageId),
        _ => db.Villages.Where(_ => false)
    };

    private static async Task<IResult> List(HttpContext http, PlatformDb db)
    {
        var account = AuthApi.User(http).Account;
        var villages = await (from village in VisibleVillages(db, account)
                              join mandal in db.Mandals on village.MandalId equals mandal.Id
                              join district in db.Districts on mandal.DistrictId equals district.Id
                              join review in db.VillageReviews on village.Id equals review.VillageId into reviews
                              from review in reviews.DefaultIfEmpty()
                              orderby district.Name, mandal.Name, village.Name, village.Id
                              select new
                              {
                                  village.Id, village.Name, village.TeluguName, mandal = mandal.Name, district = district.Name,
                                  mandalId = mandal.Id, districtId = district.Id,
                                  mandalTeluguName = mandal.TeluguName, districtTeluguName = district.TeluguName,
                                  finalizedAt = review == null ? null : review.FinalizedAt,
                                  state = review == null ? (ReviewState?)null : review.State,
                                  round = review == null ? 0 : review.Round
                              }).ToListAsync();
        return Results.Ok(villages);
    }

    private static async Task<IResult> Summary(int id, HttpContext http, PlatformDb db)
    {
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        if (!await VisibleVillages(db, AuthApi.User(http).Account).AnyAsync(x => x.Id == id))
            return Results.NotFound();
        var review = await db.VillageReviews.AsNoTracking().SingleOrDefaultAsync(x => x.VillageId == id);
        if (review?.State != ReviewState.Finalized)
            return Results.Ok(new { finalized = false });

        var party = await db.ReviewItems.Where(x => x.ReviewId == review.Id && x.VoterId != null)
            .GroupBy(x => x.FinalValue).Select(x => new { value = x.Key, count = x.Count() }).ToListAsync();
        var schemeHouseholds = await (from item in db.ReviewItems
                                      join scheme in db.Schemes on item.SchemeId equals (int?)scheme.Id
                                      where item.ReviewId == review.Id && item.FinalValue == "Yes"
                                      select new
                                      {
                                          scheme.Id, scheme.Name, scheme.TeluguName,
                                          voters = db.Voters.Count(v => v.HouseholdId == item.HouseholdId)
                                      }).ToListAsync();
        var schemes = schemeHouseholds.GroupBy(x => new { x.Id, x.Name, x.TeluguName })
            .Select(group => new { group.Key.Name, group.Key.TeluguName, households = group.Count(), voters = group.Sum(x => x.voters) });
        var voterCount = await db.Voters.CountAsync(x => x.ReviewId == review.Id);
        var householdCount = await db.Households.CountAsync(x => x.ReviewId == review.Id);
        await tx.CommitAsync();
        return Results.Ok(new { finalized = true, voterCount, householdCount, party, schemes });
    }

    private static async Task<IResult> SaveScheme(int? id, SchemeInput input, PlatformDb db, HttpContext http, TimeProvider clock)
    {
        var name = input.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 120 || input.TeluguName?.Length > 120)
            return Bad("Use a scheme name of 1–120 characters.");
        var scheme = id.HasValue ? await db.Schemes.FindAsync(id.Value) : new Scheme();
        if (scheme is null) return Results.NotFound();
        scheme.Name = name;
        scheme.TeluguName = input.TeluguName?.Trim();
        scheme.Active = input.Active;
        if (!id.HasValue) db.Schemes.Add(scheme);
        await using var tx = await db.Database.BeginTransactionAsync();
        await db.SaveChangesAsync();
        Audit(db, http, "SchemeSaved", scheme.Id, clock.GetUtcNow());
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.Ok(scheme);
    }

    private static async Task<IResult> Preview(int id, HttpContext http, PlatformDb db)
    {
        if (!await db.Villages.AnyAsync(x => x.Id == id)) return Results.NotFound();
        var workbook = await VoterWorkbook.Parse(http.Request, http.RequestAborted);
        return Results.Ok(ImportResult(workbook));
    }

    private static async Task<IResult> Import(int id, HttpContext http, PlatformDb db, TimeProvider clock)
    {
        var workbook = await VoterWorkbook.Parse(http.Request, http.RequestAborted);
        if (workbook.Errors.Count != 0) return Results.BadRequest(ImportResult(workbook));
        await using var tx = await db.Database.BeginTransactionAsync();
        await Lock(db, id);
        if (!await db.Villages.AnyAsync(x => x.Id == id)) return Results.NotFound();
        if (await db.VillageReviews.AnyAsync(x => x.VillageId == id))
            return Conflict("This village already has an import. Remove the current batch before replacing it.");

        var review = new VillageReview
        {
            VillageId = id, FileName = workbook.Name, ImportedAt = clock.GetUtcNow(), State = ReviewState.Ready
        };
        db.VillageReviews.Add(review);
        await db.SaveChangesAsync();
        var households = workbook.Rows.Select(x => x.HouseNumber).Distinct()
            .ToDictionary(x => x, x => new Household { ReviewId = review.Id, HouseNumber = x });
        db.Households.AddRange(households.Values);
        await db.SaveChangesAsync();
        var voters = workbook.Rows.Select(row => new Voter
        {
            ReviewId = review.Id, HouseholdId = households[row.HouseNumber].Id, SerialNo = row.SerialNo,
            Name = row.Name, Relation = row.Relation, RelativeName = row.RelativeName, VoterId = row.VoterId,
            Age = row.Age, Gender = row.Gender, ReviewNote = row.ReviewNote
        }).ToList();
        db.Voters.AddRange(voters);
        await db.SaveChangesAsync();
        db.ReviewItems.AddRange(voters.Select(x => new ReviewItem { ReviewId = review.Id, VoterId = x.Id }));
        var schemes = await db.Schemes.Where(x => x.Active).Select(x => x.Id).ToListAsync();
        if ((long)households.Count * schemes.Count > MaxHouseholdSchemeItems)
            return Bad("This import has too many household–scheme combinations. Reduce the active scheme list.");
        db.ReviewItems.AddRange(from household in households.Values from scheme in schemes
                               select new ReviewItem { ReviewId = review.Id, HouseholdId = household.Id, SchemeId = scheme });
        Audit(db, http, $"VoterImport:{voters.Count}:{households.Count}", id, clock.GetUtcNow());
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.Ok(new { voters = voters.Count, households = households.Count, schemes = schemes.Count });
    }

    private static async Task<IResult> DeleteImport(int id, DeleteInput input, HttpContext http, PlatformDb db, TimeProvider clock)
    {
        await using var tx = await db.Database.BeginTransactionAsync();
        await Lock(db, id);
        var village = await db.Villages.FindAsync(id);
        var review = await Review(db, id);
        if (village is null || review is null) return Results.NotFound();
        if (!string.Equals(village.Name, input.VillageName?.Trim(), StringComparison.Ordinal))
            return Bad("Type the exact village name to confirm.");

        var voters = await db.Voters.CountAsync(x => x.ReviewId == review.Id);
        var households = await db.Households.CountAsync(x => x.ReviewId == review.Id);
        db.VillageReviews.Remove(review);
        Audit(db, http, $"VoterImportDeleted:{voters}:{households}", id, clock.GetUtcNow());
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.NoContent();
    }

    private static async Task<IResult> Start(int id, HttpContext http, PlatformDb db, TimeProvider clock)
    {
        await using var tx = await db.Database.BeginTransactionAsync();
        await Lock(db, id);
        var review = await Review(db, id);
        if (review?.State != ReviewState.Ready) return Conflict("A ready import is required.");
        if (!await db.Users.AnyAsync(account => account.IsEnabled && account.VillageId == id && account.Role == AccountRole.VillageHead))
            return Conflict("Assign an enabled Village Head first.");
        review.Round = Math.Max(1, review.Round);
        review.State = ReviewState.Validating;
        Audit(db, http, "ValidationStarted", id, clock.GetUtcNow());
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.NoContent();
    }

    private static async Task<IResult> Work(int id, int? page, bool? unansweredOnly, bool finalized, HttpContext http, PlatformDb db)
    {
        var actor = AuthApi.User(http).Account;
        if (!finalized && !IsValidator(actor, id)) return Results.NotFound();
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        if (finalized && !await VisibleVillages(db, actor).AnyAsync(village => village.Id == id)) return Results.NotFound();
        var review = await Review(db, id);
        if (review is null || (finalized && review.State != ReviewState.Finalized)) return Results.NotFound();
        var submitted = finalized || await db.ReviewSubmissions.AnyAsync(x => x.ReviewId == review.Id && x.Round == review.Round && x.Role == actor.Role);
        if (!finalized && (review.State != ReviewState.Validating || submitted))
            return Results.Ok(new { review.State, review.Round, submitted, total = 0, marked = 0,
                pageCount = 0, unansweredPartyCount = 0, unansweredSchemeCount = 0, voters = Array.Empty<object>() });

        var items = finalized ? db.ReviewItems.AsNoTracking().Where(item => item.ReviewId == review.Id) : OpenItems(db, review);
        var total = await items.CountAsync();
        var ownMarks = db.ReviewMarks.Where(x => x.Round == review.Round && x.Role == actor.Role && x.AuthorId == actor.Id);
        var marked = finalized ? total : await (from item in items join mark in ownMarks on item.Id equals mark.ReviewItemId select mark).CountAsync();

        // A voter appears when their party answer or a scheme answer for their household is open.
        var eligible = db.Voters.Where(voter => voter.ReviewId == review.Id &&
            (finalized || items.Any(item => item.VoterId == voter.Id || item.HouseholdId == voter.HouseholdId)));
        var unanswered = items.Where(item => !ownMarks.Any(mark => mark.ReviewItemId == item.Id));
        var unansweredPartyCount = marked < total ? await unanswered.CountAsync(item => item.VoterId != null) : 0;
        var unansweredSchemeCount = total - marked - unansweredPartyCount;
        var needsAnswer = eligible.Where(voter =>
            unanswered.Any(item => item.VoterId == voter.Id || item.HouseholdId == voter.HouseholdId));
        var displayedVoters = unansweredOnly == true ? needsAnswer : eligible;
        var displayedItems = unansweredOnly == true ? unanswered : items;
        int? firstUnansweredVoterId = null;
        int? firstUnansweredPage = null;
        if (marked < total && unansweredOnly != true)
        {
            firstUnansweredVoterId = await needsAnswer
                .OrderBy(voter => voter.Id).Select(voter => (int?)voter.Id).FirstOrDefaultAsync();
            if (firstUnansweredVoterId is int firstId)
                firstUnansweredPage = await eligible.CountAsync(voter => voter.Id < firstId) / VoterPageSize + 1;
        }

        var voterCount = await displayedVoters.CountAsync();
        var pageCount = (voterCount + VoterPageSize - 1) / VoterPageSize;
        var selected = Math.Clamp(page ?? 1, 1, Math.Max(pageCount, 1));
        var people = await (from voter in displayedVoters
                            join household in db.Households on voter.HouseholdId equals household.Id
                            orderby voter.Id
                            select new { voter.Id, voter.Name, voter.RelativeName, voter.SerialNo, PhoneNumber = finalized ? null : voter.PhoneNumber,
                                voter.HouseholdId, address = household.HouseNumber })
            .Skip((selected - 1) * VoterPageSize).Take(VoterPageSize).ToListAsync();

        var voterIds = people.Select(x => x.Id).ToArray();
        var householdIds = people.Select(x => x.HouseholdId).Distinct().ToArray();
        var answers = finalized
            ? displayedItems.Select(item => new { item.Id, item.VoterId, item.HouseholdId, item.SchemeId, value = item.FinalValue })
            : from item in displayedItems
                      join mark in ownMarks on item.Id equals mark.ReviewItemId into marks
                      from mark in marks.DefaultIfEmpty()
                      select new { item.Id, item.VoterId, item.HouseholdId, item.SchemeId, value = mark == null ? null : mark.Value };
        var party = await answers.Where(x => x.VoterId.HasValue && voterIds.Contains(x.VoterId.Value))
            .ToDictionaryAsync(x => x.VoterId!.Value, x => new { x.Id, x.value });
        var schemes = await (from answer in answers
                             join scheme in db.Schemes on answer.SchemeId equals (int?)scheme.Id
                             where answer.HouseholdId.HasValue && householdIds.Contains(answer.HouseholdId.Value)
                             orderby scheme.Name, scheme.Id
                             select new { answer.HouseholdId, answer.Id, scheme.Name, scheme.TeluguName, answer.value }).ToListAsync();
        var byHousehold = schemes.ToLookup(x => x.HouseholdId);
        var voters = people.Select(person => new
        {
            person.Id, person.Name, person.RelativeName, person.SerialNo, person.address, person.PhoneNumber,
            party = party.GetValueOrDefault(person.Id),
            schemes = byHousehold[person.HouseholdId].Select(x => new { x.Id, x.Name, x.TeluguName, x.value })
        });

        await tx.CommitAsync();
        return Results.Ok(new { reviewId = review.Id, review.State, review.Round, submitted, total, marked, pageCount, unansweredPartyCount,
            unansweredSchemeCount, firstUnansweredPage, firstUnansweredVoterId, voters });
    }

    private static async Task<IResult> SaveFinalizedAnswers(int id, FinalizedAnswersInput input, HttpContext http,
        PlatformDb db, SignInManager<Account> signIn, TimeProvider clock, CancellationToken cancellation)
    {
        var actor = AuthApi.User(http).Account;
        if (!IsValidator(actor, id)) return Results.NotFound();
        if (!input.Confirmed || string.IsNullOrEmpty(input.CurrentPassword) || input.ReviewId <= 0)
            return Bad("Confirm the edits and enter your current password.");
        if (input.Changes is not { Length: >= 1 and <= MaxHouseholdSchemeItems + VoterPageSize } ||
            input.Changes.Any(x => x is null) || input.Changes.Select(x => x.ItemId).Distinct().Count() != input.Changes.Length)
            return Bad("Send a list of unique answers to update.");

        var check = await signIn.CheckPasswordSignInAsync(actor, input.CurrentPassword, lockoutOnFailure: true);
        if (check.IsLockedOut) return Results.StatusCode(429);
        if (!check.Succeeded) return Bad("The current password is incorrect.");

        await using var tx = await db.Database.BeginTransactionAsync(cancellation);
        await Lock(db, id);
        var current = await db.Users.FromSqlInterpolated($"""SELECT * FROM "AspNetUsers" WHERE "Id" = {actor.Id} FOR SHARE""")
            .AsNoTracking().SingleOrDefaultAsync(cancellation);
        if (current is not { IsEnabled: true } || !IsValidator(current, id) || current.SecurityStamp != actor.SecurityStamp)
            return Results.NotFound();

        var review = await Review(db, id);
        if (review?.State != ReviewState.Finalized || review.Id != input.ReviewId)
            return Conflict("The finalized voter list has changed. Refresh before editing again.");

        var ids = input.Changes.Select(x => x.ItemId).ToArray();
        var items = await db.ReviewItems.Where(item => item.ReviewId == review.Id && ids.Contains(item.Id) &&
            (item.VoterId != null || (item.HouseholdId != null && item.SchemeId != null))).ToDictionaryAsync(item => item.Id, cancellation);
        if (items.Count != ids.Length || input.Changes.Any(change => !Valid(items[change.ItemId], change.Value)))
            return Bad("One or more answers do not belong to the finalized list or have an invalid value.");
        if (input.Changes.Any(change => items[change.ItemId].FinalValue != change.PreviousValue &&
            items[change.ItemId].FinalValue != change.Value))
            return Conflict("Some answers have changed. Refresh the page and review them before saving.");

        var amendments = new List<FinalizedChange>();
        foreach (var change in input.Changes)
        {
            var item = items[change.ItemId];
            if (item.FinalValue == change.Value) continue;
            amendments.Add(new FinalizedChange(item.Id, change.Value, item.FinalValue));
            item.FinalValue = change.Value;
        }

        if (amendments.Count > 0)
        {
            AuthApi.Audit(db, actor.Id, "FinalizedAnswersUpdated", JsonSerializer.Serialize(new
            {
                villageId = id, reviewId = review.Id, changes = amendments
            }), clock.GetUtcNow());
            await db.SaveChangesAsync(cancellation);
        }
        await tx.CommitAsync(cancellation);
        return Results.NoContent();
    }

    private static async Task<IResult> SaveMarks(int id, MarksInput input, HttpContext http, PlatformDb db, TimeProvider clock)
    {
        var actor = AuthApi.User(http).Account;
        if (!IsValidator(actor, id)) return Results.NotFound();
        if (input.Marks is null || input.Marks.Length is < 1 or > PageSize ||
            input.Marks.Any(x => x is null) || input.Marks.Select(x => x.ItemId).Distinct().Count() != input.Marks.Length)
            return Bad("Save up to 100 unique answers at a time.");

        await using var tx = await db.Database.BeginTransactionAsync();
        await Lock(db, id);
        var review = await Review(db, id);
        if (review?.State != ReviewState.Validating || review.Round != input.Round ||
            await db.ReviewSubmissions.AnyAsync(x => x.ReviewId == review.Id && x.Round == review.Round && x.Role == actor.Role))
            return Conflict("This round is closed or has changed. Refresh the page.");
        var ids = input.Marks.Select(x => x.ItemId).ToArray();
        var items = await OpenItems(db, review).Where(x => ids.Contains(x.Id)).ToDictionaryAsync(x => x.Id);
        if (items.Count != ids.Length || input.Marks.Any(x => !Valid(items[x.ItemId], x.Value)))
            return Bad("One or more answers are invalid for this round.");
        if (input.Phones is not null && !await ApplyPhones(db, review.Id, input.Phones, clock))
            return Bad(InvalidPhones);

        var existing = await db.ReviewMarks.Where(x => ids.Contains(x.ReviewItemId) &&
            x.Role == actor.Role && x.Round == review.Round).ToDictionaryAsync(x => x.ReviewItemId);
        foreach (var mark in input.Marks)
        {
            if (!existing.TryGetValue(mark.ItemId, out var row))
            {
                row = new ReviewMark { ReviewItemId = mark.ItemId, Role = actor.Role, Round = review.Round };
                db.ReviewMarks.Add(row);
            }
            row.AuthorId = actor.Id;
            row.Value = mark.Value!;
        }

        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.NoContent();
    }

    private const string InvalidPhones = "Use a valid Indian mobile number or leave the field blank. Each voter can appear once per save.";

    private static async Task<IResult> ReadPhones(int id, int? page, HttpContext http, PlatformDb db)
    {
        if (!IsValidator(AuthApi.User(http).Account, id)) return Results.NotFound();
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        var review = await Review(db, id);
        if (review is null) return Results.NotFound();
        var voters = db.Voters.AsNoTracking().Where(voter => voter.ReviewId == review.Id);
        var pageCount = (await voters.CountAsync() + VoterPageSize - 1) / VoterPageSize;
        var selected = Math.Clamp(page ?? 1, 1, Math.Max(1, pageCount));
        var people = await (from voter in voters
                            join household in db.Households on voter.HouseholdId equals household.Id
                            orderby voter.Id
                            select new { voter.Id, voter.Name, voter.PhoneNumber, voter.VoiceCallConsentAt, address = household.HouseNumber })
            .Skip((selected - 1) * VoterPageSize).Take(VoterPageSize).ToListAsync();
        await tx.CommitAsync();
        return Results.Ok(new { page = selected, pageCount, people });
    }

    private static async Task<IResult> SavePhones(int id, PhonesInput input, HttpContext http, PlatformDb db, TimeProvider clock)
    {
        if (!IsValidator(AuthApi.User(http).Account, id)) return Results.NotFound();
        await using var tx = await db.Database.BeginTransactionAsync();
        await Lock(db, id);
        var review = await Review(db, id);
        if (review is null) return Results.NotFound();
        if (input.Phones is null || !await ApplyPhones(db, review.Id, input.Phones, clock)) return Bad(InvalidPhones);
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.NoContent();
    }

    private static async Task<bool> ApplyPhones(PlatformDb db, int reviewId, PhoneInput[] phones, TimeProvider clock)
    {
        if (phones.Length is < 1 or > VoterPageSize || phones.Any(x => x is null || x.PhoneNumber?.Length > 32) ||
            phones.Select(x => x.VoterId).Distinct().Count() != phones.Length) return false;
        var normalized = phones.ToDictionary(x => x.VoterId, x => string.IsNullOrWhiteSpace(x.PhoneNumber)
            ? null : BootstrapAdmin.NormalizePhone(x.PhoneNumber));
        if (phones.Any(x => normalized[x.VoterId] is null &&
            (x.VoiceCallConsent == true || !string.IsNullOrWhiteSpace(x.PhoneNumber)))) return false;
        var ids = normalized.Keys.ToArray();
        var voters = await db.Voters.Where(x => x.ReviewId == reviewId && ids.Contains(x.Id)).ToListAsync();
        if (voters.Count != ids.Length) return false;
        var byId = phones.ToDictionary(x => x.VoterId);
        foreach (var voter in voters)
        {
            var number = normalized[voter.Id];
            if (number != voter.PhoneNumber) voter.VoiceCallConsentAt = null;
            voter.PhoneNumber = number;
            if (byId[voter.Id].VoiceCallConsent is bool consent)
                voter.VoiceCallConsentAt = consent ? voter.VoiceCallConsentAt ?? clock.GetUtcNow() : null;
        }
        return true;
    }

    private static async Task<IResult> Submit(int id, RoundInput input, HttpContext http, PlatformDb db, TimeProvider clock)
    {
        var actor = AuthApi.User(http).Account;
        if (!IsValidator(actor, id)) return Results.NotFound();
        await using var tx = await db.Database.BeginTransactionAsync();
        await Lock(db, id);
        var review = await Review(db, id);
        if (review?.State != ReviewState.Validating || review.Round != input.Round)
            return Conflict("This round is closed or has changed.");
        if (await db.ReviewSubmissions.AnyAsync(x => x.ReviewId == review.Id && x.Round == review.Round && x.Role == actor.Role))
            return Conflict("You already submitted this round.");

        var items = OpenItems(db, review);
        var ownMarks = db.ReviewMarks.Where(mark => mark.Round == review.Round &&
            mark.Role == AccountRole.VillageHead && mark.AuthorId == actor.Id);
        if (await items.AnyAsync(item => !ownMarks.Any(mark => mark.ReviewItemId == item.Id)))
            return Conflict("Save an answer for every item before finalizing.");

        var now = clock.GetUtcNow();
        await items.ExecuteUpdateAsync(set => set.SetProperty(item => item.FinalValue, item =>
            ownMarks.Where(mark => mark.ReviewItemId == item.Id).Select(mark => mark.Value).FirstOrDefault()));
        db.ReviewSubmissions.Add(new ReviewSubmission
        {
            ReviewId = review.Id, Round = review.Round, Role = AccountRole.VillageHead,
            AuthorId = actor.Id, SubmittedAt = now
        });

        review.State = ReviewState.Finalized;
        review.FinalizedAt = now;
        Audit(db, http, "VillageFinalized", id, now);
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.NoContent();
    }

    internal static Task Lock(PlatformDb db, int village) =>
        db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(45120, {village})");

    private static Task<VillageReview?> Review(PlatformDb db, int id) => db.VillageReviews.SingleOrDefaultAsync(x => x.VillageId == id);
    private static IQueryable<ReviewItem> OpenItems(PlatformDb db, VillageReview review) =>
        db.ReviewItems.Where(x => x.ReviewId == review.Id && x.OpenRound == review.Round && x.FinalValue == null);

    private static bool IsAdmin(HttpContext http) => AuthApi.User(http).Account.Role == AccountRole.Admin;
    private static bool IsValidator(Account account, int id) => account.VillageId == id &&
        account.Role == AccountRole.VillageHead;
    private static bool Valid(ReviewItem item, string? value) => item.VoterId.HasValue
        ? value is "Green" or "Red" or "Neutral" or "Unknown" : value is "Yes" or "No" or "Unknown";
    private static void Audit(PlatformDb db, HttpContext http, string action, int target, DateTimeOffset now) =>
        AuthApi.Audit(db, AuthApi.User(http).Account.Id, action, target.ToString(), now);
    private static IResult Bad(string message) => Results.BadRequest(new { message });
    private static IResult Conflict(string message) => Results.Conflict(new { message });
    private static object ImportResult(VoterWorkbook.Parsed result) => new
    {
        result.Name, voters = result.Rows.Count, households = result.Rows.Select(x => x.HouseNumber).Distinct().Count(),
        errorCount = result.Errors.Count, warningCount = result.Warnings.Count,
        errors = result.Errors.Take(100), warnings = result.Warnings.Take(100)
    };

    internal sealed record SchemeInput(string? Name, string? TeluguName, bool Active = true);
    internal sealed record DeleteInput(string? VillageName);
    internal sealed record RoundInput(int Round);
    internal sealed record AnswerInput(int ItemId, string? Value);
    internal sealed record FinalizedChange(int ItemId, string? Value, string? PreviousValue);
    internal sealed record FinalizedAnswersInput(int ReviewId, bool Confirmed, string? CurrentPassword, FinalizedChange[]? Changes);
    internal sealed record MarksInput(int Round, AnswerInput[]? Marks, PhoneInput[]? Phones);
    internal sealed record PhoneInput(int VoterId, string? PhoneNumber, bool? VoiceCallConsent);
    internal sealed record PhonesInput(PhoneInput[]? Phones);
}
