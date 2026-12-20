using Kitty.Ledger.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>
/// Moves real rows across PlanFields on a private Postgres. The new columns arrive empty and nullable, every coordinator,
/// balance, expense and plan comes through untouched, and a rollback refuses to throw away a tag, an ask or an until budget.
/// </summary>
public sealed class PlanFieldsMigrationTests(MigrationPostgres postgres) : IClassFixture<MigrationPostgres>
{
    private const string GroupKindsDraft = "20261218114658_GroupKindsDraft";
    private const string PlanFields = "20261218130000_PlanFields";

    private static readonly (string Table, string Column)[] NewColumns =
        [("Expenses", "PlanId"), ("PlanRecords", "AskPerMemberMinor"), ("PlanRecords", "BudgetPeriod"), ("PlanRecords", "BudgetEndsOn")];

    private sealed record Seeded(Guid Household, Guid Coordinator, Guid Rent, Guid Bill, Guid Budget);

    [Fact]
    public async Task Upgrade_adds_empty_nullable_fields_and_keeps_every_coordinator_balance_expense_and_plan()
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(GroupKindsDraft, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var seeded = await SeedAsync(data, ct);
        var untouched = await FingerprintAsync(data, withNewColumns: false, ct);

        await MigrateAsync(connection, PlanFields, ct);

        Assert.Equal(PlanFields, await LatestMigrationAsync(data, ct));
        Assert.Equal(untouched, await FingerprintAsync(data, withNewColumns: false, ct));
        Assert.Equal(seeded.Coordinator, await ScalarAsync<Guid>(data,
            $"""SELECT "CoordinatorMemberId" FROM "Groups" WHERE "Id" = '{seeded.Household}'""", ct));
        foreach (var (table, column) in NewColumns)
            Assert.Equal("YES", await NullableAsync(data, table, column, ct));
        Assert.Equal(0L, await ScalarAsync<long>(data, """
            SELECT (SELECT count(*) FROM "Expenses" WHERE "PlanId" IS NOT NULL)
                 + (SELECT count(*) FROM "PlanRecords"
                    WHERE "AskPerMemberMinor" IS NOT NULL OR "BudgetPeriod" IS NOT NULL OR "BudgetEndsOn" IS NOT NULL)
            """, ct));
        Assert.True(await HasIndexAsync(data, "IX_Expenses_PlanId", ct));
        Assert.Equal(3L, await CheckConstraintsAsync(data, ct));
        // The tag is a plain id: no foreign key, so nothing can cascade from a plan item onto an expense.
        Assert.Equal(0L, await ScalarAsync<long>(data, """
            SELECT count(*) FROM pg_constraint
            WHERE conrelid = '"Expenses"'::regclass AND contype = 'f'
              AND conkey @> ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = '"Expenses"'::regclass AND attname = 'PlanId')]
            """, ct));
    }

    [Theory]
    [InlineData("zero ask")]
    [InlineData("negative ask")]
    [InlineData("until without an end")]
    [InlineData("end on a monthly budget")]
    [InlineData("end without a period")]
    [InlineData("period on a bill")]
    [InlineData("unknown period")]
    public async Task Upgraded_schema_refuses_asks_and_periods_that_break_the_rules(string flaw)
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(GroupKindsDraft, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var seeded = await SeedAsync(data, ct);
        await MigrateAsync(connection, PlanFields, ct);
        var change = flaw switch
        {
            "zero ask" => $"""UPDATE "PlanRecords" SET "AskPerMemberMinor" = 0 WHERE "Id" = '{seeded.Bill}'""",
            "negative ask" => $"""UPDATE "PlanRecords" SET "AskPerMemberMinor" = -500 WHERE "Id" = '{seeded.Bill}'""",
            "until without an end" => $"""UPDATE "PlanRecords" SET "BudgetPeriod" = 'until' WHERE "Id" = '{seeded.Budget}'""",
            "end on a monthly budget" =>
                $"""UPDATE "PlanRecords" SET "BudgetPeriod" = 'monthly', "BudgetEndsOn" = '2027-01-31' WHERE "Id" = '{seeded.Budget}'""",
            "end without a period" => $"""UPDATE "PlanRecords" SET "BudgetEndsOn" = '2027-01-31' WHERE "Id" = '{seeded.Budget}'""",
            "period on a bill" => $"""UPDATE "PlanRecords" SET "BudgetPeriod" = 'monthly' WHERE "Id" = '{seeded.Bill}'""",
            _ => $"""UPDATE "PlanRecords" SET "BudgetPeriod" = 'weekly' WHERE "Id" = '{seeded.Budget}'""",
        };
        var untouched = await FingerprintAsync(data, withNewColumns: true, ct);

        var error = await Assert.ThrowsAnyAsync<PostgresException>(() => ExecuteAsync(data, change, ct));

        Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        Assert.Equal(untouched, await FingerprintAsync(data, withNewColumns: true, ct));
    }

    [Fact]
    public async Task Downgrade_with_nothing_but_monthly_periods_drops_the_fields_and_upgrades_again_without_loss()
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(GroupKindsDraft, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var seeded = await SeedAsync(data, ct);
        var legacy = await FingerprintAsync(data, withNewColumns: false, ct);
        await MigrateAsync(connection, PlanFields, ct);
        // New code stores "monthly" on the budgets it creates; an empty period means the same, so nothing is lost dropping it.
        await ExecuteAsync(data, $"""UPDATE "PlanRecords" SET "BudgetPeriod" = 'monthly' WHERE "Id" = '{seeded.Budget}'""", ct);

        await MigrateAsync(connection, GroupKindsDraft, ct);

        Assert.Equal(GroupKindsDraft, await LatestMigrationAsync(data, ct));
        foreach (var (table, column) in NewColumns)
            Assert.Null(await NullableAsync(data, table, column, ct));
        Assert.False(await HasIndexAsync(data, "IX_Expenses_PlanId", ct));
        Assert.Equal(0L, await CheckConstraintsAsync(data, ct));
        Assert.Equal(legacy, await FingerprintAsync(data, withNewColumns: false, ct));

        await MigrateAsync(connection, PlanFields, ct);

        Assert.Equal(PlanFields, await LatestMigrationAsync(data, ct));
        Assert.Equal(legacy, await FingerprintAsync(data, withNewColumns: false, ct));
        Assert.True(await ScalarAsync<bool>(data, $"""SELECT "BudgetPeriod" IS NULL FROM "PlanRecords" WHERE "Id" = '{seeded.Budget}'""", ct));
        Assert.Equal(3L, await CheckConstraintsAsync(data, ct));
    }

    [Theory]
    [InlineData("tagged expense")]
    [InlineData("tagged deleted expense")]
    [InlineData("ask")]
    [InlineData("until budget")]
    public async Task Downgrade_refuses_to_discard_tags_asks_or_until_budgets_and_changes_nothing(string kept)
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(GroupKindsDraft, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var seeded = await SeedAsync(data, ct);
        await MigrateAsync(connection, PlanFields, ct);
        var change = kept switch
        {
            "tagged expense" => $"""UPDATE "Expenses" SET "PlanId" = '{seeded.Budget}' WHERE "Id" = '{seeded.Rent}'""",
            "tagged deleted expense" =>
                $"""UPDATE "Expenses" SET "PlanId" = '{seeded.Budget}', "DeletedAt" = '2026-12-19T08:00:00Z' WHERE "Id" = '{seeded.Rent}'""",
            "ask" => $"""UPDATE "PlanRecords" SET "AskPerMemberMinor" = 2500 WHERE "Id" = '{seeded.Bill}'""",
            _ => $"""UPDATE "PlanRecords" SET "BudgetPeriod" = 'until', "BudgetEndsOn" = '2027-01-31' WHERE "Id" = '{seeded.Budget}'""",
        };
        await ExecuteAsync(data, change, ct);
        var untouched = await FingerprintAsync(data, withNewColumns: true, ct);

        var error = await Assert.ThrowsAnyAsync<PostgresException>(() => MigrateAsync(connection, GroupKindsDraft, ct));

        Assert.Equal(PostgresErrorCodes.RaiseException, error.SqlState);
        Assert.Contains("PlanFields rollback", error.MessageText, StringComparison.Ordinal);
        Assert.Equal(PlanFields, await LatestMigrationAsync(data, ct));
        foreach (var (table, column) in NewColumns)
            Assert.Equal("YES", await NullableAsync(data, table, column, ct));
        Assert.True(await HasIndexAsync(data, "IX_Expenses_PlanId", ct));
        Assert.Equal(3L, await CheckConstraintsAsync(data, ct));
        Assert.Equal(untouched, await FingerprintAsync(data, withNewColumns: true, ct));
    }

    /// <summary>A fresh database on the private server, migrated to the given migration.</summary>
    private async Task<string> DatabaseAtAsync(string migration, CancellationToken ct)
    {
        var connection = new NpgsqlConnectionStringBuilder(postgres.ConnectionString) { Database = $"plan_fields_{Guid.NewGuid():N}" }.ConnectionString;
        await using (var db = Context(connection))
            await db.GetService<IRelationalDatabaseCreator>().CreateAsync(ct);
        await MigrateAsync(connection, migration, ct);
        return connection;
    }

    private static LedgerDbContext Context(string connection) =>
        new(new DbContextOptionsBuilder<LedgerDbContext>().UseNpgsql(connection).Options);

    private static async Task MigrateAsync(string connection, string target, CancellationToken ct)
    {
        await using var db = Context(connection);
        await db.GetService<IMigrator>().MigrateAsync(target, ct);
    }

    /// <summary>
    /// The GroupKindsDraft shape with money everywhere PlanFields could touch: a household coordinated by Ben (not its creator),
    /// a shared expense with payers and shares, a payment, a foreign-currency expense in another group, a bill and a budget.
    /// </summary>
    private static async Task<Seeded> SeedAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        Guid ama = Guid.NewGuid(), ben = Guid.NewGuid(), household = Guid.NewGuid(), trip = Guid.NewGuid();
        Guid amaHome = Guid.NewGuid(), benHome = Guid.NewGuid(), gran = Guid.NewGuid(), amaTrip = Guid.NewGuid(), benTrip = Guid.NewGuid();
        Guid rent = Guid.NewGuid(), dinner = Guid.NewGuid(), settlement = Guid.NewGuid(), bill = Guid.NewGuid(), budget = Guid.NewGuid();
        await ExecuteAsync(data, $"""
            INSERT INTO "Users" ("Id", "KeycloakSub", "DisplayName", "Email", "EmailVerified") VALUES
                ('{ama}', 'sub-{ama}', 'Ama', 'ama@example.com', TRUE),
                ('{ben}', 'sub-{ben}', 'Ben', NULL, FALSE);
            INSERT INTO "Groups" ("Id", "Name", "BaseCurrency", "Colour", "CreatedByUserId", "CreatedAt", "Kind", "CoordinatorMemberId") VALUES
                ('{household}', 'Flat 4B', 'ZAR', 'teal', '{ama}', '2026-12-01T08:00:00Z', 'household', '{benHome}'),
                ('{trip}', 'Trip', 'EUR', NULL, '{ama}', '2026-12-02T08:00:00Z', 'casual', NULL);
            INSERT INTO "Members" ("Id", "GroupId", "DisplayName", "UserId", "FormerUserId", "PaymentDetails", "JoinedAt") VALUES
                ('{amaHome}', '{household}', 'Ama', '{ama}', NULL, 'FNB 123', '2026-12-01T08:00:00Z'),
                ('{benHome}', '{household}', 'Ben', '{ben}', NULL, NULL, '2026-12-01T09:00:00Z'),
                ('{gran}', '{household}', 'Gran', NULL, NULL, NULL, '2026-12-01T10:00:00Z'),
                ('{amaTrip}', '{trip}', 'Ama', '{ama}', NULL, NULL, '2026-12-02T08:00:00Z'),
                ('{benTrip}', '{trip}', 'Ben', '{ben}', NULL, NULL, '2026-12-02T08:00:00Z');
            INSERT INTO "PlanBoards" ("GroupId", "Version") VALUES ('{household}', 8);
            INSERT INTO "PlanAlert" ("GroupId", "MemberId", "LastSent") VALUES ('{household}', '{benHome}', '2026-12-10');
            INSERT INTO "Expenses" ("Id", "GroupId", "Description", "Category", "Currency", "AmountMinor", "OccurredOn", "SplitMethod",
                                    "CreatedByUserId", "CreatedAt", "UpdatedAt", "Version", "FxRate", "FxRateDate", "FxRateSource", "ConvertedAmountMinor") VALUES
                ('{rent}', '{household}', 'Rent', 'rent', 'ZAR', 950000, '2026-12-01', 'Shares', '{ben}',
                 '2026-12-01T12:00:00Z', '2026-12-01T12:00:00Z', 1, NULL, NULL, NULL, NULL),
                ('{dinner}', '{trip}', 'Dinner', 'food', 'USD', 4000, '2026-12-03', 'Equal', '{ama}',
                 '2026-12-03T20:00:00Z', '2026-12-03T20:00:00Z', 2, 0.9, '2026-12-02', 'ecb', 3600);
            INSERT INTO "ExpensePayers" ("ExpenseId", "MemberId", "AmountMinor") VALUES
                ('{rent}', '{benHome}', 950000), ('{dinner}', '{amaTrip}', 4000);
            INSERT INTO "ExpenseShares" ("ExpenseId", "MemberId", "AmountMinor", "InputValue") VALUES
                ('{rent}', '{amaHome}', 475000, 1), ('{rent}', '{benHome}', 475000, 1),
                ('{dinner}', '{amaTrip}', 2000, NULL), ('{dinner}', '{benTrip}', 2000, NULL);
            INSERT INTO "Settlements" ("Id", "GroupId", "FromMemberId", "ToMemberId", "Currency", "AmountMinor", "CreatedByUserId",
                                       "CreatedAt", "PaidInGroupCurrency") VALUES
                ('{settlement}', '{household}', '{amaHome}', '{benHome}', 'ZAR', 100000, '{ama}', '2026-12-05T08:00:00Z', FALSE);
            INSERT INTO "PlanRecords" ("Id", "GroupId", "Kind", "Title", "Category", "CreatorId", "HolderId", "ClaimedBy",
                                       "AmountMinor", "DueOn", "SeriesId", "Estimated", "Cancelled") VALUES
                ('{bill}', '{household}', 'bill', 'Rent', 'rent', '{amaHome}', NULL, '{benHome}', 950000, '2026-12-01', NULL, FALSE, FALSE),
                ('{budget}', '{household}', 'budget', 'Groceries', 'groceries', '{benHome}', NULL, NULL, 400000, '2026-12-01', NULL, FALSE, FALSE);
            INSERT INTO "PlanEntries" ("Id", "GroupId", "Sequence", "ItemId", "ActorId", "MemberId", "Action", "AmountMinor", "Date",
                                       "ExpenseId", "ReversesId", "Reversed", "Note") VALUES
                ('{Guid.NewGuid()}', '{household}', 6, '{bill}', '{amaHome}', NULL, 'bill', 950000, '2026-12-01', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 7, '{bill}', '{benHome}', NULL, 'pay', 950000, '2026-12-01', '{rent}', NULL, FALSE, 'December'),
                ('{Guid.NewGuid()}', '{household}', 8, '{budget}', '{benHome}', NULL, 'budget', 0, '2026-12-01', NULL, NULL, FALSE, '');
            """, ct);
        return new Seeded(household, benHome, rent, bill, budget);
    }

    private static async Task ExecuteAsync(NpgsqlDataSource data, string sql, CancellationToken ct)
    {
        await using var command = data.CreateCommand(sql);
        await command.ExecuteNonQueryAsync(ct);
    }

    private static async Task<T> ScalarAsync<T>(NpgsqlDataSource data, string sql, CancellationToken ct)
    {
        await using var command = data.CreateCommand(sql);
        return (T)(await command.ExecuteScalarAsync(ct))!;
    }

    private static Task<string> LatestMigrationAsync(NpgsqlDataSource data, CancellationToken ct) =>
        ScalarAsync<string>(data, """SELECT "MigrationId" FROM "__EFMigrationsHistory" ORDER BY "MigrationId" DESC LIMIT 1""", ct);

    /// <summary>"YES" or "NO" for a column that exists, null for one that doesn't.</summary>
    private static async Task<string?> NullableAsync(NpgsqlDataSource data, string table, string column, CancellationToken ct)
    {
        await using var command = data.CreateCommand("""
            SELECT is_nullable FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2
            """);
        command.Parameters.Add(new NpgsqlParameter { Value = table });
        command.Parameters.Add(new NpgsqlParameter { Value = column });
        return await command.ExecuteScalarAsync(ct) as string;
    }

    private static async Task<bool> HasIndexAsync(NpgsqlDataSource data, string index, CancellationToken ct)
    {
        await using var command = data.CreateCommand(
            "SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = $1)");
        command.Parameters.Add(new NpgsqlParameter { Value = index });
        return (bool)(await command.ExecuteScalarAsync(ct))!;
    }

    private static Task<long> CheckConstraintsAsync(NpgsqlDataSource data, CancellationToken ct) =>
        ScalarAsync<long>(data, """
            SELECT count(*) FROM pg_constraint
            WHERE conrelid = '"PlanRecords"'::regclass AND contype = 'c'
              AND conname IN ('CK_PlanRecords_AskPerMemberMinor', 'CK_PlanRecords_BudgetEndsOn', 'CK_PlanRecords_BudgetPeriod')
            """, ct);

    /// <summary>
    /// Every row of the tables PlanFields touches or must leave alone, as text. Without the new columns it reads the same on
    /// either side of the migration, so equal fingerprints show nothing else moved.
    /// </summary>
    private static Task<string> FingerprintAsync(NpgsqlDataSource data, bool withNewColumns, CancellationToken ct)
    {
        string[] tables = ["Users", "Groups", "Members", "Expenses", "ExpensePayers", "ExpenseShares", "Settlements",
            "PlanBoards", "PlanRecords", "PlanEntries", "PlanAlert"];
        var names = string.Join(",", NewColumns.Select(c => c.Column));
        var drop = withNewColumns ? "" : $" - '{{{names}}}'::text[]";
        var parts = tables.Select(t =>
            $"(SELECT coalesce(string_agg(r, '|' ORDER BY r), '') FROM (SELECT (to_jsonb(x){drop})::text AS r FROM \"{t}\" x) s)");
        return ScalarAsync<string>(data, $"SELECT {string.Join(" || '#' || ", parts)}", ct);
    }
}
