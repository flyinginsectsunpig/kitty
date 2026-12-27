using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kitty.Ledger.Data.Migrations
{
    /// <summary>
    /// The estimate a monthly bill's first record carried before it was finalised, nullable and empty: unfinalised series
    /// already hold their estimate, and a series finalised before this has none to recover, so no row is written. Hand-written
    /// with no designer; the model snapshot carries the full model.
    /// </summary>
    [DbContext(typeof(LedgerDbContext))]
    [Migration("20261221230000_SeriesEstimate")]
    public partial class SeriesEstimate : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "SeriesEstimateMinor",
                table: "PlanRecords",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_PlanRecords_SeriesEstimateMinor",
                table: "PlanRecords",
                sql: "\"SeriesEstimateMinor\" IS NULL OR (\"SeriesEstimateMinor\" > 0 AND \"Kind\" = 'bill' AND NOT \"Estimated\")");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Dropping the column would quietly lose each kept estimate, and the code before this would then repeat a finalised
            // total into every later month, so refuse while any is stored, stopped and cancelled series included.
            migrationBuilder.Sql("""
                DO $$
                DECLARE
                    kept bigint;
                BEGIN
                    SELECT count(*) INTO kept FROM "PlanRecords" WHERE "SeriesEstimateMinor" IS NOT NULL;
                    IF kept > 0 THEN
                        RAISE EXCEPTION 'SeriesEstimate rollback would discard % kept series estimate(s); clear them first', kept;
                    END IF;
                END $$;
                """);

            migrationBuilder.DropCheckConstraint(
                name: "CK_PlanRecords_SeriesEstimateMinor",
                table: "PlanRecords");

            migrationBuilder.DropColumn(
                name: "SeriesEstimateMinor",
                table: "PlanRecords");
        }
    }
}
