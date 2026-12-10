using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

internal static class AdminApi
{
    internal static void Map(WebApplication app)
    {
        var admin = app.MapGroup("/api/admin");
        admin.AddEndpointFilter(async (context, next) =>
            AuthApi.User(context.HttpContext).Account.Role == AccountRole.Admin
                ? await next(context) : Results.StatusCode(403));

        admin.MapGet("/setup", async (PlatformDb db) => Results.Ok(new
        {
            districts = await db.Districts.OrderBy(x => x.Name).ToListAsync(),
            mandals = await db.Mandals.OrderBy(x => x.Name).ToListAsync(),
            villages = await db.Villages.OrderBy(x => x.Name).ToListAsync(),
            accounts = await db.Users.Where(x => x.Role != AccountRole.VillagePresident).OrderBy(x => x.DisplayName).Select(x => new
            { x.Id, x.DisplayName, x.PhoneNumber, x.Role, x.IsEnabled, x.DistrictId, x.MandalId, x.VillageId }).ToListAsync()
        }));
        admin.MapPost("/areas/{kind}/{id:int?}", SaveArea);
        admin.MapPost("/areas/{kind}/{id:int}/delete", DeleteArea);
        admin.MapPost("/accounts/{id:guid?}", SaveAccount);
        admin.MapPost("/accounts/{id:guid}/reset", Reset);
        BrandingApi.MapAdmin(admin);
    }

    private static async Task<IResult> DeleteArea(string kind, int id, DeleteAreaRequest input, HttpContext http,
        PlatformDb db, TimeProvider clock)
    {
        await using var tx = await db.Database.BeginTransactionAsync();
        if (kind == "village") await VillageApi.Lock(db, id);
        object? area = kind switch
        {
            "district" => await db.Districts.FindAsync(id),
            "mandal" => await db.Mandals.FindAsync(id),
            "village" => await db.Villages.FindAsync(id),
            _ => null,
        };
        if (area is null) return Results.NotFound();

        var (name, teluguName) = area switch
        {
            District district => (district.Name, district.TeluguName),
            Mandal mandal => (mandal.Name, mandal.TeluguName),
            Village village => (village.Name, village.TeluguName),
            _ => throw new InvalidOperationException("Unexpected area type."),
        };
        var confirmedName = input.Name?.Trim();
        if (string.IsNullOrEmpty(confirmedName) || (confirmedName != name && confirmedName != teluguName))
            return Bad("Type the exact area name to confirm deletion.");

        var blocker = kind switch
        {
            "district" when await db.Mandals.AnyAsync(x => x.DistrictId == id) => "Move or delete this district's mandals first.",
            "mandal" when await db.Villages.AnyAsync(x => x.MandalId == id) => "Move or delete this mandal's villages first.",
            "village" when await db.VillageReviews.AnyAsync(x => x.VillageId == id) => "Remove the village's imported batch from the Villages page first.",
            _ => null,
        };
        if (blocker is not null) return Results.Conflict(new { message = blocker });

        var accounts = kind switch
        {
            "district" => db.Users.Where(x => x.DistrictId == id),
            "mandal" => db.Users.Where(x => x.MandalId == id),
            _ => db.Users.Where(x => x.VillageId == id),
        };
        if (await accounts.AnyAsync())
            return Results.Conflict(new { message = "Reassign the accounts linked to this area before deleting it. Disabled accounts are included." });

        db.Remove(area);
        AuthApi.Audit(db, AuthApi.User(http).Account.Id, "AreaDeleted", $"{kind}:{id}", clock.GetUtcNow());
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.NoContent();
    }

    private static async Task<IResult> SaveArea(string kind, int? id, AreaRequest input, HttpContext http,
        PlatformDb db, TimeProvider clock)
    {
        var name = input.Name?.Trim();
        var telugu = input.TeluguName?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 120 || telugu?.Length > 120)
            return Bad("Use an area name of 1–120 characters.");

        object area;
        switch (kind)
        {
            case "district":
                var district = id.HasValue ? await db.Districts.FindAsync(id.Value) : new District { Name = name, ConstituencyId = 1 };
                if (district is null) return Results.NotFound();
                district.Name = name;
                district.TeluguName = telugu;
                if (!id.HasValue) db.Districts.Add(district);
                area = district;
                break;
            case "mandal":
                if (!await db.Districts.AnyAsync(x => x.Id == input.ParentId)) return Bad("Select a valid district.");
                var mandal = id.HasValue ? await db.Mandals.FindAsync(id.Value) : new Mandal { Name = name };
                if (mandal is null) return Results.NotFound();
                mandal.DistrictId = input.ParentId!.Value;
                mandal.Name = name;
                mandal.TeluguName = telugu;
                if (!id.HasValue) db.Mandals.Add(mandal);
                area = mandal;
                break;
            case "village":
                if (!await db.Mandals.AnyAsync(x => x.Id == input.ParentId)) return Bad("Select a valid mandal.");
                var village = id.HasValue ? await db.Villages.FindAsync(id.Value) : new Village { Name = name };
                if (village is null) return Results.NotFound();
                village.MandalId = input.ParentId!.Value;
                village.Name = name;
                village.TeluguName = telugu;
                if (!id.HasValue) db.Villages.Add(village);
                area = village;
                break;
            default:
                return Results.NotFound();
        }

        var actor = AuthApi.User(http).Account.Id;
        await using var tx = await db.Database.BeginTransactionAsync();
        await db.SaveChangesAsync();
        var areaId = (int)db.Entry(area).Property("Id").CurrentValue!;
        AuthApi.Audit(db, actor, id.HasValue ? "AreaUpdated" : "AreaCreated", $"{kind}:{areaId}", clock.GetUtcNow());
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.Ok(area);
    }

    private static async Task<IResult> SaveAccount(Guid? id, AccountRequest input, HttpContext http,
        PlatformDb db, UserManager<Account> users, SignInManager<Account> signIn, TimeProvider clock)
    {
        var actor = AuthApi.User(http).Account;
        var phone = BootstrapAdmin.NormalizePhone(input.Phone);
        var name = input.DisplayName?.Trim();
        if (phone is null || string.IsNullOrEmpty(name) || name.Length > 120 || !input.Role.HasValue)
            return Bad("Enter a name, Indian mobile number, and role.");

        var role = input.Role.Value;
        if (role == AccountRole.VillagePresident) return Bad("Select an active account role.");
        var validArea = role switch
        {
            AccountRole.Admin or AccountRole.PartyChief => !input.AreaId.HasValue,
            AccountRole.DistrictHead => await db.Districts.AnyAsync(x => x.Id == input.AreaId),
            AccountRole.MandalHead => await db.Mandals.AnyAsync(x => x.Id == input.AreaId),
            AccountRole.VillageHead => await db.Villages.AnyAsync(x => x.Id == input.AreaId),
            _ => false
        };
        if (!validArea) return Bad("Select a valid area for this role.");

        await using var tx = await db.Database.BeginTransactionAsync();
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(717202601)");
        var account = id.HasValue ? await users.FindByIdAsync(id.Value.ToString()) : new Account { Id = Guid.NewGuid(), DisplayName = name };
        if (account is null || (id.HasValue && account.Role == AccountRole.VillagePresident)) return Results.NotFound();
        if (account.Id == actor.Id && (!input.IsEnabled || role != AccountRole.Admin))
            return Bad("Use another Admin account to change your own administrator access.");

        if (role == AccountRole.Admin || (id.HasValue && account.Role == AccountRole.Admin))
        {
            if (string.IsNullOrEmpty(input.AdminPassword) ||
                !(await signIn.CheckPasswordSignInAsync(actor, input.AdminPassword, lockoutOnFailure: false)).Succeeded)
                return Results.Unauthorized();
        }

        var now = clock.GetUtcNow();
        account.DisplayName = name;
        account.PhoneNumber = phone;
        account.UserName = phone;
        account.Role = role;
        account.IsEnabled = input.IsEnabled;
        account.DistrictId = role == AccountRole.DistrictHead ? input.AreaId : null;
        account.MandalId = role == AccountRole.MandalHead ? input.AreaId : null;
        account.VillageId = role == AccountRole.VillageHead ? input.AreaId : null;
        IdentityResult result;
        if (id.HasValue)
        {
            result = await users.UpdateSecurityStampAsync(account);
        }
        else
        {
            if (input.TemporaryPassword is not { Length: >= AuthApi.MinimumPasswordLength })
                return Bad($"Enter a temporary password with at least {AuthApi.MinimumPasswordLength} characters.");
            account.TemporaryPasswordExpiresAt = now.AddHours(24);
            result = await users.CreateAsync(account, input.TemporaryPassword);
        }

        if (!result.Succeeded) return AuthApi.IdentityError(result);
        if (id.HasValue) await AuthApi.Revoke(db, account.Id, now);
        AuthApi.Audit(db, actor.Id, id.HasValue ? "AccountUpdated" : "AccountCreated", account.Id.ToString(), now);
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.Ok(new { account.Id });
    }

    private static async Task<IResult> Reset(Guid id, ResetRequest input, HttpContext http, PlatformDb db,
        UserManager<Account> users, SignInManager<Account> signIn, TimeProvider clock)
    {
        var actor = AuthApi.User(http).Account;
        if (input.TemporaryPassword is not { Length: >= AuthApi.MinimumPasswordLength })
            return Bad($"Enter a temporary password with at least {AuthApi.MinimumPasswordLength} characters.");

        await using var tx = await db.Database.BeginTransactionAsync();
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(717202601)");
        var account = await users.FindByIdAsync(id.ToString());
        if (account is null || account.Role == AccountRole.VillagePresident) return Results.NotFound();
        if (account.Role == AccountRole.Admin &&
            (string.IsNullOrEmpty(input.AdminPassword) ||
             !(await signIn.CheckPasswordSignInAsync(actor, input.AdminPassword, lockoutOnFailure: false)).Succeeded))
            return Results.Unauthorized();

        var now = clock.GetUtcNow();
        var result = await AuthApi.SetTemporaryPassword(users, account, input.TemporaryPassword, now);
        if (!result.Succeeded) return AuthApi.IdentityError(result);
        await AuthApi.Revoke(db, id, now);
        AuthApi.Audit(db, actor.Id, "PasswordReset", id.ToString(), now);
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return Results.NoContent();
    }

    private static IResult Bad(string message) => Results.BadRequest(new { message });
    internal sealed record AreaRequest(string? Name, string? TeluguName, int? ParentId);
    internal sealed record DeleteAreaRequest(string? Name);
    internal sealed class AccountRequest
    {
        public string? DisplayName { get; init; }
        public string? Phone { get; init; }
        public AccountRole? Role { get; init; }
        public int? AreaId { get; init; }
        public bool IsEnabled { get; init; } = true;
        public string? TemporaryPassword { get; init; }
        public string? AdminPassword { get; init; }
    }
    internal sealed class ResetRequest
    {
        public string? TemporaryPassword { get; init; }
        public string? AdminPassword { get; init; }
    }
}
