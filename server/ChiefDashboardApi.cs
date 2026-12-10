using System.Data;
using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

internal static class ChiefDashboardApi
{
    private static readonly string[] AgeBands = ["18-29", "30-44", "45-59", "60-plus", "unspecified"];
    private static readonly string[] PartyStatuses = ["Green", "Red", "Neutral", "Unknown"];
    private static readonly string[] Genders = ["Female", "Male", "Other", "Unspecified"];
    private static readonly string[] FemaleValues = ["F", "FEMALE", "WOMAN", "WOMEN", "స్త్రీ", "మహిళ", "ఆడ"];
    private static readonly string[] MaleValues = ["M", "MALE", "MAN", "MEN", "పురుషుడు", "పురుష", "మగ"];
    private static readonly string[] OtherValues = ["O", "OTHER", "NON-BINARY", "NONBINARY", "TRANSGENDER", "TG", "ఇతర", "ఇతరులు"];
    private static readonly TimeSpan IndiaOffset = TimeSpan.FromMinutes(330);

    internal static void Map(WebApplication app)
    {
        app.MapGet("/api/chief/dashboard", Dashboard);
        app.MapPost("/api/chief/people/search", SearchPeople);
        app.MapGet("/api/chief/people/print", ChiefVoterPrint.Show);
    }

    private static async Task<IResult> SearchPeople(PeopleSearch search, HttpContext http,
        PlatformDb db, CancellationToken cancellation)
    {
        if (AuthApi.User(http).Account.Role != AccountRole.PartyChief)
            return Results.StatusCode(403);

        var term = search.Query?.Trim() ?? "";
        if (term.Length > 120 || (search.VillageId is null && term.Length < 2) || search.After < 0)
            return Bad("Enter two or more characters for a constituency search, up to 120 characters.");

        var villages = from village in db.Villages.AsNoTracking()
                       join mandal in db.Mandals on village.MandalId equals mandal.Id
                       join district in db.Districts on mandal.DistrictId equals district.Id
                       select new { village.Id, village.Name, village.TeluguName, mandal = mandal.Name, district = district.Name };
        var target = search.VillageId is int villageId
            ? await villages.SingleOrDefaultAsync(village => village.Id == villageId, cancellation) : null;
        if (search.VillageId.HasValue && target is null) return Results.NotFound();
        var finalized = target is not null && await db.VillageReviews.AnyAsync(review =>
            review.VillageId == target.Id && review.State == ReviewState.Finalized, cancellation);

        var people = from voter in db.Voters.AsNoTracking()
                     join review in db.VillageReviews on voter.ReviewId equals review.Id
                     where voter.Id > search.After && (!search.VillageId.HasValue || review.VillageId == search.VillageId)
                     select new { voter.Id, voter.Name, voter.PhoneNumber, voter.Age, review.VillageId };
        if (term.Length > 0)
        {
            var pattern = $"%{term.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_")}%";
            var digits = string.Concat(term.Where(char.IsAsciiDigit));
            var searchPhone = digits.Length >= 2 && term.All(c => char.IsAsciiDigit(c) || char.IsWhiteSpace(c) || c is '+' or '-' or '(' or ')');
            people = people.Where(row => EF.Functions.ILike(row.Name, pattern, "\\") ||
                (searchPhone && row.PhoneNumber != null && row.PhoneNumber.Contains(digits)));
        }

        const int pageSize = 30;
        var matches = await (from person in people
                             join village in villages on person.VillageId equals village.Id
                             orderby person.Id
                             select new { person.Id, person.Name, person.PhoneNumber, person.Age, village })
            .Take(pageSize + 1).ToListAsync(cancellation);
        return Results.Ok(new
        {
            village = target,
            finalized,
            people = matches.Take(pageSize),
            nextCursor = matches.Count > pageSize ? (int?)matches[pageSize - 1].Id : null
        });
    }

    private static async Task<IResult> Dashboard([AsParameters] DashboardFilters filter, HttpContext http,
        PlatformDb db, CancellationToken cancellation)
    {
        if (AuthApi.User(http).Account.Role != AccountRole.PartyChief)
            return Results.StatusCode(403);

        if (!ValidFilters(filter)) return Bad("Select valid filters and a valid finalized date range.");

        // All totals use one PostgreSQL snapshot, including concurrent finalizations.
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellation);
        var areas = await (from village in db.Villages.AsNoTracking()
                           join mandal in db.Mandals on village.MandalId equals mandal.Id
                           join district in db.Districts on mandal.DistrictId equals district.Id
                           select new
                           {
                               village.Id, village.Name, village.TeluguName,
                               district = new { district.Id, district.Name, district.TeluguName },
                               mandal = new { mandal.Id, mandal.Name, mandal.TeluguName, mandal.DistrictId }
                           }).OrderBy(x => x.Name).ThenBy(x => x.Id).ToListAsync(cancellation);
        var districts = areas.Select(x => x.district).Distinct().OrderBy(x => x.Name);
        var mandals = areas.Select(x => x.mandal).Distinct().OrderBy(x => x.Name);
        var schemes = await db.Schemes.AsNoTracking().OrderBy(x => x.Name).ThenBy(x => x.Id)
            .Select(x => new { x.Id, x.Name, x.TeluguName }).ToListAsync(cancellation);

        var scoped = areas.Where(area =>
            (!filter.DistrictId.HasValue || area.district.Id == filter.DistrictId) &&
            (!filter.MandalId.HasValue || area.mandal.Id == filter.MandalId) &&
            (!filter.VillageId.HasValue || area.Id == filter.VillageId)).ToArray();
        if ((scoped.Length == 0 && (filter.DistrictId.HasValue || filter.MandalId.HasValue || filter.VillageId.HasValue)) ||
            (filter.SchemeId.HasValue && !schemes.Any(x => x.Id == filter.SchemeId)))
            return Bad("Select a village, area, or scheme that is available.");

        var villageIds = scoped.Select(x => x.Id).ToArray();
        var reviews = db.VillageReviews.AsNoTracking().Where(x => villageIds.Contains(x.VillageId));
        var states = await reviews.Select(x => new { x.VillageId, x.State, x.FinalizedAt })
            .ToDictionaryAsync(x => x.VillageId, cancellation);
        var finalized = FinalizedReviews(reviews, filter);
        var includedIds = (await finalized.Select(x => x.VillageId).ToListAsync(cancellation)).ToHashSet();
        var schemeAnswers = SchemeAnswers(db);
        var voters = FilterVoters(db, finalized, filter);

        var partyByVillage = await voters.GroupBy(x => new { x.VillageId, x.Status })
            .Select(x => new { x.Key.VillageId, Status = x.Key.Status!, count = x.Count() }).ToListAsync(cancellation);
        var party = partyByVillage.GroupBy(x => x.Status)
            .Select(x => new Count(x.Key, x.Sum(y => y.count))).ToArray();
        var partyLookup = partyByVillage.ToLookup(x => x.VillageId);
        var age = await voters.GroupBy(x => new { x.AgeBand, x.Status }).Select(x =>
            new PartyBreakdown(x.Key.AgeBand, x.Key.Status!, x.Count())).ToListAsync(cancellation);
        var gender = await voters.GroupBy(x => x.Gender).Select(x => new Count(x.Key, x.Count())).ToListAsync(cancellation);
        var householdCount = await voters.Select(x => x.HouseholdId).Distinct().CountAsync(cancellation);
        var beneficiaries = await (from voter in voters
                                   join answer in schemeAnswers on (int?)voter.HouseholdId equals answer.HouseholdId
                                   where answer.FinalValue == "Yes"
                                   group voter by answer.SchemeId!.Value into groupByScheme
                                   select new
                                   {
                                       schemeId = groupByScheme.Key, voters = groupByScheme.Count(),
                                       households = groupByScheme.Select(x => x.HouseholdId).Distinct().Count()
                                   }).ToListAsync(cancellation);
        await transaction.CommitAsync(cancellation);

        return Results.Ok(new
        {
            options = new { districts, mandals, villages = areas.Select(x => new { x.Id, x.Name, x.TeluguName,
                districtId = x.district.Id, mandalId = x.mandal.Id }), schemes },
            totalVillages = scoped.Length,
            finalizedVillages = includedIds.Count,
            voterCount = party.Sum(x => x.Total),
            householdCount,
            party, age, gender, beneficiaries,
            villages = scoped.Select(x => new
            {
                x.Id, x.Name, x.TeluguName, x.district, x.mandal,
                state = states.GetValueOrDefault(x.Id)?.State,
                finalizedAt = states.GetValueOrDefault(x.Id)?.FinalizedAt,
                included = includedIds.Contains(x.Id),
                party = partyLookup[x.Id].Select(y => new Count(y.Status, y.count))
            })
        });
    }

    internal static bool ValidFilters(DashboardFilters filter) => !((filter.SchemeId.HasValue && filter.NoScheme == true) ||
            (filter.AgeBand is not null && !AgeBands.Contains(filter.AgeBand)) ||
            (filter.Gender is not null && !Genders.Contains(filter.Gender)) ||
            (filter.Status is not null && !PartyStatuses.Contains(filter.Status)) ||
            filter.From > filter.To || filter.From == DateOnly.MinValue || filter.To == DateOnly.MaxValue);

    internal static IQueryable<VillageReview> FinalizedReviews(IQueryable<VillageReview> reviews, DashboardFilters filter)
    {
        var from = filter.From is DateOnly fromDay ? StartOfDayUtc(fromDay) : (DateTimeOffset?)null;
        var until = filter.To is DateOnly toDay ? StartOfDayUtc(toDay.AddDays(1)) : (DateTimeOffset?)null;
        var finalized = reviews.Where(x => x.State == ReviewState.Finalized);
        if (from.HasValue) finalized = finalized.Where(x => x.FinalizedAt >= from.Value);
        if (until.HasValue) finalized = finalized.Where(x => x.FinalizedAt < until.Value);
        return finalized;
    }

    internal static IQueryable<FilteredVoter> FilterVoters(PlatformDb db, IQueryable<VillageReview> finalized, DashboardFilters filter)
    {
        var schemeAnswers = SchemeAnswers(db);
        var voters = from review in finalized
                     join voter in db.Voters.AsNoTracking() on review.Id equals voter.ReviewId
                     join partyAnswer in db.ReviewItems.AsNoTracking() on (int?)voter.Id equals partyAnswer.VoterId
                     where partyAnswer.ReviewId == review.Id && partyAnswer.FinalValue != null
                     let genderCode = (voter.Gender ?? "").Trim().ToUpper()
                     select new FilteredVoter
                     {
                         Id = voter.Id, Name = voter.Name, PhoneNumber = voter.PhoneNumber, VoiceCallConsentAt = voter.VoiceCallConsentAt, VillageId = review.VillageId,
                         HouseholdId = voter.HouseholdId, Status = partyAnswer.FinalValue,
                         AgeBand = !voter.Age.HasValue ? "unspecified" : voter.Age < 30 ? "18-29" :
                             voter.Age < 45 ? "30-44" : voter.Age < 60 ? "45-59" : "60-plus",
                         Gender = FemaleValues.Contains(genderCode) ? "Female" : MaleValues.Contains(genderCode) ? "Male" :
                             OtherValues.Contains(genderCode) ? "Other" : "Unspecified"
                     };

        if (filter.Status is not null) voters = voters.Where(x => x.Status == filter.Status);
        if (filter.AgeBand is not null) voters = voters.Where(x => x.AgeBand == filter.AgeBand);
        if (filter.Gender is not null) voters = voters.Where(x => x.Gender == filter.Gender);
        if (filter.SchemeId.HasValue)
            voters = voters.Where(x => schemeAnswers.Any(answer => answer.HouseholdId == x.HouseholdId &&
                answer.SchemeId == filter.SchemeId && answer.FinalValue == "Yes"));
        if (filter.NoScheme == true)
            voters = voters.Where(x => schemeAnswers.Any(answer => answer.HouseholdId == x.HouseholdId) &&
                !schemeAnswers.Any(answer => answer.HouseholdId == x.HouseholdId &&
                    (answer.FinalValue == null || answer.FinalValue != "No")));

        return voters;
    }

    private static IQueryable<ReviewItem> SchemeAnswers(PlatformDb db) =>
        db.ReviewItems.AsNoTracking().Where(x => x.SchemeId.HasValue && x.HouseholdId.HasValue);

    internal sealed class FilteredVoter
    {
        public int Id { get; init; }
        public string Name { get; init; } = "";
        public string? PhoneNumber { get; init; }
        public DateTimeOffset? VoiceCallConsentAt { get; init; }
        public int VillageId { get; init; }
        public int HouseholdId { get; init; }
        public string? Status { get; init; }
        public string AgeBand { get; init; } = "";
        public string Gender { get; init; } = "";
    }

    private static DateTimeOffset StartOfDayUtc(DateOnly date) =>
        new DateTimeOffset(date.ToDateTime(TimeOnly.MinValue), IndiaOffset).ToUniversalTime();

    private static IResult Bad(string message) => Results.BadRequest(new { message });

    internal sealed class DashboardFilters
    {
        public int? DistrictId { get; init; }
        public int? MandalId { get; init; }
        public int? VillageId { get; init; }
        public int? SchemeId { get; init; }
        public bool? NoScheme { get; init; }
        public string? AgeBand { get; init; }
        public string? Gender { get; init; }
        public string? Status { get; init; }
        public DateOnly? From { get; init; }
        public DateOnly? To { get; init; }
    }
    private sealed record Count(string Value, int Total);
    private sealed record PartyBreakdown(string AgeBand, string Status, int Total);
    private sealed record PeopleSearch(int? VillageId, string? Query, int After);
}
