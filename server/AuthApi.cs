using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

internal static class AuthApi
{
    internal const int MinimumPasswordLength = 8;
    private const string Cookie = "PartyPlatform.Session";
    private static readonly TimeSpan IdleLimit = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan AbsoluteLimit = TimeSpan.FromHours(8);

    internal sealed record Current(Account Account, SignInSession Session)
    {
        internal bool Restricted => Account.TemporaryPasswordExpiresAt.HasValue;
    }

    internal static Current User(HttpContext http) => (Current)http.Items[typeof(Current)]!;

    internal static async Task Guard(HttpContext http, RequestDelegate next)
    {
        if (!http.Request.Path.StartsWithSegments("/api"))
        {
            await next(http);
            return;
        }

        var path = (http.Request.Path.Value ?? "").TrimEnd('/').ToLowerInvariant();
        var safe = HttpMethods.IsGet(http.Request.Method) || HttpMethods.IsHead(http.Request.Method);
        // A cross-origin form cannot set this header, and the API does not enable CORS.
        if (!safe && http.Request.Headers["X-Platform-Request"] != "1")
        {
            http.Response.StatusCode = 403;
            return;
        }

        http.Response.Headers.CacheControl = "no-store";
        if (path is "/api/auth/login" or "/api/health" || (safe && path is ("/api/branding" or "/api/branding/logo")))
        {
            await next(http);
            return;
        }
        if (safe && http.Request.Path.StartsWithSegments(VonageTestAudio.Route))
        {
            await next(http);
            return;
        }

        var db = http.RequestServices.GetRequiredService<PlatformDb>();
        var now = http.RequestServices.GetRequiredService<TimeProvider>().GetUtcNow();
        var current = await ReadSession(http, db, now);
        if (current is null)
        {
            http.Response.StatusCode = 401;
            return;
        }

        if (current.Restricted && path is not ("/api/auth/me" or "/api/auth/change-password" or "/api/auth/logout"))
        {
            http.Response.StatusCode = 403;
            return;
        }

        http.Items[typeof(Current)] = current;
        await next(http);
    }

    internal static void Map(WebApplication app)
    {
        app.MapPost("/api/auth/login", Login).RequireRateLimiting("login");
        app.MapGet("/api/auth/me", (HttpContext http) => Profile(User(http).Account));
        app.MapPost("/api/auth/change-password", ChangePassword);
        app.MapPost("/api/auth/logout", async (HttpContext http, PlatformDb db, TimeProvider clock) =>
        {
            User(http).Session.RevokedAt = clock.GetUtcNow();
            await db.SaveChangesAsync();
            http.Response.Cookies.Delete(Cookie, CookieOptions(http));
            return Results.NoContent();
        });
    }

    private static async Task<IResult> Login(LoginRequest request, HttpContext http, PlatformDb db,
        UserManager<Account> users, SignInManager<Account> signIn, TimeProvider clock)
    {
        var phone = BootstrapAdmin.NormalizePhone(request.Phone);
        if (phone is null || string.IsNullOrEmpty(request.Password))
            return Results.BadRequest(new { message = "Enter a valid Indian mobile number and password." });

        var account = await users.FindByNameAsync(phone);
        if (account is null || !account.IsEnabled || account.Role == AccountRole.VillagePresident)
            return Results.Unauthorized();

        var result = await signIn.CheckPasswordSignInAsync(account, request.Password, lockoutOnFailure: true);
        var now = clock.GetUtcNow();
        if (!result.Succeeded || account.TemporaryPasswordExpiresAt <= now)
            return Results.Unauthorized();

        var token = CreateSession(db, account, now);
        await db.SaveChangesAsync();
        http.Response.Cookies.Append(Cookie, token, CookieOptions(http));
        return Results.Ok(Profile(account));
    }

    private static async Task<IResult> ChangePassword(ChangePasswordRequest request, HttpContext http,
        PlatformDb db, UserManager<Account> users, TimeProvider clock)
    {
        var current = User(http);
        if (!current.Restricted)
            return Results.StatusCode(403);
        if (string.IsNullOrEmpty(request.CurrentPassword) || request.NewPassword is not { Length: >= MinimumPasswordLength } ||
            request.CurrentPassword == request.NewPassword)
            return Results.BadRequest(new { message = $"Enter a different new password with at least {MinimumPasswordLength} characters." });

        var now = clock.GetUtcNow();
        if (current.Account.TemporaryPasswordExpiresAt <= now)
            return Results.Unauthorized();

        await using var tx = await db.Database.BeginTransactionAsync();
        current.Account.TemporaryPasswordExpiresAt = null;
        var result = await users.ChangePasswordAsync(current.Account, request.CurrentPassword, request.NewPassword);
        if (!result.Succeeded)
            return IdentityError(result);

        await Revoke(db, current.Account.Id, now);
        var token = CreateSession(db, current.Account, now);
        Audit(db, current.Account.Id, "TemporaryPasswordChanged", current.Account.Id.ToString(), now);
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        http.Response.Cookies.Append(Cookie, token, CookieOptions(http));
        return Results.Ok(Profile(current.Account));
    }

    private static async Task<Current?> ReadSession(HttpContext http, PlatformDb db, DateTimeOffset now)
    {
        if (!http.Request.Cookies.TryGetValue(Cookie, out var token))
            return null;

        var parts = token.Split('.', 2);
        if (parts.Length != 2 || !Guid.TryParseExact(parts[0], "N", out var id) || parts[1].Length != 43)
            return null;

        byte[] secret;
        try { secret = WebEncoders.Base64UrlDecode(parts[1]); }
        catch (FormatException) { return null; }

        var row = await (from session in db.SignInSessions
                         join account in db.Users on session.AccountId equals account.Id
                         where session.Id == id && session.RevokedAt == null &&
                               session.IdleExpiresAt > now && session.AbsoluteExpiresAt > now &&
                               account.IsEnabled && account.Role != AccountRole.VillagePresident
                         select new { session, account }).SingleOrDefaultAsync();
        if (row is null || row.account.TemporaryPasswordExpiresAt <= now ||
            !CryptographicOperations.FixedTimeEquals(SessionHash(secret, row.account.SecurityStamp), row.session.ProtectedTicket))
            return null;

        var idle = now + IdleLimit;
        if (idle > row.session.AbsoluteExpiresAt)
            idle = row.session.AbsoluteExpiresAt;
        await db.SignInSessions.Where(x => x.Id == id && x.RevokedAt == null && x.IdleExpiresAt < idle)
            .ExecuteUpdateAsync(set => set.SetProperty(x => x.IdleExpiresAt, idle));
        return new Current(row.account, row.session);
    }

    private static string CreateSession(PlatformDb db, Account account, DateTimeOffset now)
    {
        var id = Guid.NewGuid();
        var secret = RandomNumberGenerator.GetBytes(32);
        db.SignInSessions.Add(new SignInSession
        {
            Id = id, AccountId = account.Id, ProtectedTicket = SessionHash(secret, account.SecurityStamp),
            IdleExpiresAt = now + IdleLimit, AbsoluteExpiresAt = now + AbsoluteLimit
        });
        return id.ToString("N") + "." + WebEncoders.Base64UrlEncode(secret);
    }

    private static byte[] SessionHash(byte[] secret, string? securityStamp) =>
        HMACSHA256.HashData(secret, Encoding.UTF8.GetBytes(securityStamp ?? ""));

    internal static async Task<IdentityResult> SetTemporaryPassword(UserManager<Account> users,
        Account account, string password, DateTimeOffset now)
    {
        account.TemporaryPasswordExpiresAt = now.AddHours(24);
        var removed = await users.RemovePasswordAsync(account);
        if (!removed.Succeeded) return removed;
        var added = await users.AddPasswordAsync(account, password);
        if (!added.Succeeded) return added;
        var unlocked = await users.SetLockoutEndDateAsync(account, null);
        if (!unlocked.Succeeded) return unlocked;
        return await users.ResetAccessFailedCountAsync(account);
    }

    internal static Task<int> Revoke(PlatformDb db, Guid accountId, DateTimeOffset now) =>
        db.SignInSessions.Where(x => x.AccountId == accountId && x.RevokedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(x => x.RevokedAt, now));

    internal static void Audit(PlatformDb db, Guid actor, string action, string target, DateTimeOffset now) =>
        db.AuditEntries.Add(new AuditEntry { ActorId = actor, Action = action, Target = target, OccurredAt = now });

    internal static IResult IdentityError(IdentityResult result) =>
        Results.BadRequest(new { message = string.Join(" ", result.Errors.Select(error => error.Description)) });

    private static object Profile(Account account) => new
    {
        account.DisplayName, role = account.Role.ToString(), account.DistrictId,
        account.MandalId, account.VillageId, mustChangePassword = account.TemporaryPasswordExpiresAt.HasValue
    };

    private static CookieOptions CookieOptions(HttpContext http) => new()
    {
        HttpOnly = true,
        SameSite = SameSiteMode.Strict,
        Secure = http.Request.IsHttps || !http.RequestServices.GetRequiredService<IHostEnvironment>().IsDevelopment(),
        Path = "/api"
    };

    internal sealed class ChangePasswordRequest
    {
        public string? CurrentPassword { get; init; }
        public string? NewPassword { get; init; }
    }
}
