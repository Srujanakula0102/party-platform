using Microsoft.EntityFrameworkCore;

namespace PartyPlatform;

public enum ReviewState { Ready = 0, Validating = 1, Finalized = 3 }

public sealed class VillageReview
{
    public int Id { get; set; }
    public int VillageId { get; set; }
    public string FileName { get; set; } = "";
    public DateTimeOffset ImportedAt { get; set; }
    public ReviewState State { get; set; }
    public int Round { get; set; }
    public DateTimeOffset? FinalizedAt { get; set; }
}

public sealed class Household
{
    public int Id { get; set; }
    public int ReviewId { get; set; }
    public string HouseNumber { get; set; } = "";
}

public sealed class Voter
{
    public int Id { get; set; }
    public int ReviewId { get; set; }
    public int HouseholdId { get; set; }
    public string SerialNo { get; set; } = "";
    public string Name { get; set; } = "";
    public string Relation { get; set; } = "";
    public string RelativeName { get; set; } = "";
    public string? VoterId { get; set; }
    public int? Age { get; set; }
    public string? Gender { get; set; }
    public string? PhoneNumber { get; set; }
    public DateTimeOffset? VoiceCallConsentAt { get; set; }
    public string? ReviewNote { get; set; }
}

public sealed class Scheme
{
    public int Id { get; set; }
    public string Name { get; set; } = "";
    public string? TeluguName { get; set; }
    public bool Active { get; set; } = true;
}

public sealed class ReviewItem
{
    public int Id { get; set; }
    public int ReviewId { get; set; }
    public int? VoterId { get; set; }
    public int? HouseholdId { get; set; }
    public int? SchemeId { get; set; }
    public int OpenRound { get; set; } = 1;
    public string? FinalValue { get; set; }
    public string? DecisionReason { get; set; }
    public Guid? DecidedBy { get; set; }
}

public sealed class ReviewMark
{
    public int ReviewItemId { get; set; }
    public int Round { get; set; }
    public AccountRole Role { get; set; }
    public Guid AuthorId { get; set; }
    public string Value { get; set; } = "";
}

public sealed class ReviewSubmission
{
    public int ReviewId { get; set; }
    public int Round { get; set; }
    public AccountRole Role { get; set; }
    public Guid AuthorId { get; set; }
    public DateTimeOffset SubmittedAt { get; set; }
}

internal static class VillageModel
{
    internal static void Configure(ModelBuilder model)
    {
        model.Entity<VillageReview>().HasIndex(x => x.VillageId).IsUnique();
        model.Entity<VillageReview>().HasOne<Village>().WithMany().HasForeignKey(x => x.VillageId);
        model.Entity<Household>().HasOne<VillageReview>().WithMany().HasForeignKey(x => x.ReviewId);
        model.Entity<Household>().HasIndex(x => new { x.ReviewId, x.HouseNumber }).IsUnique();
        model.Entity<Voter>().HasOne<VillageReview>().WithMany().HasForeignKey(x => x.ReviewId);
        model.Entity<Voter>().HasOne<Household>().WithMany().HasForeignKey(x => x.HouseholdId);
        model.Entity<Voter>().HasIndex(x => new { x.ReviewId, x.SerialNo }).IsUnique();
        model.Entity<Voter>().Property(x => x.PhoneNumber).HasMaxLength(13);
        model.Entity<ReviewItem>().HasOne<VillageReview>().WithMany().HasForeignKey(x => x.ReviewId);
        model.Entity<ReviewItem>().HasOne<Voter>().WithMany().HasForeignKey(x => x.VoterId);
        model.Entity<ReviewItem>().HasOne<Household>().WithMany().HasForeignKey(x => x.HouseholdId);
        model.Entity<ReviewItem>().HasOne<Scheme>().WithMany().HasForeignKey(x => x.SchemeId).OnDelete(DeleteBehavior.Restrict);
        model.Entity<ReviewItem>().HasIndex(x => new { x.ReviewId, x.OpenRound });
        model.Entity<ReviewMark>().HasKey(x => new { x.ReviewItemId, x.Round, x.Role });
        model.Entity<ReviewMark>().HasOne<ReviewItem>().WithMany().HasForeignKey(x => x.ReviewItemId);
        model.Entity<ReviewMark>().Property(x => x.Role).HasConversion<string>();
        model.Entity<ReviewSubmission>().HasKey(x => new { x.ReviewId, x.Round, x.Role });
        model.Entity<ReviewSubmission>().HasOne<VillageReview>().WithMany().HasForeignKey(x => x.ReviewId);
        model.Entity<ReviewSubmission>().Property(x => x.Role).HasConversion<string>();
    }
}
