using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kitty.Ledger.Data.Migrations
{
    /// <summary>
    /// Shared lists: a list is a plan record of kind 'list' that holds no money, its items a table of their own scoped to the
    /// list and its group, and an entry may name the item it changed. Every existing row keeps its meaning. Hand-written with
    /// no designer; the model snapshot carries the full model.
    /// </summary>
    [DbContext(typeof(LedgerDbContext))]
    [Migration("20261220180000_PlanLists")]
    public partial class PlanLists : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "ListItemId",
                table: "PlanEntries",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "PlanListItems",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    GroupId = table.Column<Guid>(type: "uuid", nullable: false),
                    PlanId = table.Column<Guid>(type: "uuid", nullable: false),
                    Text = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    Quantity = table.Column<int>(type: "integer", nullable: true),
                    EstimatedPriceMinor = table.Column<long>(type: "bigint", nullable: true),
                    AddedById = table.Column<Guid>(type: "uuid", nullable: false),
                    Position = table.Column<int>(type: "integer", nullable: false),
                    Ticked = table.Column<bool>(type: "boolean", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PlanListItems", x => x.Id);
                    table.CheckConstraint("CK_PlanListItems_EstimatedPriceMinor", "\"EstimatedPriceMinor\" IS NULL OR \"EstimatedPriceMinor\" >= 0");
                    table.CheckConstraint("CK_PlanListItems_Position", "\"Position\" >= 0");
                    table.CheckConstraint("CK_PlanListItems_Quantity", "\"Quantity\" IS NULL OR \"Quantity\" > 0");
                    table.ForeignKey(
                        name: "FK_PlanListItems_PlanBoards_GroupId",
                        column: x => x.GroupId,
                        principalTable: "PlanBoards",
                        principalColumn: "GroupId",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_PlanListItems_PlanRecords_PlanId",
                        column: x => x.PlanId,
                        principalTable: "PlanRecords",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PlanListItems_GroupId",
                table: "PlanListItems",
                column: "GroupId");

            migrationBuilder.CreateIndex(
                name: "IX_PlanListItems_PlanId_Position",
                table: "PlanListItems",
                columns: new[] { "PlanId", "Position" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_PlanRecords_List",
                table: "PlanRecords",
                sql: "\"Kind\" <> 'list' OR (\"AmountMinor\" = 0 AND \"AskPerMemberMinor\" IS NULL)");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Dropping the table would quietly lose every list's items, and a list record left behind would read as a pot to
            // the code before this, so refuse while any list or item exists, closed ones included.
            migrationBuilder.Sql("""
                DO $$
                DECLARE
                    lists bigint;
                    items bigint;
                BEGIN
                    SELECT count(*) INTO lists FROM "PlanRecords" WHERE "Kind" = 'list';
                    SELECT count(*) INTO items FROM "PlanListItems";
                    IF lists > 0 OR items > 0 THEN
                        RAISE EXCEPTION 'PlanLists rollback would discard % list(s) and % list item(s); clear them first',
                            lists, items;
                    END IF;
                END $$;
                """);

            migrationBuilder.DropCheckConstraint(
                name: "CK_PlanRecords_List",
                table: "PlanRecords");

            migrationBuilder.DropTable(
                name: "PlanListItems");

            migrationBuilder.DropColumn(
                name: "ListItemId",
                table: "PlanEntries");
        }
    }
}
