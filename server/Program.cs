using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PartyPlatform;

var command = args.FirstOrDefault();
var isSetupCommand = command is "migrate" or "bootstrap-admin" or "recover-admin" or "seed-local-demo" or "extend-local-demo" or "add-local-demo-voters"
    or "export-demo-snapshot" or "import-demo-snapshot";
var builder = WebApplication.CreateBuilder(isSetupCommand ? [] : args);
var connectionString = builder.Configuration.GetConnectionString("Platform")
    ?? throw new InvalidOperationException("Configure ConnectionStrings:Platform before starting the server.");

builder.Services.AddDbContext<PlatformDb>(options => options.UseNpgsql(connectionString));
builder.Services.AddAuthentication();
builder.Services.AddIdentityCore<Account>(options =>
{
    options.User.AllowedUserNameCharacters = "+0123456789";
    options.Password.RequiredLength = AuthApi.MinimumPasswordLength;
    options.Password.RequireDigit = false;
    options.Password.RequireLowercase = false;
    options.Password.RequireUppercase = false;
    options.Password.RequireNonAlphanumeric = false;
    options.Password.RequiredUniqueChars = 1;
}).AddEntityFrameworkStores<PlatformDb>().AddSignInManager();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddHostedService<TestCallWorker>();
VonageTrialCalls.Register(builder);
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter(allowIntegerValues: false)));
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("login", http => RateLimitPartition.GetFixedWindowLimiter(
        http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromMinutes(1) }));
});

await using var app = builder.Build();
if (isSetupCommand)
{
    if (args.Length != 1)
    {
        Console.Error.WriteLine("Setup commands take no arguments.");
        return 1;
    }

    await using var scope = app.Services.CreateAsyncScope();
    var db = scope.ServiceProvider.GetRequiredService<PlatformDb>();
    if (command == "export-demo-snapshot") return await DemoSnapshot.Export(db, app.Environment);
    if (command == "import-demo-snapshot")
        return await DemoSnapshot.Import(db, scope.ServiceProvider.GetRequiredService<UserManager<Account>>(), app.Environment, TimeProvider.System);
    if (command is "seed-local-demo" or "extend-local-demo" or "add-local-demo-voters")
        return await LocalDemoData.SeedAsync(db, scope.ServiceProvider.GetRequiredService<UserManager<Account>>(),
            app.Environment, TimeProvider.System, command);

    if (command == "migrate")
    {
        await db.Database.MigrateAsync();
        return 0;
    }

    return await BootstrapAdmin.RunAsync(db, scope.ServiceProvider.GetRequiredService<UserManager<Account>>(),
        scope.ServiceProvider.GetRequiredService<TimeProvider>(), recover: command == "recover-admin");
}

app.Use(async (http, next) =>
{
    try { await next(http); }
    catch (Exception error) when (IsWriteConflict(error))
    {
        http.Response.StatusCode = 409;
        await http.Response.WriteAsJsonAsync(new { message = ConflictMessage(error) });
    }
});
app.UseDefaultFiles();
app.UseStaticFiles();
app.UseRateLimiter();
app.Use(AuthApi.Guard);

app.MapGet("/api/health", () => Results.Ok(new { status = "ok" }));
AuthApi.Map(app);
AdminApi.Map(app);
BrandingApi.MapPublic(app);
VillageApi.Map(app);
ChiefDashboardApi.Map(app);
ChiefCallsApi.Map(app);
VonageTrialCalls.Map(app);
app.MapFallbackToFile("index.html");

await app.RunAsync();
return 0;

static bool IsWriteConflict(Exception exception) =>
    exception is DbUpdateConcurrencyException ||
    (exception is PostgresException postgres &&
        postgres.SqlState is PostgresErrorCodes.UniqueViolation or PostgresErrorCodes.ForeignKeyViolation or
            PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.CheckViolation) ||
    (exception.InnerException is not null && IsWriteConflict(exception.InnerException));
static string ConflictMessage(Exception error)
{
    if (error is DbUpdateException { InnerException: PostgresException postgresError })
        error = postgresError;

    return error switch
    {
        PostgresException { ConstraintName: "IX_AspNetUsers_VillageId_Role" } =>
            "This village already has an enabled Village Head. Edit or disable the existing account first.",
        PostgresException { ConstraintName: "IX_AspNetUsers_PhoneNumber" or "UserNameIndex" } =>
            "This mobile number is already used by an account.",
        _ => "This conflicts with a current record. Refresh and try again."
    };
}
