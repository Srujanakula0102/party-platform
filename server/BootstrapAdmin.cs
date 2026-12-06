using System.Text;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

internal static partial class BootstrapAdmin
{
    public static async Task<int> RunAsync(PlatformDb db, UserManager<Account> accounts, TimeProvider clock, bool recover)
    {
        if (Console.IsInputRedirected)
        {
            Console.Error.WriteLine("Run the Admin setup command in an interactive terminal.");
            return 1;
        }

        if (!recover && await db.Users.AnyAsync(x => x.Role == AccountRole.Admin))
            return AlreadyCreated();

        var name = "";
        if (!recover)
        {
            Console.Write("Admin display name: ");
            name = Console.ReadLine()?.Trim() ?? "";
            if (name.Length is < 1 or > 120)
            {
                Console.Error.WriteLine("Enter a display name between 1 and 120 characters.");
                return 1;
            }
        }
        Console.Write("Indian mobile number: ");
        var phone = NormalizePhone(Console.ReadLine());
        if (phone is null)
        {
            Console.Error.WriteLine("Enter a 10-digit Indian mobile number, with or without +91.");
            return 1;
        }

        var password = ReadTemporaryPassword();

        await using var transaction = await db.Database.BeginTransactionAsync();
        // Serialize concurrent bootstrap attempts until the account and audit entry commit.
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(717202601)");
        if (!recover && await db.Users.AnyAsync(x => x.Role == AccountRole.Admin))
            return AlreadyCreated();

        var now = clock.GetUtcNow();
        if (recover)
        {
            var existing = await accounts.FindByNameAsync(phone);
            if (existing is not { Role: AccountRole.Admin, IsEnabled: true })
            {
                Console.Error.WriteLine("No enabled Admin was found for that number.");
                return 1;
            }

            var reset = await AuthApi.SetTemporaryPassword(accounts, existing, password, now);
            if (!reset.Succeeded)
                return PrintErrors(reset);

            await AuthApi.Revoke(db, existing.Id, now);
            db.AuditEntries.Add(new AuditEntry
            {
                Action = "AdminRecovered",
                Target = existing.Id.ToString(),
                OccurredAt = now
            });
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
            Console.WriteLine("Admin recovered. The temporary password expires in 24 hours.");
            return 0;
        }

        var admin = new Account
        {
            Id = Guid.NewGuid(),
            DisplayName = name,
            UserName = phone,
            PhoneNumber = phone,
            Role = AccountRole.Admin,
            TemporaryPasswordExpiresAt = now.AddHours(24)
        };

        var result = await accounts.CreateAsync(admin, password);
        if (!result.Succeeded)
        {
            foreach (var error in result.Errors)
                Console.Error.WriteLine(error.Description);
            return 1;
        }

        db.AuditEntries.Add(new AuditEntry
        {
            Action = "InitialAdminCreated",
            Target = admin.Id.ToString(),
            OccurredAt = now
        });
        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        Console.WriteLine("Initial Admin created. The temporary password expires in 24 hours.");
        return 0;
    }

    private static int PrintErrors(IdentityResult result)
    {
        foreach (var error in result.Errors)
            Console.Error.WriteLine(error.Description);
        return 1;
    }

    private static int AlreadyCreated()
    {
        Console.Error.WriteLine("An Admin account already exists. Bootstrap was skipped.");
        return 1;
    }

    internal static string? NormalizePhone(string? input)
    {
        var compact = input?.Replace(" ", "").Trim();
        if (compact?.StartsWith("+91", StringComparison.Ordinal) == true)
            compact = compact[3..];

        return compact is not null && IndianMobile().IsMatch(compact) ? "+91" + compact : null;
    }

    [GeneratedRegex(@"\A[6-9][0-9]{9}\z")]
    private static partial Regex IndianMobile();

    private static string ReadTemporaryPassword()
    {
        while (true)
        {
            var password = ReadPassword($"Temporary password (at least {AuthApi.MinimumPasswordLength} characters): ");
            if (password.Length < AuthApi.MinimumPasswordLength)
            {
                Console.Error.WriteLine($"Enter a password with at least {AuthApi.MinimumPasswordLength} characters. Try again.");
                continue;
            }

            if (password == ReadPassword("Confirm temporary password: "))
                return password;

            Console.Error.WriteLine("The passwords did not match. Try again.");
        }
    }

    private static string ReadPassword(string prompt)
    {
        Console.Write(prompt);
        var password = new StringBuilder();
        while (true)
        {
            var key = Console.ReadKey(intercept: true);
            if (key.Key == ConsoleKey.Enter)
                break;

            if (key.Key == ConsoleKey.Backspace)
            {
                if (password.Length > 0)
                    password.Length--;
            }
            else if (!char.IsControl(key.KeyChar))
            {
                password.Append(key.KeyChar);
            }
        }
        Console.WriteLine();
        return password.ToString();
    }
}
