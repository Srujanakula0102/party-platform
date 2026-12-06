\if :verify
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "VillageReviews" WHERE "Id" = 91001 AND "State" = 1 AND "Round" = 3)
       OR NOT EXISTS (SELECT 1 FROM "VillageReviews" WHERE "Id" = 91002 AND "State" = 0 AND "Round" = 2)
       OR NOT EXISTS (SELECT 1 FROM "VillageReviews" WHERE "Id" = 91003 AND "State" = 3 AND "Round" = 2 AND "FinalizedAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'Legacy active, unassigned, or finalized state was not preserved correctly';
    END IF;
    IF EXISTS (SELECT 1 FROM "ReviewItems" WHERE "Id" IN (91001, 91002) AND
            ("FinalValue" IS NOT NULL OR "DecisionReason" IS NOT NULL))
       OR NOT EXISTS (SELECT 1 FROM "ReviewItems" WHERE "Id" = 91001 AND "OpenRound" = 3)
       OR NOT EXISTS (SELECT 1 FROM "ReviewItems" WHERE "Id" = 91002 AND "OpenRound" = 2)
       OR NOT EXISTS (SELECT 1 FROM "ReviewItems" WHERE "Id" = 91003 AND "FinalValue" = 'Green')
       OR NOT EXISTS (SELECT 1 FROM "Voters" WHERE "Id" = 91001) THEN
        RAISE EXCEPTION 'New active lists were not blank or finalized voter data changed';
    END IF;
    IF (SELECT count(*) FROM "ReviewMarks" WHERE "ReviewItemId" IN (91001, 91002, 91003)) <> 3
       OR (SELECT count(*) FROM "ReviewSubmissions" WHERE "ReviewId" IN (91001, 91003)) <> 2 THEN
        RAISE EXCEPTION 'Legacy marks or submissions were lost';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "AuditEntries" WHERE "Action" = 'LegacyAdminDecisionArchived'
           AND "Target"::jsonb ->> 'reason' = 'Old decision') THEN
        RAISE EXCEPTION 'The previous admin decision was not archived';
    END IF;
    IF EXISTS (SELECT 1 FROM "AspNetUsers" WHERE "Role" = 'VillagePresident' AND "IsEnabled")
       OR EXISTS (SELECT 1 FROM "SignInSessions" WHERE "Id" = '00000000-0000-0000-0000-000000091001' AND "RevokedAt" IS NULL) THEN
        RAISE EXCEPTION 'The former Village President can still sign in';
    END IF;
END $$;
\echo Single-head migration passed: blank active lists, retained history and finalized results, and revoked President access.
\else
INSERT INTO "Districts" ("Id", "Name", "ConstituencyId") VALUES (91001, 'Legacy district', 1);
INSERT INTO "Mandals" ("Id", "Name", "DistrictId") VALUES (91001, 'Legacy mandal', 91001);
INSERT INTO "Villages" ("Id", "Name", "MandalId") VALUES
    (91001, 'Legacy active', 91001), (91002, 'Legacy review', 91001), (91003, 'Legacy finalized', 91001);
INSERT INTO "AspNetUsers" ("Id", "DisplayName", "Role", "VillageId", "IsEnabled", "PhoneNumber",
    "EmailConfirmed", "PhoneNumberConfirmed", "TwoFactorEnabled", "LockoutEnabled", "AccessFailedCount") VALUES
    ('00000000-0000-0000-0000-000000091001', 'Legacy Head', 'VillageHead', 91001, true, '+919876509001', false, false, false, true, 0),
    ('00000000-0000-0000-0000-000000091002', 'Legacy President', 'VillagePresident', 91001, true, '+919876509002', false, false, false, true, 0),
    ('00000000-0000-0000-0000-000000091003', 'Unassigned village President', 'VillagePresident', 91002, true, '+919876509003', false, false, false, true, 0);
INSERT INTO "SignInSessions" ("Id", "AccountId", "ProtectedTicket", "IdleExpiresAt", "AbsoluteExpiresAt")
VALUES ('00000000-0000-0000-0000-000000091001', '00000000-0000-0000-0000-000000091002', decode('abcd', 'hex'), now() + interval '30 minutes', now() + interval '8 hours');
INSERT INTO "VillageReviews" ("Id", "VillageId", "FileName", "ImportedAt", "State", "Round", "FinalizedAt") VALUES
    (91001, 91001, 'legacy.xlsx', now(), 1, 2, NULL),
    (91002, 91002, 'legacy.xlsx', now(), 2, 1, NULL),
    (91003, 91003, 'legacy.xlsx', now(), 3, 2, now());
INSERT INTO "Households" ("Id", "ReviewId", "HouseNumber") VALUES (91001, 91001, 'A-1'), (91002, 91002, 'A-1'), (91003, 91003, 'A-1');
INSERT INTO "Voters" ("Id", "ReviewId", "HouseholdId", "SerialNo", "Name", "Relation", "RelativeName") VALUES
    (91001, 91001, 91001, '1', 'Active example', 'Father', 'Parent'),
    (91002, 91002, 91002, '1', 'Review example', 'Father', 'Parent'),
    (91003, 91003, 91003, '1', 'Final example', 'Father', 'Parent');
INSERT INTO "ReviewItems" ("Id", "ReviewId", "VoterId", "OpenRound", "FinalValue", "DecisionReason") VALUES
    (91001, 91001, 91001, 1, 'Red', 'Old decision'),
    (91002, 91002, 91002, 1, 'Red', NULL),
    (91003, 91003, 91003, 2, 'Green', NULL);
INSERT INTO "ReviewMarks" ("ReviewItemId", "Round", "Role", "AuthorId", "Value") VALUES
    (91001, 1, 'VillageHead', '00000000-0000-0000-0000-000000091001', 'Red'),
    (91002, 1, 'VillagePresident', '00000000-0000-0000-0000-000000091003', 'Red'),
    (91003, 2, 'VillagePresident', '00000000-0000-0000-0000-000000091002', 'Green');
INSERT INTO "ReviewSubmissions" ("ReviewId", "Round", "Role", "AuthorId", "SubmittedAt") VALUES
    (91001, 1, 'VillageHead', '00000000-0000-0000-0000-000000091001', now()),
    (91003, 2, 'VillagePresident', '00000000-0000-0000-0000-000000091002', now());
\endif