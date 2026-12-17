using System.Data;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace PartyPlatform;

internal static class DemoSnapshot
{
    private const string Name = "telangana-demo-cloud-v1";
    private const string Action = "DemoSnapshotImported";
    private static readonly string[] ReviewFiles =
        ["demo-rangampet.xlsx", "demo-ksheerasagar.xlsx", "demo-kandugula.xlsx", "demo-vavilala.xlsx"];
    private const int SchemeCount = 3;

    internal static async Task<int> Export(PlatformDb db, IHostEnvironment environment)
    {
        var output = Environment.GetEnvironmentVariable("PARTY_PLATFORM_DEMO_EXPORT_FILE");
        var target = new NpgsqlConnectionStringBuilder(db.Database.GetDbConnection().ConnectionString);
        if (!environment.IsDevelopment() || target.Host is not ("localhost" or "127.0.0.1") ||
            target.Port != 55439 || target.Database != "party_platform" || string.IsNullOrEmpty(output))
            return Fail("Export requires the project-local Development database and PARTY_PLATFORM_DEMO_EXPORT_FILE.");

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        var areas = await (from review in db.VillageReviews.AsNoTracking()
                           join village in db.Villages on review.VillageId equals village.Id
                           join mandal in db.Mandals on village.MandalId equals mandal.Id
                           join district in db.Districts on mandal.DistrictId equals district.Id
                           where ReviewFiles.Contains(review.FileName) && village.Name.EndsWith(" (Demo)") &&
                               mandal.Name.EndsWith(" (Demo)") && district.Name.EndsWith(" (Demo)")
                           orderby review.Id
                           select new Area(district, mandal, village, review)).ToArrayAsync();
        if (areas.Select(x => x.Review.FileName).Distinct().Count() != ReviewFiles.Length)
            return Fail("The original four demo villages are required.");

        var reviews = areas.Select(x => x.Review.Id).ToArray();
        var households = await db.Households.AsNoTracking().Where(x => reviews.Contains(x.ReviewId)).ToArrayAsync();
        var sourceVoters = await db.Voters.AsNoTracking().Where(x => reviews.Contains(x.ReviewId)).ToArrayAsync();
        if (sourceVoters.Any(x => !x.Name.StartsWith("Demo ", StringComparison.Ordinal)))
            return Fail("A demo list contains a voter outside the generated fixture names.");
        var voters = sourceVoters.Select(x => new DemoVoter(x.Id, x.ReviewId, x.HouseholdId, x.SerialNo, x.Name, x.Age, x.Gender,
            x.PhoneNumber is { Length: 13 } phone && phone.StartsWith("+910000", StringComparison.Ordinal) &&
              phone[7..].All(char.IsAsciiDigit) ? phone : null)).ToArray();
        var items = await db.ReviewItems.AsNoTracking().Where(x => reviews.Contains(x.ReviewId))
            .Select(x => new Item(x.Id, x.ReviewId, x.VoterId, x.HouseholdId, x.SchemeId, x.OpenRound, x.FinalValue)).ToArrayAsync();
        var schemeIds = items.Where(x => x.SchemeId.HasValue).Select(x => x.SchemeId!.Value).Distinct().ToArray();
        var schemes = await db.Schemes.AsNoTracking().Where(x => schemeIds.Contains(x.Id)).ToArrayAsync();
        if (schemes.Length != SchemeCount) return Fail("The demo lists must reference the three demo schemes.");
        var ids = items.Select(x => x.Id).ToArray();
        var marks = await db.ReviewMarks.AsNoTracking().Where(x => ids.Contains(x.ReviewItemId) && x.Role == AccountRole.VillageHead)
            .Select(x => new Mark(x.ReviewItemId, x.Round, x.Value)).ToArrayAsync();
        var submissions = await db.ReviewSubmissions.AsNoTracking().Where(x => reviews.Contains(x.ReviewId) && x.Role == AccountRole.VillageHead)
            .Select(x => new Submission(x.ReviewId, x.Round, x.SubmittedAt)).ToArrayAsync();

        var villages = areas.Select(x => x.Village.Id).ToArray();
        var mandals = areas.Select(x => x.Mandal.Id).Distinct().ToArray();
        var districts = areas.Select(x => x.District.Id).Distinct().ToArray();
        var accounts = await db.Users.AsNoTracking()
            .Where(x => x.IsEnabled && x.PhoneNumber != null && x.PhoneNumber.StartsWith("+916000004") &&
                x.DisplayName.StartsWith("Demo ") && ((x.Role == AccountRole.VillageHead && villages.Contains(x.VillageId!.Value)) ||
                (x.Role == AccountRole.MandalHead && mandals.Contains(x.MandalId!.Value)) ||
                (x.Role == AccountRole.DistrictHead && districts.Contains(x.DistrictId!.Value))))
            .Select(x => new DemoAccount(x.DisplayName, x.PhoneNumber!, x.Role, x.DistrictId, x.MandalId, x.VillageId)).ToArrayAsync();
        if (accounts.Count(x => x.Role == AccountRole.VillageHead) != ReviewFiles.Length)
            return Fail("Each demo village must have its original enabled demo Village Head.");

        var snapshot = new Snapshot(Name, areas, schemes, households, voters, items, marks, submissions, accounts);
        await using var file = new FileStream(output, FileMode.CreateNew);
        await JsonSerializer.SerializeAsync(file, snapshot);
        Console.WriteLine($"Exported {voters.Length} demo voters, {schemes.Length} schemes, and {accounts.Length} scoped demo accounts.");
        return 0;
    }

    internal static async Task<int> Import(PlatformDb db, UserManager<Account> users, IHostEnvironment environment, TimeProvider clock)
    {
        var input = Environment.GetEnvironmentVariable("PARTY_PLATFORM_DEMO_IMPORT_FILE");
        if (!environment.IsStaging() || string.IsNullOrEmpty(input))
            return Fail("Import requires Staging and PARTY_PLATFORM_DEMO_IMPORT_FILE.");
        if ((await db.Database.GetPendingMigrationsAsync()).Any()) return Fail("Apply migrations before importing the demo.");

        await using var transaction = await db.Database.BeginTransactionAsync();
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(717202601)");
        if (await db.AuditEntries.AnyAsync(x => x.Action == Action && x.Target == Name))
        {
            Console.WriteLine("This demo snapshot was already imported.");
            return 0;
        }

        var password = Environment.GetEnvironmentVariable("PARTY_PLATFORM_DEMO_IMPORT_PASSWORD");
        if (string.IsNullOrWhiteSpace(password) || password.Length < AuthApi.MinimumPasswordLength)
            return Fail("Set PARTY_PLATFORM_DEMO_IMPORT_PASSWORD to a new temporary password for the scoped demo accounts.");
        await using var stream = File.OpenRead(input);
        var snapshot = await JsonSerializer.DeserializeAsync<Snapshot>(stream);
        if (snapshot is null || snapshot.Name != Name ||
            !snapshot.Areas.Select(x => x.Review.FileName).Order().SequenceEqual(ReviewFiles.Order()) ||
            snapshot.Schemes.Length != SchemeCount || snapshot.Schemes.Select(x => x.Name).Distinct().Count() != SchemeCount)
            return Fail("The file is not the supported Telangana demo snapshot.");

        var districtNames = snapshot.Areas.Select(x => x.District.Name).Distinct().ToArray();
        var schemeNames = snapshot.Schemes.Select(x => x.Name).ToArray();
        var phones = snapshot.Accounts.Select(x => x.Phone).ToArray();
        if (await db.Districts.AnyAsync(x => districtNames.Contains(x.Name)) ||
            await db.Users.AnyAsync(x => x.PhoneNumber != null && phones.Contains(x.PhoneNumber)))
            return Fail("A matching demo district or login already exists. The import did not change the database.");
        var existingSchemes = await db.Schemes.Where(x => schemeNames.Contains(x.Name)).ToListAsync();
        if (existingSchemes.GroupBy(x => x.Name).Any(group => group.Count() > 1) || existingSchemes.Any(existing =>
            !snapshot.Schemes.Any(x => x.Name == existing.Name && x.TeluguName == existing.TeluguName && x.Active == existing.Active)))
            return Fail("A scheme name already exists with different settings. The import did not change the database.");

        var districts = snapshot.Areas.Select(x => x.District).DistinctBy(x => x.Id).ToDictionary(x => x.Id, x =>
            new District { Name = x.Name, TeluguName = x.TeluguName, ConstituencyId = 1 });
        var schemes = snapshot.Schemes.ToDictionary(x => x.Id, x => existingSchemes.SingleOrDefault(scheme => scheme.Name == x.Name)
            ?? new Scheme { Name = x.Name, TeluguName = x.TeluguName, Active = x.Active });
        db.Districts.AddRange(districts.Values);
        db.Schemes.AddRange(schemes.Values.Where(x => x.Id == 0));
        await db.SaveChangesAsync();

        var mandals = snapshot.Areas.Select(x => x.Mandal).DistinctBy(x => x.Id).ToDictionary(x => x.Id, x =>
            new Mandal { Name = x.Name, TeluguName = x.TeluguName, DistrictId = districts[x.DistrictId].Id });
        db.Mandals.AddRange(mandals.Values);
        await db.SaveChangesAsync();
        var villages = snapshot.Areas.ToDictionary(x => x.Village.Id, x => new Village
            { Name = x.Village.Name, TeluguName = x.Village.TeluguName, MandalId = mandals[x.Village.MandalId].Id });
        db.Villages.AddRange(villages.Values);
        await db.SaveChangesAsync();

        var heads = new Dictionary<int, Guid>();
        var now = clock.GetUtcNow();
        foreach (var entry in snapshot.Accounts)
        {
            if (entry.Role is not (AccountRole.DistrictHead or AccountRole.MandalHead or AccountRole.VillageHead) ||
                !entry.Phone.StartsWith("+916000004", StringComparison.Ordinal) || !entry.Name.StartsWith("Demo ", StringComparison.Ordinal))
                return Fail("The snapshot contains an unsupported demo account.");
            var account = new Account
            {
                Id = Guid.NewGuid(), DisplayName = entry.Name, UserName = entry.Phone, PhoneNumber = entry.Phone, Role = entry.Role,
                DistrictId = entry.DistrictId is int district ? districts[district].Id : null,
                MandalId = entry.MandalId is int mandal ? mandals[mandal].Id : null,
                VillageId = entry.VillageId is int village ? villages[village].Id : null,
                TemporaryPasswordExpiresAt = now.AddHours(24),
            };
            if (!(await users.CreateAsync(account, password)).Succeeded) return Fail("A demo account could not be created.");
            if (entry.VillageId is int headVillage) heads.Add(headVillage, account.Id);
        }

        var reviews = snapshot.Areas.Select(x => x.Review).ToDictionary(x => x.Id, x => new VillageReview
        {
            VillageId = villages[x.VillageId].Id, FileName = x.FileName, ImportedAt = x.ImportedAt, State = x.State,
            Round = x.Round, FinalizedAt = x.FinalizedAt,
        });
        var authors = snapshot.Areas.ToDictionary(x => x.Review.Id, x => heads[x.Village.Id]);
        db.VillageReviews.AddRange(reviews.Values);
        await db.SaveChangesAsync();
        var households = snapshot.Households.ToDictionary(x => x.Id, x => new Household
            { ReviewId = reviews[x.ReviewId].Id, HouseNumber = x.HouseNumber });
        db.Households.AddRange(households.Values);
        await db.SaveChangesAsync();
        var voters = snapshot.Voters.ToDictionary(x => x.Id, x => new Voter
        {
            ReviewId = reviews[x.ReviewId].Id, HouseholdId = households[x.HouseholdId].Id, SerialNo = x.SerialNo,
            Name = x.Name, Age = x.Age, Gender = x.Gender, PhoneNumber = x.PhoneNumber,
        });
        db.Voters.AddRange(voters.Values);
        await db.SaveChangesAsync();
        var items = snapshot.Items.ToDictionary(x => x.Id, x => new ReviewItem
        {
            ReviewId = reviews[x.ReviewId].Id, VoterId = x.VoterId is int voter ? voters[voter].Id : null,
            HouseholdId = x.HouseholdId is int household ? households[household].Id : null,
            SchemeId = x.SchemeId is int scheme ? schemes[scheme].Id : null, OpenRound = x.OpenRound, FinalValue = x.FinalValue,
        });
        var itemAuthors = snapshot.Items.ToDictionary(x => x.Id, x => authors[x.ReviewId]);
        db.ReviewItems.AddRange(items.Values);
        await db.SaveChangesAsync();
        db.ReviewMarks.AddRange(snapshot.Marks.Select(x => new ReviewMark
            { ReviewItemId = items[x.ItemId].Id, Round = x.Round, Role = AccountRole.VillageHead, AuthorId = itemAuthors[x.ItemId], Value = x.Value }));
        db.ReviewSubmissions.AddRange(snapshot.Submissions.Select(x => new ReviewSubmission
            { ReviewId = reviews[x.ReviewId].Id, Round = x.Round, Role = AccountRole.VillageHead, AuthorId = authors[x.ReviewId], SubmittedAt = x.SubmittedAt }));
        db.AuditEntries.Add(new AuditEntry { Action = Action, Target = Name, OccurredAt = now });
        await db.SaveChangesAsync();
        await transaction.CommitAsync();
        Console.WriteLine($"Imported {voters.Count} demo voters and {snapshot.Accounts.Length} scoped demo accounts.");
        return 0;
    }

    private static int Fail(string message)
    {
        Console.Error.WriteLine(message);
        return 1;
    }

    private sealed record Snapshot(string Name, Area[] Areas, Scheme[] Schemes, Household[] Households, DemoVoter[] Voters,
        Item[] Items, Mark[] Marks, Submission[] Submissions, DemoAccount[] Accounts);
    private sealed record Area(District District, Mandal Mandal, Village Village, VillageReview Review);
    private sealed record DemoVoter(int Id, int ReviewId, int HouseholdId, string SerialNo, string Name, int? Age, string? Gender, string? PhoneNumber);
    private sealed record Item(int Id, int ReviewId, int? VoterId, int? HouseholdId, int? SchemeId, int OpenRound, string? FinalValue);
    private sealed record Mark(int ItemId, int Round, string Value);
    private sealed record Submission(int ReviewId, int Round, DateTimeOffset SubmittedAt);
    private sealed record DemoAccount(string Name, string Phone, AccountRole Role, int? DistrictId, int? MandalId, int? VillageId);
}
