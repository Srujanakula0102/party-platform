using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace PartyPlatform;

internal static class LocalDemoData
{
    private const string SeedName = "telangana-demo-v1";
    private const string SeedAction = "LocalDemoSeeded";
    private const string ExpansionName = "telangana-demo-expansion-v1";
    private const string AdditionalVotersName = "telangana-demo-voters-30-v1";
    private const string LoginPrefix = "+916000004";
    private const string Suffix = " (Demo)";

    private static readonly DemoVillage[] Villages =
    [
        new("Siddipet", "సిద్దిపేట", "Gajwel", "గజ్వేల్", "Rangampet", "రంగంపేట", null, 0),
        new("Siddipet", "సిద్దిపేట", "Mulugu", "ములుగు", "Ksheerasagar", "క్షీరసాగర్", ReviewState.Ready, 12),
        new("Karimnagar", "కరీంనగర్", "Huzurabad", "హుజూరాబాద్", "Kandugula", "కందుగుల", ReviewState.Validating, 12),
        new("Karimnagar", "కరీంనగర్", "Jammikunta", "జమ్మికుంట", "Vavilala", "వావిలాల", ReviewState.Finalized, 36),
    ];

    private static readonly string[] FirstNames =
        ["Anusha", "Naveen", "Lakshmi", "Ravi", "Kavitha", "Mahesh", "Divya", "Sai", "Bhavani"];
    private static readonly string[] PartyValues = ["Green", "Neutral", "Green", "Red"];

    internal static async Task<int> SeedAsync(PlatformDb db, UserManager<Account> users, IHostEnvironment environment,
        TimeProvider clock, string command)
    {
        if (!environment.IsDevelopment() || db.Database.GetDbConnection() is not NpgsqlConnection connection)
            return Fail("Demo seeding requires the local Development environment.");
        var target = new NpgsqlConnectionStringBuilder(connection.ConnectionString);
        if (target.Host is not ("127.0.0.1" or "localhost") || target.Port != 55439 || target.Database != "party_platform")
            return Fail("Demo seeding is restricted to the project-local party_platform database on port 55439.");
        if ((await db.Database.GetPendingMigrationsAsync()).Any())
            return Fail("Apply the existing migrations to the local database before seeding.");

        await using var transaction = await db.Database.BeginTransactionAsync();
        // Share the account creation lock with the Admin API and bootstrap command.
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(717202601)");
        var seeded = await db.AuditEntries.AnyAsync(row => row.Action == SeedAction && row.Target == SeedName);
        if (command is "extend-local-demo" or "add-local-demo-voters")
        {
            if (!seeded) return Fail("Run seed-local-demo before extending the Telangana demo.");
            var addingVoters = command == "add-local-demo-voters";
            var batch = addingVoters ? AdditionalVotersName : ExpansionName;
            if (await db.AuditEntries.AnyAsync(row => row.Action == SeedAction && row.Target == batch))
            {
                Console.WriteLine("This demo voter batch was already added. Existing edits and deletions were preserved.");
                return 0;
            }
            if (addingVoters && !await db.AuditEntries.AnyAsync(row => row.Action == SeedAction && row.Target == ExpansionName))
                return Fail("Run extend-local-demo before adding the next demo voter batch.");

            var result = await ExtendAsync(db, users, clock.GetUtcNow(), batch, addingVoters);
            if (result != 0) return result;
            await transaction.CommitAsync();
            return 0;
        }

        if (seeded)
        {
            Console.WriteLine("The Telangana demo was already seeded. Existing edits and deletions were preserved.");
            return 0;
        }

        var password = Environment.GetEnvironmentVariable("PARTY_PLATFORM_DEMO_TEMP_PASSWORD");
        if (string.IsNullOrWhiteSpace(password) || password.Length < AuthApi.MinimumPasswordLength)
            return Fail("Set PARTY_PLATFORM_DEMO_TEMP_PASSWORD to a temporary password for the demo accounts.");
        if (await db.Users.AnyAsync(user => user.PhoneNumber != null && user.PhoneNumber.StartsWith(LoginPrefix)) ||
            await db.Districts.AnyAsync(row => row.Name == "Siddipet (Demo)" || row.Name == "Karimnagar (Demo)") ||
            await db.Schemes.AnyAsync(row => row.Name.StartsWith("Demo: Telangana")))
            return Fail("A demo name or login number is already in use. No records were changed.");

        var now = clock.GetUtcNow();
        var districts = new Dictionary<string, District>();
        var schemes = new[]
        {
            new Scheme { Name = "Demo: Telangana education support", TeluguName = "నమూనా: విద్యా సహాయం", Active = false },
            new Scheme { Name = "Demo: Telangana housing support", TeluguName = "నమూనా: గృహ సహాయం", Active = false },
            new Scheme { Name = "Demo: Telangana pension support", TeluguName = "నమూనా: పింఛను సహాయం", Active = false },
        };
        db.Schemes.AddRange(schemes);
        await db.SaveChangesAsync();

        var created = new List<Account>();
        async Task<Account> AddAccount(int number, string name, AccountRole role, int? areaId = null)
        {
            var phone = LoginPrefix + number.ToString("D3", System.Globalization.CultureInfo.InvariantCulture);
            var account = new Account
            {
                Id = Guid.NewGuid(), DisplayName = "Demo " + name, Role = role,
                PhoneNumber = phone, UserName = phone, TemporaryPasswordExpiresAt = now.AddHours(24),
                DistrictId = role == AccountRole.DistrictHead ? areaId : null,
                MandalId = role == AccountRole.MandalHead ? areaId : null,
                VillageId = role == AccountRole.VillageHead ? areaId : null,
            };
            var result = await users.CreateAsync(account, password);
            if (!result.Succeeded)
                throw new InvalidOperationException(string.Join("; ", result.Errors.Select(error => error.Description)));
            created.Add(account);
            return account;
        }

        await AddAccount(1, "Admin", AccountRole.Admin);
        if (!await db.Users.AnyAsync(row => row.Role == AccountRole.PartyChief && row.IsEnabled))
            await AddAccount(2, "Party Chief", AccountRole.PartyChief);

        for (var index = 0; index < Villages.Length; index++)
        {
            var fixture = Villages[index];
            if (!districts.TryGetValue(fixture.District, out var district))
            {
                district = new District { Name = fixture.District + Suffix, TeluguName = fixture.DistrictTelugu + " (నమూనా)", ConstituencyId = 1 };
                districts.Add(fixture.District, district);
                db.Districts.Add(district);
                await db.SaveChangesAsync();
                await AddAccount(10 + index, fixture.District + " District Head", AccountRole.DistrictHead, district.Id);
            }

            var mandal = new Mandal { DistrictId = district.Id, Name = fixture.Mandal + Suffix, TeluguName = fixture.MandalTelugu + " (నమూనా)" };
            db.Mandals.Add(mandal);
            await db.SaveChangesAsync();
            var village = new Village { MandalId = mandal.Id, Name = fixture.Village + Suffix, TeluguName = fixture.VillageTelugu + " (నమూనా)" };
            db.Villages.Add(village);
            await db.SaveChangesAsync();
            await AddAccount(20 + index, fixture.Mandal + " Mandal Head", AccountRole.MandalHead, mandal.Id);
            var head = await AddAccount(30 + index, fixture.Village + " Village Head", AccountRole.VillageHead, village.Id);
            await AddReview(db, village, fixture, schemes, head.Id, now);
        }

        db.AuditEntries.Add(new AuditEntry { Action = SeedAction, Target = SeedName, OccurredAt = now });
        await db.SaveChangesAsync();
        await transaction.CommitAsync();
        Console.WriteLine($"Seeded {districts.Count} districts, {Villages.Length} mandals and villages, " +
            $"{Villages.Sum(village => village.VoterCount)} voters, {schemes.Length} schemes, and {created.Count} demo logins.");
        foreach (var account in created) Console.WriteLine($"{account.DisplayName} | {account.PhoneNumber}");
        if (!created.Any(row => row.Role == AccountRole.PartyChief))
            Console.WriteLine("Use the existing Party Chief account. Its role and credentials were preserved.");
        return 0;
    }

    private static async Task<int> ExtendAsync(PlatformDb db, UserManager<Account> users, DateTimeOffset now,
        string batch, bool addingVoters)
    {
        var schemes = await db.Schemes.Where(row => row.Name == "Demo: Telangana education support" ||
            row.Name == "Demo: Telangana housing support" || row.Name == "Demo: Telangana pension support")
            .OrderBy(row => row.Id).ToArrayAsync();
        if (schemes.Length != 3) return Fail("The three original demo schemes are required.");

        var temporaryPassword = Environment.GetEnvironmentVariable("PARTY_PLATFORM_DEMO_TEMP_PASSWORD");
        var renewed = new List<string>();
        var summaries = new List<string>();
        foreach (var (fixture, index) in Villages.Select((fixture, index) => (fixture, index)))
        {
            var village = await (from row in db.Villages
                                 join mandal in db.Mandals on row.MandalId equals mandal.Id
                                 join district in db.Districts on mandal.DistrictId equals district.Id
                                 where row.Name == fixture.Village + Suffix && mandal.Name == fixture.Mandal + Suffix &&
                                     district.Name == fixture.District + Suffix
                                 select row).SingleOrDefaultAsync();
            if (village is null) return Fail($"The original {fixture.Village} demo village is required.");
            await db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(45120, {village.Id})");

            var login = LoginPrefix + (30 + index).ToString("D3", System.Globalization.CultureInfo.InvariantCulture);
            var head = await db.Users.SingleOrDefaultAsync(row => row.Role == AccountRole.VillageHead &&
                row.VillageId == village.Id && row.IsEnabled);
            if (head is null || head.UserName != login || head.DisplayName != $"Demo {fixture.Village} Village Head")
                return Fail($"The original enabled {fixture.Village} demo Village Head is required.");
            if (!addingVoters && head.TemporaryPasswordExpiresAt <= now)
            {
                if (string.IsNullOrWhiteSpace(temporaryPassword) || temporaryPassword.Length < AuthApi.MinimumPasswordLength)
                    return Fail("Set PARTY_PLATFORM_DEMO_TEMP_PASSWORD to renew the expired demo Village Head logins.");
                var reset = await AuthApi.SetTemporaryPassword(users, head, temporaryPassword, now);
                if (!reset.Succeeded) return Fail($"Could not renew the demo login for {fixture.Village}.");
                await AuthApi.Revoke(db, head.Id, now);
                renewed.Add(login);
            }

            var fileName = $"demo-{fixture.Village.ToLowerInvariant()}.xlsx";
            var review = await db.VillageReviews.SingleOrDefaultAsync(row => row.VillageId == village.Id);
            if (review is null && fixture.State is null && !addingVoters)
            {
                review = new VillageReview { VillageId = village.Id, FileName = fileName, ImportedAt = now,
                    State = ReviewState.Validating, Round = 1 };
                db.VillageReviews.Add(review);
                await db.SaveChangesAsync();
            }
            if (review is null || review.FileName != fileName)
                return Fail($"The original {fixture.Village} demo voter list is required.");

            var newVoters = await AddSampleVoters(db, review, schemes, head.Id,
                addingVoters ? 15 : 4, addingVoters ? "DEMO-MORE" : "DEMO-EXTRA");
            var phones = addingVoters ? newVoters : await db.Voters.Where(row => row.ReviewId == review.Id &&
                row.PhoneNumber == null && row.VoiceCallConsentAt == null && row.Name.StartsWith("Demo ")).ToListAsync();
            if (phones.Any(row => row.Id > 999999)) return Fail("A demo voter ID exceeds the test phone range.");
            foreach (var voter in phones) voter.PhoneNumber = FormattableString.Invariant($"+910000{voter.Id:D6}");
            summaries.Add($"{village.Name} | {review.State} | {newVoters.Count} added | {phones.Count} test phones");
        }

        db.AuditEntries.Add(new AuditEntry { Action = SeedAction, Target = batch, OccurredAt = now });
        await db.SaveChangesAsync();
        foreach (var summary in summaries) Console.WriteLine(summary);
        foreach (var login in renewed) Console.WriteLine($"Renewed temporary demo login | {login}");
        return 0;
    }

    private static async Task<List<Voter>> AddSampleVoters(PlatformDb db, VillageReview review, Scheme[] schemes, Guid headId,
        int householdCount, string housePrefix)
    {
        var households = Enumerable.Range(1, householdCount).Select(index => new Household
        {
            ReviewId = review.Id, HouseNumber = $"{housePrefix}-{index:D2}",
        }).ToArray();
        db.Households.AddRange(households);
        await db.SaveChangesAsync();

        var serials = await db.Voters.Where(row => row.ReviewId == review.Id).Select(row => row.SerialNo).ToListAsync();
        var lastSerial = serials.Select(serial => int.TryParse(serial, out var number) ? number : 0).DefaultIfEmpty().Max();
        var voters = Enumerable.Range(0, households.Length * 2).Select(index => new Voter
        {
            ReviewId = review.Id, HouseholdId = households[index / 2].Id,
            SerialNo = FormattableString.Invariant($"{lastSerial + index + 1}"),
            Name = $"Demo {FirstNames[index % FirstNames.Length]} {lastSerial + index + 1}",
            Age = Random.Shared.Next(18, 79), Gender = index % 2 == 0 ? "Female" : "Male",
        }).ToList();
        db.Voters.AddRange(voters);
        await db.SaveChangesAsync();

        var round = Math.Max(1, review.Round);
        string[] choices = ["Red", "Green", "Neutral"];
        // Include each status in every village, then vary the rest of the distribution.
        var statuses = Enumerable.Range(0, voters.Count)
            .Select(index => index < choices.Length ? choices[index] : choices[Random.Shared.Next(choices.Length)]).ToArray();
        Random.Shared.Shuffle(statuses);
        var answers = voters.Select((voter, index) =>
                (Item: new ReviewItem { ReviewId = review.Id, OpenRound = round, VoterId = voter.Id }, Value: statuses[index]))
            .Concat(from household in households
                    from scheme in schemes
                    select (Item: new ReviewItem { ReviewId = review.Id, OpenRound = round, HouseholdId = household.Id, SchemeId = scheme.Id },
                        Value: Random.Shared.Next(2) == 0 ? "Yes" : "No")).ToArray();
        foreach (var (item, value) in answers)
        {
            if (review.State == ReviewState.Finalized) item.FinalValue = value;
            db.ReviewItems.Add(item);
        }
        await db.SaveChangesAsync();
        db.ReviewMarks.AddRange(answers.Select(answer => new ReviewMark
        {
            ReviewItemId = answer.Item.Id, Round = round, Role = AccountRole.VillageHead, AuthorId = headId, Value = answer.Value,
        }));
        return voters;
    }

    private static async Task AddReview(PlatformDb db, Village village, DemoVillage fixture, Scheme[] schemes,
        Guid headId, DateTimeOffset now)
    {
        if (fixture.State is not ReviewState state) return;
        var review = new VillageReview
        {
            VillageId = village.Id, State = state, Round = state == ReviewState.Ready ? 0 : 1,
            ImportedAt = now.AddHours(-1), FinalizedAt = state == ReviewState.Finalized ? now : null,
            FileName = $"demo-{fixture.Village.ToLowerInvariant()}.xlsx",
        };
        db.VillageReviews.Add(review);
        await db.SaveChangesAsync();
        var households = Enumerable.Range(1, fixture.VoterCount / 2)
            .Select(n => new Household { ReviewId = review.Id, HouseNumber = $"DEMO-{n:D2}" }).ToArray();
        db.Households.AddRange(households);
        await db.SaveChangesAsync();
        var voters = Enumerable.Range(0, fixture.VoterCount).Select(index => new Voter
        {
            ReviewId = review.Id, HouseholdId = households[index / 2].Id, SerialNo = (index + 1).ToString(),
            Name = $"Demo {FirstNames[index % FirstNames.Length]} {index + 1}",
            Age = 19 + (index * 9 % 57), Gender = index % 2 == 0 ? "Female" : "Male",
        }).ToArray();
        db.Voters.AddRange(voters);
        await db.SaveChangesAsync();
        var items = voters.Select((row, index) => (Item: new ReviewItem { ReviewId = review.Id, VoterId = row.Id },
                Value: PartyValues[index % PartyValues.Length]))
            .Concat(from house in households.Select((row, index) => (row, index))
                    from scheme in schemes.Select((row, index) => (row, index))
                    select (Item: new ReviewItem { ReviewId = review.Id, HouseholdId = house.row.Id, SchemeId = scheme.row.Id },
                        Value: (house.index + scheme.index) % 3 == 0 ? "Yes" : "No")).ToArray();
        foreach (var (item, value) in items)
        {
            if (state == ReviewState.Finalized) item.FinalValue = value;
            db.ReviewItems.Add(item);
        }
        await db.SaveChangesAsync();

        if (state == ReviewState.Finalized)
        {
            db.ReviewMarks.AddRange(items.Select(row => new ReviewMark
            {
                ReviewItemId = row.Item.Id, Round = 1, Role = AccountRole.VillageHead, AuthorId = headId, Value = row.Value,
            }));
            db.ReviewSubmissions.Add(new ReviewSubmission
            {
                ReviewId = review.Id, Round = 1, Role = AccountRole.VillageHead, AuthorId = headId, SubmittedAt = now,
            });
        }
    }

    private static int Fail(string message)
    {
        Console.Error.WriteLine(message);
        return 1;
    }

    private sealed record DemoVillage(string District, string DistrictTelugu, string Mandal, string MandalTelugu,
        string Village, string VillageTelugu, ReviewState? State, int VoterCount);
}
