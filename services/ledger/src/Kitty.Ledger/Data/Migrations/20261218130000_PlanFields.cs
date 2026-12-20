using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kitty.Ledger.Data.Migrations
{
    /// <summary>
    /// Budget tags on expenses, per-member asks and budget periods, all nullable: every existing row keeps its meaning and a
    /// budget without a period stays monthly. Hand-written with no designer; the model snapshot carries the full model.
    /// </summary>
    [DbContext(typeof(LedgerDbContext))]
    [Migration("20261218130000_PlanFields")]
    public partial class PlanFields : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "PlanId",
                table: "Expenses",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "AskPerMemberMinor",
                table: "PlanRecords",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<DateOnly>(
                name: "BudgetEndsOn",
                table: "PlanRecords",
                type: "date",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "BudgetPeriod",
                table: "PlanRecords",
                type: "character varying(10)",
                maxLength: 10,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_Expenses_PlanId",
                table: "Expenses",
                column: "PlanId",
                filter: "\"PlanId\" IS NOT NULL");

            migrationBuilder.AddCheckConstraint(
                name: "CK_PlanRecords_AskPerMemberMinor",
                table: "PlanRecords",
                sql: "\"AskPerMemberMinor\" IS NULL OR \"AskPerMemberMinor\" > 0");

            migrationBuilder.AddCheckConstraint(
                name: "CK_PlanRecords_BudgetEndsOn",
                table: "PlanRecords",
                sql: "(\"BudgetEndsOn\" IS NOT NULL) = (\"BudgetPeriod\" IS NOT DISTINCT FROM 'until')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_PlanRecords_BudgetPeriod",
                table: "PlanRecords",
                sql: "\"BudgetPeriod\" IS NULL OR (\"Kind\" = 'budget' AND \"BudgetPeriod\" IN ('monthly', 'until'))");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Dropping the columns would quietly lose tags, asks and until budgets, so refuse while any exist (deleted
            // expenses included). A stored 'monthly' means what an empty period already means, so it may go.
            migrationBuilder.Sql("""
                DO $$
                DECLARE
                    tagged bigint;
                    asks bigint;
                    one_off bigint;
                BEGIN
                    SELECT count(*) INTO tagged FROM "Expenses" WHERE "PlanId" IS NOT NULL;
                    SELECT count(*) FILTER (WHERE "AskPerMemberMinor" IS NOT NULL),
                           count(*) FILTER (WHERE "BudgetEndsOn" IS NOT NULL OR "BudgetPeriod" <> 'monthly')
                      INTO asks, one_off
                      FROM "PlanRecords";
                    IF tagged > 0 OR asks > 0 OR one_off > 0 THEN
                        RAISE EXCEPTION 'PlanFields rollback would discard % tagged expense(s), % member ask(s) and % non-monthly budget(s); clear them first',
                            tagged, asks, one_off;
                    END IF;
                END $$;
                """);

            migrationBuilder.DropCheckConstraint(
                name: "CK_PlanRecords_AskPerMemberMinor",
                table: "PlanRecords");

            migrationBuilder.DropCheckConstraint(
                name: "CK_PlanRecords_BudgetEndsOn",
                table: "PlanRecords");

            migrationBuilder.DropCheckConstraint(
                name: "CK_PlanRecords_BudgetPeriod",
                table: "PlanRecords");

            migrationBuilder.DropIndex(
                name: "IX_Expenses_PlanId",
                table: "Expenses");

            migrationBuilder.DropColumn(
                name: "PlanId",
                table: "Expenses");

            migrationBuilder.DropColumn(
                name: "AskPerMemberMinor",
                table: "PlanRecords");

            migrationBuilder.DropColumn(
                name: "BudgetEndsOn",
                table: "PlanRecords");

            migrationBuilder.DropColumn(
                name: "BudgetPeriod",
                table: "PlanRecords");
        }
    }
}
