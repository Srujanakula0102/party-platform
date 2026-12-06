using Microsoft.EntityFrameworkCore.Migrations;

namespace PartyPlatform.Migrations;

public partial class SingleVillageHead : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            UPDATE "SignInSessions" AS session
            SET "RevokedAt" = now()
            FROM "AspNetUsers" AS account
            WHERE session."AccountId" = account."Id"
                AND account."Role" = 'VillagePresident'
                AND session."RevokedAt" IS NULL;

            UPDATE "AspNetUsers"
            SET "IsEnabled" = false
            WHERE "Role" = 'VillagePresident' AND "IsEnabled";

            INSERT INTO "AuditEntries" ("ActorId", "Action", "Target", "OccurredAt")
            SELECT actor."Id", 'LegacyAdminDecisionArchived',
                json_build_object('itemId', item."Id", 'value', item."FinalValue", 'reason', item."DecisionReason")::text,
                now()
            FROM "ReviewItems" AS item
            JOIN "VillageReviews" AS review ON review."Id" = item."ReviewId"
            LEFT JOIN "AspNetUsers" AS actor ON actor."Id" = item."DecidedBy"
            WHERE review."State" IN (1, 2) AND item."DecisionReason" IS NOT NULL;

            WITH restarted AS (
                UPDATE "VillageReviews" AS review
                SET "Round" = review."Round" + 1,
                    "State" = CASE WHEN EXISTS (
                        SELECT 1 FROM "AspNetUsers" AS account
                        WHERE account."Role" = 'VillageHead'
                            AND account."IsEnabled"
                            AND account."VillageId" = review."VillageId"
                    ) THEN 1 ELSE 0 END,
                    "FinalizedAt" = NULL
                WHERE review."State" IN (1, 2)
                RETURNING review."Id", review."VillageId", review."Round"
            ),
            reset_items AS (
                UPDATE "ReviewItems" AS item
                SET "OpenRound" = restarted."Round", "FinalValue" = NULL,
                    "DecisionReason" = NULL, "DecidedBy" = NULL
                FROM restarted
                WHERE item."ReviewId" = restarted."Id"
                RETURNING item."Id"
            )
            INSERT INTO "AuditEntries" ("Action", "Target", "OccurredAt")
            SELECT 'ValidationRestartedForSingleHead', "VillageId"::text, now()
            FROM restarted;
            """);

        migrationBuilder.DropCheckConstraint("CK_Account_RoleArea", "AspNetUsers");
        migrationBuilder.AddCheckConstraint("CK_Account_RoleArea", "AspNetUsers", """
            ("Role" IN ('Admin', 'PartyChief') AND "DistrictId" IS NULL AND "MandalId" IS NULL AND "VillageId" IS NULL)
            OR ("Role" = 'DistrictHead' AND "DistrictId" IS NOT NULL AND "MandalId" IS NULL AND "VillageId" IS NULL)
            OR ("Role" = 'MandalHead' AND "DistrictId" IS NULL AND "MandalId" IS NOT NULL AND "VillageId" IS NULL)
            OR ("Role" = 'VillageHead' AND "DistrictId" IS NULL AND "MandalId" IS NULL AND "VillageId" IS NOT NULL)
            OR ("Role" = 'VillagePresident' AND NOT "IsEnabled" AND "DistrictId" IS NULL AND "MandalId" IS NULL AND "VillageId" IS NOT NULL)
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder) =>
        throw new NotSupportedException("Restore a pre-migration backup to return to the two-validator workflow.");
}
