using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kitty.Ledger.Data.Migrations
{
    /// <inheritdoc />
    public partial class GroupKindsDraft : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // A household used to be a plan board with a coordinator member. Refuse the whole migration if any
            // coordinator isn't an active member of that board's group, rather than quietly making it casual.
            // The share locks hold the checked rows still until the copy below is done.
            migrationBuilder.Sql("""
                LOCK TABLE "Groups", "Members", "PlanBoards" IN SHARE MODE;
                DO $$
                DECLARE bad record;
                BEGIN
                    SELECT b."GroupId", b."CoordinatorId" INTO bad
                    FROM "PlanBoards" b
                    LEFT JOIN "Members" m ON m."Id" = b."CoordinatorId"
                    WHERE b."CoordinatorId" IS NOT NULL
                      AND (m."Id" IS NULL OR m."GroupId" <> b."GroupId" OR m."FormerUserId" IS NOT NULL OR m."UserId" IS NULL)
                    ORDER BY b."GroupId"
                    LIMIT 1;
                    IF FOUND THEN
                        RAISE EXCEPTION 'Group % has plan coordinator % who is not an active member of it; fix the row before migrating.',
                            bad."GroupId", bad."CoordinatorId";
                    END IF;
                END $$;
                """);

            migrationBuilder.AddColumn<Guid>(
                name: "CoordinatorMemberId",
                table: "Groups",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Kind",
                table: "Groups",
                type: "text",
                nullable: false,
                defaultValue: "casual");

            migrationBuilder.Sql("""
                UPDATE "Groups" g
                SET "Kind" = 'household', "CoordinatorMemberId" = b."CoordinatorId"
                FROM "PlanBoards" b
                WHERE b."GroupId" = g."Id" AND b."CoordinatorId" IS NOT NULL;
                """);

            migrationBuilder.DropColumn(
                name: "CoordinatorId",
                table: "PlanBoards");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // The old schema only knows a household as a plan board with a coordinator, so refuse anything it can't
            // hold instead of losing it: an unknown kind, a household without an active coordinator, a casual group with one.
            migrationBuilder.Sql("""
                LOCK TABLE "Groups", "Members", "PlanBoards" IN SHARE MODE;
                DO $$
                DECLARE bad record;
                BEGIN
                    SELECT g."Id", g."Kind", g."CoordinatorMemberId" INTO bad
                    FROM "Groups" g
                    LEFT JOIN "Members" m ON m."Id" = g."CoordinatorMemberId"
                    WHERE g."Kind" NOT IN ('casual', 'household')
                       OR (g."Kind" = 'casual' AND g."CoordinatorMemberId" IS NOT NULL)
                       OR (g."Kind" = 'household' AND (m."Id" IS NULL OR m."GroupId" <> g."Id" OR m."FormerUserId" IS NOT NULL OR m."UserId" IS NULL))
                    ORDER BY g."Id"
                    LIMIT 1;
                    IF FOUND THEN
                        RAISE EXCEPTION 'Group % (kind %, coordinator %) cannot be kept by the older schema; fix the row before rolling back.',
                            bad."Id", bad."Kind", bad."CoordinatorMemberId";
                    END IF;
                END $$;
                """);

            migrationBuilder.AddColumn<Guid>(
                name: "CoordinatorId",
                table: "PlanBoards",
                type: "uuid",
                nullable: true);

            // A household that never wrote to its plan has no board yet; give it the empty one the app would create
            // (version 0) so the coordinator has somewhere to live. Casual groups keep their boards, or lack of one, as is.
            migrationBuilder.Sql("""
                UPDATE "PlanBoards" b
                SET "CoordinatorId" = g."CoordinatorMemberId"
                FROM "Groups" g
                WHERE g."Id" = b."GroupId" AND g."Kind" = 'household';

                INSERT INTO "PlanBoards" ("GroupId", "Version", "CoordinatorId")
                SELECT g."Id", 0, g."CoordinatorMemberId"
                FROM "Groups" g
                WHERE g."Kind" = 'household'
                  AND NOT EXISTS (SELECT 1 FROM "PlanBoards" b WHERE b."GroupId" = g."Id");
                """);

            migrationBuilder.DropColumn(
                name: "CoordinatorMemberId",
                table: "Groups");

            migrationBuilder.DropColumn(
                name: "Kind",
                table: "Groups");
        }
    }
}
