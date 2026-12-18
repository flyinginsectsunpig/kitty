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
            migrationBuilder.DropColumn(
                name: "CoordinatorId",
                table: "PlanBoards");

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
                defaultValue: "");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "CoordinatorMemberId",
                table: "Groups");

            migrationBuilder.DropColumn(
                name: "Kind",
                table: "Groups");

            migrationBuilder.AddColumn<Guid>(
                name: "CoordinatorId",
                table: "PlanBoards",
                type: "uuid",
                nullable: true);
        }
    }
}
