using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

public enum AccountRole
{
    Admin, PartyChief, DistrictHead, MandalHead, VillageHead,
    VillagePresident // Retained for historical submissions and disabled accounts.
}

public sealed class Account : IdentityUser<Guid>
{
    public required string DisplayName { get; set; }
    public AccountRole Role { get; set; }
    public int? DistrictId { get; set; }
    public int? MandalId { get; set; }
    public int? VillageId { get; set; }
    public bool IsEnabled { get; set; } = true;
    public DateTimeOffset? TemporaryPasswordExpiresAt { get; set; }
}

public sealed class Constituency
{
    public int Id { get; set; }
    public required string Name { get; set; }
    public string? TeluguName { get; set; }
}

public sealed class District
{
    public int Id { get; set; }
    public int ConstituencyId { get; set; }
    public required string Name { get; set; }
    public string? TeluguName { get; set; }
}

public sealed class Mandal
{
    public int Id { get; set; }
    public int DistrictId { get; set; }
    public required string Name { get; set; }
    public string? TeluguName { get; set; }
}

public sealed class Village
{
    public int Id { get; set; }
    public int MandalId { get; set; }
    public required string Name { get; set; }
    public string? TeluguName { get; set; }
}

public sealed class SignInSession
{
    public Guid Id { get; set; }
    public Guid AccountId { get; set; }
    public required byte[] ProtectedTicket { get; set; }
    public DateTimeOffset IdleExpiresAt { get; set; }
    public DateTimeOffset AbsoluteExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
}

public sealed class AuditEntry
{
    public long Id { get; set; }
    public Guid? ActorId { get; set; }
    public required string Action { get; set; }
    public required string Target { get; set; }
    public DateTimeOffset OccurredAt { get; set; }
}

public sealed class PlatformDb(DbContextOptions<PlatformDb> options)
    : IdentityUserContext<Account, Guid>(options)
{
    public DbSet<Constituency> Constituencies => Set<Constituency>();
    public DbSet<District> Districts => Set<District>();
    public DbSet<Mandal> Mandals => Set<Mandal>();
    public DbSet<Village> Villages => Set<Village>();
    public DbSet<SignInSession> SignInSessions => Set<SignInSession>();
    public DbSet<AuditEntry> AuditEntries => Set<AuditEntry>();
    public DbSet<PartyBranding> PartyBranding => Set<PartyBranding>();

    public DbSet<VillageReview> VillageReviews => Set<VillageReview>();
    public DbSet<Household> Households => Set<Household>();
    public DbSet<Voter> Voters => Set<Voter>();
    public DbSet<Scheme> Schemes => Set<Scheme>();
    public DbSet<ReviewItem> ReviewItems => Set<ReviewItem>();
    public DbSet<ReviewMark> ReviewMarks => Set<ReviewMark>();
    public DbSet<ReviewSubmission> ReviewSubmissions => Set<ReviewSubmission>();
    public DbSet<TestCallBatch> TestCallBatches => Set<TestCallBatch>();
    public DbSet<TestCallJob> TestCallJobs => Set<TestCallJob>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        base.OnModelCreating(model);
        VillageModel.Configure(model);
        var branding = model.Entity<PartyBranding>();
        branding.Property(x => x.PartyName).HasMaxLength(120);
        branding.Property(x => x.LogoMediaType).HasMaxLength(24);
        branding.Property(x => x.ThemeColor).HasMaxLength(7);
        branding.Property(x => x.SchemeHeadingMode).HasMaxLength(8);
        branding.Property(x => x.Revision).IsConcurrencyToken();
        branding.HasData(new PartyBranding { Id = BrandingApi.SettingsId });
        model.Entity<TestCallBatch>().Property(x => x.Channel).HasDefaultValue("PhoneCall");
        var jobs = model.Entity<TestCallJob>();
        jobs.HasKey(x => new { x.BatchId, x.Position });
        jobs.HasOne<TestCallBatch>().WithMany().HasForeignKey(x => x.BatchId);
        jobs.HasIndex(x => new { x.BatchId, x.Position }).HasFilter("\"Outcome\" IS NULL").HasDatabaseName("IX_TestCallJobs_Pending");

        model.Entity<Constituency>().HasData(new Constituency { Id = 1, Name = "Constituency" });
        model.Entity<District>().HasOne<Constituency>().WithMany().HasForeignKey(x => x.ConstituencyId)
            .OnDelete(DeleteBehavior.Restrict);
        model.Entity<Mandal>().HasOne<District>().WithMany().HasForeignKey(x => x.DistrictId)
            .OnDelete(DeleteBehavior.Restrict);
        model.Entity<Village>().HasOne<Mandal>().WithMany().HasForeignKey(x => x.MandalId)
            .OnDelete(DeleteBehavior.Restrict);

        var accounts = model.Entity<Account>();
        accounts.Property(x => x.DisplayName).HasMaxLength(120);
        accounts.Property(x => x.Role).HasConversion<string>().HasMaxLength(24);
        accounts.Property(x => x.PhoneNumber).IsRequired().HasMaxLength(13);
        accounts.HasIndex(x => x.PhoneNumber).IsUnique();
        accounts.HasOne<District>().WithMany().HasForeignKey(x => x.DistrictId).OnDelete(DeleteBehavior.Restrict);
        accounts.HasOne<Mandal>().WithMany().HasForeignKey(x => x.MandalId).OnDelete(DeleteBehavior.Restrict);
        accounts.HasOne<Village>().WithMany().HasForeignKey(x => x.VillageId).OnDelete(DeleteBehavior.Restrict);
        accounts.ToTable(table => table.HasCheckConstraint("CK_Account_RoleArea", """
            ("Role" IN ('Admin', 'PartyChief') AND "DistrictId" IS NULL AND "MandalId" IS NULL AND "VillageId" IS NULL)
            OR ("Role" = 'DistrictHead' AND "DistrictId" IS NOT NULL AND "MandalId" IS NULL AND "VillageId" IS NULL)
            OR ("Role" = 'MandalHead' AND "DistrictId" IS NULL AND "MandalId" IS NOT NULL AND "VillageId" IS NULL)
            OR ("Role" = 'VillageHead' AND "DistrictId" IS NULL AND "MandalId" IS NULL AND "VillageId" IS NOT NULL)
            OR ("Role" = 'VillagePresident' AND NOT "IsEnabled" AND "DistrictId" IS NULL AND "MandalId" IS NULL AND "VillageId" IS NOT NULL)
            """));
        accounts.HasIndex(x => x.Role).IsUnique().HasFilter(""" "IsEnabled" AND "Role" = 'PartyChief' """);
        accounts.HasIndex(x => x.DistrictId).IsUnique().HasFilter(""" "IsEnabled" AND "DistrictId" IS NOT NULL """);
        accounts.HasIndex(x => x.MandalId).IsUnique().HasFilter(""" "IsEnabled" AND "MandalId" IS NOT NULL """);
        accounts.HasIndex(x => new { x.VillageId, x.Role }).IsUnique()
            .HasFilter(""" "IsEnabled" AND "VillageId" IS NOT NULL """);

        model.Entity<SignInSession>().HasOne<Account>().WithMany().HasForeignKey(x => x.AccountId);
        model.Entity<AuditEntry>().HasOne<Account>().WithMany().HasForeignKey(x => x.ActorId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
