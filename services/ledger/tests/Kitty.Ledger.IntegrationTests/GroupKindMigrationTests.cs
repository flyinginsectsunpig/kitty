using Kitty.Ledger.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using Testcontainers.PostgreSql;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>
/// Moves real rows across GroupKindsDraft on a private Postgres. Before it a household was a plan board with a coordinator
/// member; that exact member has to come through as the group's coordinator, and back again on a rollback.
/// </summary>
public sealed class GroupKindMigrationTests(MigrationPostgres postgres) : IClassFixture<MigrationPostgres>
{
    private const string DropPersonal = "20261218091622_DropPersonal";
    private const string GroupKindsDraft = "20261218114658_GroupKindsDraft";

    private sealed record Legacy(Guid Creator, Guid Household, Guid CreatorMember, Guid Coordinator, Guid CoordinatorUser,
        Guid CasualWithBoard, Guid CasualWithoutBoard);

    [Fact]
    public async Task Upgrade_keeps_the_exact_non_creator_coordinator_and_makes_every_other_group_casual()
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await LegacyDatabaseAsync(ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var legacy = await SeedLegacyAsync(data, ct);
        var boards = await LegacyBoardsAsync(data, ct);
        var untouched = await FingerprintAsync(data, ct);

        await MigrateAsync(connection, GroupKindsDraft, ct);

        var groups = await GroupsAsync(data, ct);
        Assert.NotEqual(legacy.CreatorMember, legacy.Coordinator);
        Assert.Equal(("household", (Guid?)legacy.Coordinator), groups[legacy.Household]);
        Assert.Equal(("casual", (Guid?)null), groups[legacy.CasualWithBoard]);
        Assert.Equal(("casual", (Guid?)null), groups[legacy.CasualWithoutBoard]);
        Assert.Equal(3, groups.Count);

        Assert.False(await HasColumnAsync(data, "PlanBoards", "CoordinatorId", ct));
        Assert.Equal("'casual'::text", await ScalarAsync<string>(data, """
            SELECT column_default::text FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'Groups' AND column_name = 'Kind'
            """, ct));
        Assert.Equal(new SortedDictionary<Guid, int>(boards.ToDictionary(b => b.Key, b => b.Value.Version)), await BoardVersionsAsync(data, ct));
        Assert.Equal(untouched, await FingerprintAsync(data, ct));
        Assert.Equal(GroupKindsDraft, await LatestMigrationAsync(data, ct));
    }

    [Fact]
    public async Task Downgrade_restores_coordinators_including_a_new_household_without_a_board_and_upgrades_again()
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await LegacyDatabaseAsync(ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var legacy = await SeedLegacyAsync(data, ct);
        var before = await LegacyBoardsAsync(data, ct);
        await MigrateAsync(connection, GroupKindsDraft, ct);

        // A household made after the upgrade that has never written to its plan, so it has no board yet.
        var (fresh, freshCoordinator) = await SeedNewHouseholdAsync(data, ct);
        var untouched = await FingerprintAsync(data, ct);

        await MigrateAsync(connection, DropPersonal, ct);

        Assert.Equal(DropPersonal, await LatestMigrationAsync(data, ct));
        Assert.False(await HasColumnAsync(data, "Groups", "Kind", ct));
        Assert.False(await HasColumnAsync(data, "Groups", "CoordinatorMemberId", ct));
        var boards = await LegacyBoardsAsync(data, ct);
        Assert.Equal((7, (Guid?)legacy.Coordinator), boards[legacy.Household]);
        Assert.Equal(before[legacy.Household], boards[legacy.Household]);
        Assert.Equal(before[legacy.CasualWithBoard], boards[legacy.CasualWithBoard]);
        Assert.False(boards.ContainsKey(legacy.CasualWithoutBoard));
        Assert.Equal((0, (Guid?)freshCoordinator), boards[fresh]);
        Assert.Equal(before.Count + 1, boards.Count);
        Assert.Equal(untouched, await FingerprintAsync(data, ct));

        await MigrateAsync(connection, GroupKindsDraft, ct);

        var groups = await GroupsAsync(data, ct);
        Assert.Equal(("household", (Guid?)legacy.Coordinator), groups[legacy.Household]);
        Assert.Equal(("household", (Guid?)freshCoordinator), groups[fresh]);
        Assert.Equal(("casual", (Guid?)null), groups[legacy.CasualWithBoard]);
        Assert.Equal(("casual", (Guid?)null), groups[legacy.CasualWithoutBoard]);
        Assert.Equal(untouched, await FingerprintAsync(data, ct));
    }

    [Theory]
    [InlineData("orphan")]
    [InlineData("cross-group")]
    [InlineData("former")]
    [InlineData("placeholder")]
    public async Task Upgrade_refuses_a_coordinator_who_is_not_an_active_member_of_the_group_and_changes_nothing(string flaw)
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await LegacyDatabaseAsync(ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var legacy = await SeedLegacyAsync(data, ct);

        var broken = Guid.NewGuid();
        var odd = Guid.NewGuid();
        var coordinator = flaw switch
        {
            "orphan" => Guid.NewGuid(),
            "cross-group" => legacy.CreatorMember,
            _ => odd,
        };
        var formerUser = flaw == "former" ? $"'{legacy.CoordinatorUser}'" : "NULL";
        var oddMember = flaw is "former" or "placeholder"
            ? $"""INSERT INTO "Members" ("Id", "GroupId", "DisplayName", "UserId", "FormerUserId", "JoinedAt") VALUES ('{odd}', '{broken}', 'Odd', NULL, {formerUser}, now());"""
            : "";
        await ExecuteAsync(data, $"""
            INSERT INTO "Groups" ("Id", "Name", "BaseCurrency", "CreatedByUserId", "CreatedAt") VALUES ('{broken}', 'Broken', 'ZAR', '{legacy.Creator}', now());
            INSERT INTO "Members" ("Id", "GroupId", "DisplayName", "UserId", "JoinedAt") VALUES ('{Guid.NewGuid()}', '{broken}', 'Ama', '{legacy.Creator}', now());
            {oddMember}
            INSERT INTO "PlanBoards" ("GroupId", "Version", "CoordinatorId") VALUES ('{broken}', 5, '{coordinator}');
            """, ct);
        var boards = await LegacyBoardsAsync(data, ct);
        var untouched = await FingerprintAsync(data, ct);

        var error = await Assert.ThrowsAnyAsync<PostgresException>(() => MigrateAsync(connection, GroupKindsDraft, ct));

        Assert.Equal(PostgresErrorCodes.RaiseException, error.SqlState);
        Assert.Contains(broken.ToString(), error.MessageText, StringComparison.Ordinal);
        Assert.Contains(coordinator.ToString(), error.MessageText, StringComparison.Ordinal);
        Assert.Equal(DropPersonal, await LatestMigrationAsync(data, ct));
        Assert.False(await HasColumnAsync(data, "Groups", "Kind", ct));
        Assert.False(await HasColumnAsync(data, "Groups", "CoordinatorMemberId", ct));
        Assert.Equal(boards, await LegacyBoardsAsync(data, ct));
        Assert.Equal(untouched, await FingerprintAsync(data, ct));
    }

    [Theory]
    [InlineData("household without coordinator")]
    [InlineData("household with former coordinator")]
    [InlineData("casual with coordinator")]
    [InlineData("unknown kind")]
    public async Task Downgrade_refuses_a_group_the_old_schema_cannot_hold_and_changes_nothing(string flaw)
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await LegacyDatabaseAsync(ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var legacy = await SeedLegacyAsync(data, ct);
        await MigrateAsync(connection, GroupKindsDraft, ct);

        var change = flaw switch
        {
            "household without coordinator" => $"""UPDATE "Groups" SET "CoordinatorMemberId" = NULL WHERE "Id" = '{legacy.Household}'""",
            "household with former coordinator" =>
                $"""UPDATE "Members" SET "FormerUserId" = "UserId", "UserId" = NULL WHERE "Id" = '{legacy.Coordinator}'""",
            "casual with coordinator" =>
                $"""UPDATE "Groups" SET "CoordinatorMemberId" = '{legacy.CreatorMember}' WHERE "Id" = '{legacy.CasualWithBoard}'""",
            _ => $"""UPDATE "Groups" SET "Kind" = 'commune' WHERE "Id" = '{legacy.CasualWithoutBoard}'""",
        };
        await ExecuteAsync(data, change, ct);
        var groups = await GroupsAsync(data, ct);
        var versions = await BoardVersionsAsync(data, ct);
        var untouched = await FingerprintAsync(data, ct);

        var error = await Assert.ThrowsAnyAsync<PostgresException>(() => MigrateAsync(connection, DropPersonal, ct));

        Assert.Equal(PostgresErrorCodes.RaiseException, error.SqlState);
        Assert.Equal(GroupKindsDraft, await LatestMigrationAsync(data, ct));
        Assert.False(await HasColumnAsync(data, "PlanBoards", "CoordinatorId", ct));
        Assert.Equal(groups, await GroupsAsync(data, ct));
        Assert.Equal(versions, await BoardVersionsAsync(data, ct));
        Assert.Equal(untouched, await FingerprintAsync(data, ct));
    }

    /// <summary>A fresh database on the private server, migrated to the schema just before GroupKindsDraft.</summary>
    private async Task<string> LegacyDatabaseAsync(CancellationToken ct)
    {
        var connection = new NpgsqlConnectionStringBuilder(postgres.ConnectionString) { Database = $"kinds_{Guid.NewGuid():N}" }.ConnectionString;
        await using (var db = Context(connection))
            await db.GetService<IRelationalDatabaseCreator>().CreateAsync(ct);
        await MigrateAsync(connection, DropPersonal, ct);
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
    /// The pre-GroupKindsDraft shape: Ama created all three groups, but Ben's member row coordinates the household,
    /// so a migration that reached for the creator or a user id would be caught. Money sits on the household's board.
    /// </summary>
    private static async Task<Legacy> SeedLegacyAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        Guid ama = Guid.NewGuid(), ben = Guid.NewGuid();
        Guid household = Guid.NewGuid(), casualWithBoard = Guid.NewGuid(), casualWithoutBoard = Guid.NewGuid();
        Guid amaHome = Guid.NewGuid(), benHome = Guid.NewGuid(), gran = Guid.NewGuid();
        Guid rent = Guid.NewGuid(), expense = Guid.NewGuid();
        await ExecuteAsync(data, $"""
            INSERT INTO "Users" ("Id", "KeycloakSub", "DisplayName", "Email", "EmailVerified") VALUES
                ('{ama}', 'sub-{ama}', 'Ama', 'ama@example.com', TRUE),
                ('{ben}', 'sub-{ben}', 'Ben', NULL, FALSE);
            INSERT INTO "Groups" ("Id", "Name", "BaseCurrency", "Colour", "CreatedByUserId", "CreatedAt") VALUES
                ('{household}', 'Flat 4B', 'ZAR', 'teal', '{ama}', '2026-12-01T08:00:00Z'),
                ('{casualWithBoard}', 'Trip', 'EUR', NULL, '{ama}', '2026-12-02T08:00:00Z'),
                ('{casualWithoutBoard}', 'Dinners', 'ZAR', NULL, '{ama}', '2026-12-03T08:00:00Z');
            INSERT INTO "Members" ("Id", "GroupId", "DisplayName", "UserId", "FormerUserId", "PaymentDetails", "JoinedAt") VALUES
                ('{amaHome}', '{household}', 'Ama', '{ama}', NULL, 'FNB 123', '2026-12-01T08:00:00Z'),
                ('{benHome}', '{household}', 'Ben', '{ben}', NULL, NULL, '2026-12-01T09:00:00Z'),
                ('{gran}', '{household}', 'Gran', NULL, NULL, NULL, '2026-12-01T10:00:00Z'),
                ('{Guid.NewGuid()}', '{casualWithBoard}', 'Ama', '{ama}', NULL, NULL, '2026-12-02T08:00:00Z'),
                ('{Guid.NewGuid()}', '{casualWithBoard}', 'Ben', '{ben}', NULL, NULL, '2026-12-02T08:00:00Z'),
                ('{Guid.NewGuid()}', '{casualWithoutBoard}', 'Ama', '{ama}', NULL, NULL, '2026-12-03T08:00:00Z');
            INSERT INTO "PlanBoards" ("GroupId", "Version", "CoordinatorId") VALUES
                ('{household}', 7, '{benHome}'),
                ('{casualWithBoard}', 3, NULL);
            INSERT INTO "PlanAlert" ("GroupId", "MemberId", "LastSent") VALUES ('{household}', '{benHome}', '2026-12-10');
            INSERT INTO "Expenses" ("Id", "GroupId", "Description", "Category", "Currency", "AmountMinor", "OccurredOn", "SplitMethod",
                                    "CreatedByUserId", "CreatedAt", "UpdatedAt", "Version") VALUES
                ('{expense}', '{household}', 'Rent', 'rent', 'ZAR', 950000, '2026-12-01', 'Shares', '{ben}',
                 '2026-12-01T12:00:00Z', '2026-12-01T12:00:00Z', 1);
            INSERT INTO "PlanRecords" ("Id", "GroupId", "Kind", "Title", "Category", "CreatorId", "HolderId", "ClaimedBy",
                                       "AmountMinor", "DueOn", "SeriesId", "Estimated", "Cancelled") VALUES
                ('{rent}', '{household}', 'bill', 'Rent', 'rent', '{amaHome}', NULL, '{benHome}', 950000, '2026-12-01', NULL, FALSE, FALSE);
            INSERT INTO "PlanEntries" ("Id", "GroupId", "Sequence", "ItemId", "ActorId", "MemberId", "Action", "AmountMinor", "Date",
                                       "ExpenseId", "ReversesId", "Reversed", "Note") VALUES
                ('{Guid.NewGuid()}', '{household}', 6, '{rent}', '{amaHome}', NULL, 'bill', 950000, '2026-12-01', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 7, '{rent}', '{benHome}', NULL, 'pay', 950000, '2026-12-01', '{expense}', NULL, FALSE, 'December');
            """, ct);
        return new Legacy(ama, household, amaHome, benHome, ben, casualWithBoard, casualWithoutBoard);
    }

    /// <summary>A household created on the new schema, coordinated by someone other than its creator, with no plan board.</summary>
    private static async Task<(Guid Group, Guid Coordinator)> SeedNewHouseholdAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        Guid cara = Guid.NewGuid(), dan = Guid.NewGuid(), group = Guid.NewGuid(), danMember = Guid.NewGuid();
        await ExecuteAsync(data, $"""
            INSERT INTO "Users" ("Id", "KeycloakSub", "DisplayName", "EmailVerified") VALUES
                ('{cara}', 'sub-{cara}', 'Cara', FALSE), ('{dan}', 'sub-{dan}', 'Dan', FALSE);
            INSERT INTO "Groups" ("Id", "Name", "BaseCurrency", "CreatedByUserId", "CreatedAt", "Kind", "CoordinatorMemberId") VALUES
                ('{group}', 'New flat', 'ZAR', '{cara}', '2026-12-18T08:00:00Z', 'household', '{danMember}');
            INSERT INTO "Members" ("Id", "GroupId", "DisplayName", "UserId", "JoinedAt") VALUES
                ('{Guid.NewGuid()}', '{group}', 'Cara', '{cara}', '2026-12-18T08:00:00Z'),
                ('{danMember}', '{group}', 'Dan', '{dan}', '2026-12-18T08:00:00Z');
            """, ct);
        return (group, danMember);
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

    private static async Task<bool> HasColumnAsync(NpgsqlDataSource data, string table, string column, CancellationToken ct)
    {
        await using var command = data.CreateCommand("""
            SELECT EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2)
            """);
        command.Parameters.Add(new NpgsqlParameter { Value = table });
        command.Parameters.Add(new NpgsqlParameter { Value = column });
        return (bool)(await command.ExecuteScalarAsync(ct))!;
    }

    private static async Task<SortedDictionary<Guid, (string Kind, Guid? Coordinator)>> GroupsAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        var groups = new SortedDictionary<Guid, (string, Guid?)>();
        await using var command = data.CreateCommand("""SELECT "Id", "Kind", "CoordinatorMemberId" FROM "Groups" """);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            groups.Add(reader.GetGuid(0), (reader.GetString(1), reader.IsDBNull(2) ? null : (Guid?)reader.GetGuid(2)));
        return groups;
    }

    /// <summary>Plan boards in the pre-GroupKindsDraft shape, which still carries the coordinator.</summary>
    private static async Task<SortedDictionary<Guid, (int Version, Guid? Coordinator)>> LegacyBoardsAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        var boards = new SortedDictionary<Guid, (int, Guid?)>();
        await using var command = data.CreateCommand("""SELECT "GroupId", "Version", "CoordinatorId" FROM "PlanBoards" """);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            boards.Add(reader.GetGuid(0), (reader.GetInt32(1), reader.IsDBNull(2) ? null : (Guid?)reader.GetGuid(2)));
        return boards;
    }

    private static async Task<SortedDictionary<Guid, int>> BoardVersionsAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        var versions = new SortedDictionary<Guid, int>();
        await using var command = data.CreateCommand("""SELECT "GroupId", "Version" FROM "PlanBoards" """);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct)) versions.Add(reader.GetGuid(0), reader.GetInt32(1));
        return versions;
    }

    /// <summary>
    /// Every row of the tables the migration must leave alone, plus the Groups columns both schemas share, as text.
    /// Plan boards are left out on purpose: the tests check their versions and coordinators directly.
    /// </summary>
    private static Task<string> FingerprintAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        string[] sources =
        [
            "\"Users\"", "\"Members\"", "\"Expenses\"", "\"PlanRecords\"", "\"PlanEntries\"", "\"PlanAlert\"",
            "(SELECT \"Id\", \"Name\", \"BaseCurrency\", \"Colour\", \"CreatedByUserId\", \"CreatedAt\" FROM \"Groups\")",
        ];
        var parts = sources.Select(s => $"(SELECT coalesce(string_agg(t::text, '|' ORDER BY t::text), '') FROM {s} t)");
        return ScalarAsync<string>(data, $"SELECT {string.Join(" || '#' || ", parts)}", ct);
    }
}

/// <summary>A Postgres server (pgvector image, same as production) that only the migration tests use; each test makes its own database on it.</summary>
public sealed class MigrationPostgres : IAsyncLifetime
{
    private readonly PostgreSqlContainer _postgres = new PostgreSqlBuilder("pgvector/pgvector:pg17").Build();

    public string ConnectionString => _postgres.GetConnectionString();

    public async ValueTask InitializeAsync() => await _postgres.StartAsync();

    public async ValueTask DisposeAsync() => await _postgres.DisposeAsync();
}
