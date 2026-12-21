using System.Net;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>
/// Finalising the first month of an estimated monthly bill confirms that month only: later months the calendar makes still
/// start from the estimate, months already made keep theirs, and nothing else about bills, series or money changes.
/// </summary>
[Collection(ApiCollection.Name)]
public class SeriesEstimateTests(LedgerApiFactory factory)
{
    private const string Month = "2026-12";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static string Path(Guid g) => $"/groups/{g}/planning";
    private static async Task<PlanDto> Read(HttpClient c, Guid g) =>
        await (await c.GetAsync(Path(g) + "?month=" + Month, Ct)).ReadAsync<PlanDto>();
    private static PlanCommand Cmd(PlanDto p, string action, Guid? item = null, long minor = 0) =>
        new(Guid.NewGuid(), p.Version, Month, action, item, "Electricity", "utilities", minor, Date: new(2026, 12, 1));
    private static async Task<PlanDto> Run(HttpClient c, Guid g, PlanCommand command)
    {
        var r = await c.PostJsonAsync(Path(g), command);
        Assert.True(r.IsSuccessStatusCode, command.Action + " " + r.StatusCode + " " + (r.IsSuccessStatusCode ? "" : await r.Content.ReadAsStringAsync(Ct)));
        return await r.ReadAsync<PlanDto>();
    }

    private async Task Refresh(Guid g, DateOnly today)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<PlanningCalendar>().RunAsync(g, today, Ct);
    }

    private async Task<PlanRecord[]> Rows(Guid g)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().PlanRecords.AsNoTracking()
            .Where(r => r.GroupId == g).OrderBy(r => r.DueOn).ToArrayAsync(Ct);
    }

    private async Task<bool> AnyExpense(Guid g)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses.AnyAsync(e => e.GroupId == g, Ct);
    }

    private static (DateOnly?, long, bool, long?) Shape(PlanRecord r) => (r.DueOn, r.AmountMinor, r.Estimated, r.SeriesEstimateMinor);

    private async Task<(HttpClient Client, Guid Group, Guid Seed)> EstimatedSeriesAsync(string name)
    {
        var c = factory.NewUser(name);
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Cmd(await Read(c, g), "bill", null, 120000) with { Monthly = true, Estimated = true, DueOn = new(2028, 1, 15) });
        return (c, g, p.Items.Single().Id);
    }

    [Fact]
    public async Task Finalising_the_seed_keeps_its_estimate_and_later_months_start_from_it()
    {
        var (c, g, seed) = await EstimatedSeriesAsync("Seeder");
        await Refresh(g, new(2028, 1, 15));
        var before = await Read(c, g);
        var balances = await c.GetStringAsync($"/groups/{g}/balances", Ct);

        var p = await Run(c, g, Cmd(before, "finalise", seed, 114000));

        var rows = await Rows(g);
        Assert.Equal(new[]
        {
            ((DateOnly?)new DateOnly(2028, 1, 15), 114000L, false, (long?)120000),
            // A month made before finalising keeps its own estimate.
            (new DateOnly(2028, 2, 15), 120000L, true, null)
        }, rows.Select(Shape));
        // The API reads as before: the seed confirmed and still part of the series, nothing new exposed.
        var shown = p.Items.Single(i => i.Id == seed);
        Assert.Equal((114000L, false, true, 114000L), (shown.AmountMinor, shown.Estimated, shown.Monthly, shown.RemainingMinor));

        await Refresh(g, new(2028, 2, 20));
        await Refresh(g, new(2028, 3, 20));

        rows = await Rows(g);
        Assert.Equal(new[]
        {
            ((DateOnly?)new DateOnly(2028, 1, 15), 114000L, false, (long?)120000),
            (new DateOnly(2028, 2, 15), 120000L, true, null),
            (new DateOnly(2028, 3, 15), 120000L, true, null),
            (new DateOnly(2028, 4, 15), 120000L, true, null)
        }, rows.Select(Shape));
        Assert.All(rows, r => Assert.Equal((Guid?)seed, r.SeriesId));
        Assert.All((await Read(c, g)).Items.Where(i => i.Id != seed), i => Assert.True(i.Estimated && i.Monthly && !i.Closed));
        // Confirming a total is not a payment: no expense, no debt.
        Assert.False(await AnyExpense(g));
        Assert.Equal(balances, await c.GetStringAsync($"/groups/{g}/balances", Ct));
    }

    [Fact]
    public async Task Finalising_a_generated_month_changes_only_that_month_and_keeps_nothing()
    {
        var (c, g, seed) = await EstimatedSeriesAsync("Monthly");
        await Refresh(g, new(2028, 1, 15));
        var february = (await Rows(g)).Single(r => r.Id != seed).Id;

        await Run(c, g, Cmd(await Read(c, g), "finalise", february, 131000));
        await Refresh(g, new(2028, 2, 20));

        Assert.Equal(new[]
        {
            ((DateOnly?)new DateOnly(2028, 1, 15), 120000L, true, (long?)null),
            (new DateOnly(2028, 2, 15), 131000L, false, null),
            (new DateOnly(2028, 3, 15), 120000L, true, null)
        }, (await Rows(g)).Select(Shape));

        // The seed finalised afterwards keeps its own estimate, never February's total.
        await Run(c, g, Cmd(await Read(c, g), "finalise", seed, 99000));
        await Refresh(g, new(2028, 3, 20));

        var rows = await Rows(g);
        Assert.Equal(((DateOnly?)new DateOnly(2028, 1, 15), 99000L, false, (long?)120000), Shape(rows[0]));
        Assert.Equal(((DateOnly?)new DateOnly(2028, 4, 15), 120000L, true, (long?)null), Shape(rows[^1]));
    }

    [Fact]
    public async Task Only_a_manager_or_claimant_can_finalise_and_a_refused_finalise_keeps_nothing()
    {
        var (c, g, seed) = await EstimatedSeriesAsync("Owner");
        var other = factory.NewUser("Flatmate");
        await other.JoinAsync(c, g);

        var refused = await other.PostJsonAsync(Path(g), Cmd(await Read(other, g), "finalise", seed, 114000));
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.Equal(((DateOnly?)new DateOnly(2028, 1, 15), 120000L, true, (long?)null), Shape((await Rows(g)).Single()));

        // A second finalise is refused too, so the first estimate is the one kept.
        await Run(c, g, Cmd(await Read(c, g), "finalise", seed, 114000));
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(await Read(c, g), "finalise", seed, 50000))).StatusCode);
        Assert.Equal(((DateOnly?)new DateOnly(2028, 1, 15), 114000L, false, (long?)120000), Shape((await Rows(g)).Single()));
    }

    [Fact]
    public async Task One_off_exact_and_stopped_bills_behave_as_before_and_keep_no_estimate()
    {
        var c = factory.NewUser("Bills");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Cmd(await Read(c, g), "bill", null, 50000) with { Estimated = true, DueOn = new(2028, 1, 10) });
        var oneOff = p.Items.Single().Id;
        p = await Run(c, g, Cmd(p, "bill", null, 8000) with { Monthly = true, DueOn = new(2028, 1, 20) });
        var exact = p.Items.Single(i => i.Monthly).Id;
        p = await Run(c, g, Cmd(p, "bill", null, 70000) with { Monthly = true, Estimated = true, DueOn = new(2028, 1, 25) });
        var stopped = p.Items.Single(i => i.Monthly && i.Estimated).Id;

        p = await Run(c, g, Cmd(p, "finalise", oneOff, 52000));
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "finalise", exact, 9000))).StatusCode);
        p = await Run(c, g, Cmd(p, "stop", stopped));
        p = await Run(c, g, Cmd(p, "finalise", stopped, 68000));
        await Refresh(g, new(2028, 1, 25));

        var rows = await Rows(g);
        Assert.Equal(((DateOnly?)new DateOnly(2028, 1, 10), 52000L, false, (long?)null), Shape(rows.Single(r => r.Id == oneOff)));
        Assert.Equal(((DateOnly?)new DateOnly(2028, 1, 25), 68000L, false, (long?)null), Shape(rows.Single(r => r.Id == stopped)));
        Assert.Null(rows.Single(r => r.Id == stopped).SeriesId);
        // The exact series repeats exactly; the stopped one makes nothing more.
        Assert.Equal(new[]
        {
            ((DateOnly?)new DateOnly(2028, 1, 20), 8000L, false, (long?)null),
            (new DateOnly(2028, 2, 20), 8000L, false, null)
        }, rows.Where(r => r.SeriesId == exact).Select(Shape));
        Assert.Equal(4, rows.Length);
        Assert.False(await AnyExpense(g));
    }

    [Fact]
    public async Task A_series_finalised_before_estimates_were_kept_stays_as_found()
    {
        var (_, g, seed) = await EstimatedSeriesAsync("Historian");
        await Refresh(g, new(2028, 1, 15));
        // A seed finalised by the code before this change: its total stored, its estimate gone.
        await using (var scope = factory.Services.CreateAsyncScope())
            await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().PlanRecords.Where(r => r.Id == seed)
                .ExecuteUpdateAsync(u => u.SetProperty(r => r.AmountMinor, 114000L).SetProperty(r => r.Estimated, false), Ct);

        await Refresh(g, new(2028, 2, 20));

        Assert.Equal(new[]
        {
            ((DateOnly?)new DateOnly(2028, 1, 15), 114000L, false, (long?)null),
            (new DateOnly(2028, 2, 15), 120000L, true, null),
            // Nothing says it was ever estimated, so the calendar repeats the total rather than guess, and writes nothing back.
            (new DateOnly(2028, 3, 15), 114000L, false, null)
        }, (await Rows(g)).Select(Shape));
    }

    [Fact]
    public async Task The_estimate_persists_under_the_migration_after_plan_lists_and_the_database_refuses_bad_ones()
    {
        var (c, g, seed) = await EstimatedSeriesAsync("Keeper");
        await Run(c, g, Cmd(await Read(c, g), "finalise", seed, 114000));
        var p = await Run(c, g, Cmd(await Read(c, g), "budget", null, 40000));
        var budget = p.Items.Single(i => i.Kind == "budget").Id;

        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
            var migrations = db.Database.GetMigrations().ToList();
            Assert.Equal(migrations.IndexOf("20261220180000_PlanLists") + 1, migrations.IndexOf("20261221230000_SeriesEstimate"));
            // The hand-written snapshot carries the model exactly.
            Assert.False(db.Database.HasPendingModelChanges());
            Assert.Equal((long?)120000, (await db.PlanRecords.AsNoTracking().SingleAsync(r => r.Id == seed, Ct)).SeriesEstimateMinor);
        }

        foreach (var (row, estimate, estimated) in new[] { (seed, 0L, false), (seed, -1L, false), (seed, 120000L, true), (budget, 40000L, false) })
        {
            await using var scope = factory.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
            var record = await db.PlanRecords.SingleAsync(r => r.Id == row, Ct);
            record.SeriesEstimateMinor = estimate;
            record.Estimated = estimated;
            var ex = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync(Ct));
            Assert.Equal(PostgresErrorCodes.CheckViolation, Assert.IsType<PostgresException>(ex.InnerException).SqlState);
        }
        Assert.Equal(((DateOnly?)new DateOnly(2028, 1, 15), 114000L, false, (long?)120000), Shape((await Rows(g)).Single(r => r.Id == seed)));
    }
}

/// <summary>
/// Moves real rows across SeriesEstimate on a private Postgres. The column arrives empty and nullable with every series, bill and
/// plan untouched (finalised ones included, which get no guessed estimate), and a rollback refuses to throw away a kept estimate.
/// </summary>
public sealed class SeriesEstimateMigrationTests(MigrationPostgres postgres) : IClassFixture<MigrationPostgres>
{
    private const string PlanLists = "20261220180000_PlanLists";
    private const string SeriesEstimate = "20261221230000_SeriesEstimate";

    private sealed record Seeded(Guid Estimated, Guid Finalised, Guid Stopped, Guid Budget);

    [Fact]
    public async Task Upgrade_adds_an_empty_nullable_estimate_and_leaves_every_series_as_found()
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(PlanLists, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var seeded = await SeedAsync(data, ct);
        var untouched = await FingerprintAsync(data, withNewColumn: false, ct);

        await MigrateAsync(connection, SeriesEstimate, ct);

        Assert.Equal(SeriesEstimate, await LatestMigrationAsync(data, ct));
        Assert.Equal(untouched, await FingerprintAsync(data, withNewColumn: false, ct));
        Assert.Equal("YES", await NullableAsync(data, ct));
        Assert.Equal("bigint", await ScalarAsync<string>(data, """
            SELECT data_type FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'PlanRecords' AND column_name = 'SeriesEstimateMinor'
            """, ct));
        // No backfill: the historical finalised seed keeps its total and gets no estimate.
        Assert.Equal(0L, await ScalarAsync<long>(data, """SELECT count(*) FROM "PlanRecords" WHERE "SeriesEstimateMinor" IS NOT NULL""", ct));
        Assert.Equal((114000L, false), (await ScalarAsync<long>(data, $"""SELECT "AmountMinor" FROM "PlanRecords" WHERE "Id" = '{seeded.Finalised}'""", ct),
            await ScalarAsync<bool>(data, $"""SELECT "Estimated" FROM "PlanRecords" WHERE "Id" = '{seeded.Finalised}'""", ct)));
        Assert.Equal(1L, await CheckConstraintAsync(data, ct));
    }

    [Theory]
    [InlineData("zero")]
    [InlineData("negative")]
    [InlineData("still estimated")]
    [InlineData("not a bill")]
    public async Task Upgraded_schema_refuses_an_estimate_that_breaks_the_rules(string flaw)
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(PlanLists, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var seeded = await SeedAsync(data, ct);
        await MigrateAsync(connection, SeriesEstimate, ct);
        var change = flaw switch
        {
            "zero" => $"""UPDATE "PlanRecords" SET "SeriesEstimateMinor" = 0 WHERE "Id" = '{seeded.Finalised}'""",
            "negative" => $"""UPDATE "PlanRecords" SET "SeriesEstimateMinor" = -120000 WHERE "Id" = '{seeded.Finalised}'""",
            "still estimated" => $"""UPDATE "PlanRecords" SET "SeriesEstimateMinor" = 120000 WHERE "Id" = '{seeded.Estimated}'""",
            _ => $"""UPDATE "PlanRecords" SET "SeriesEstimateMinor" = 40000 WHERE "Id" = '{seeded.Budget}'""",
        };
        var untouched = await FingerprintAsync(data, withNewColumn: true, ct);

        var error = await Assert.ThrowsAnyAsync<PostgresException>(() => ExecuteAsync(data, change, ct));

        Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        Assert.Equal(untouched, await FingerprintAsync(data, withNewColumn: true, ct));
        // The rule still lets a finalised bill keep a positive estimate.
        await ExecuteAsync(data, $"""UPDATE "PlanRecords" SET "SeriesEstimateMinor" = 120000 WHERE "Id" = '{seeded.Finalised}'""", ct);
    }

    [Fact]
    public async Task Downgrade_with_no_kept_estimate_drops_the_column_and_upgrades_again_without_loss()
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(PlanLists, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        await SeedAsync(data, ct);
        var legacy = await FingerprintAsync(data, withNewColumn: false, ct);
        await MigrateAsync(connection, SeriesEstimate, ct);

        await MigrateAsync(connection, PlanLists, ct);

        Assert.Equal(PlanLists, await LatestMigrationAsync(data, ct));
        Assert.Null(await NullableAsync(data, ct));
        Assert.Equal(0L, await CheckConstraintAsync(data, ct));
        Assert.Equal(legacy, await FingerprintAsync(data, withNewColumn: false, ct));

        await MigrateAsync(connection, SeriesEstimate, ct);

        Assert.Equal(SeriesEstimate, await LatestMigrationAsync(data, ct));
        Assert.Equal(legacy, await FingerprintAsync(data, withNewColumn: false, ct));
        Assert.Equal(1L, await CheckConstraintAsync(data, ct));
    }

    [Theory]
    [InlineData("series")]
    [InlineData("stopped series")]
    public async Task Downgrade_refuses_to_discard_a_kept_estimate_and_changes_nothing(string kept)
    {
        var ct = TestContext.Current.CancellationToken;
        var connection = await DatabaseAtAsync(PlanLists, ct);
        await using var data = NpgsqlDataSource.Create(connection);
        var seeded = await SeedAsync(data, ct);
        await MigrateAsync(connection, SeriesEstimate, ct);
        var row = kept == "series" ? seeded.Finalised : seeded.Stopped;
        await ExecuteAsync(data, $"""UPDATE "PlanRecords" SET "SeriesEstimateMinor" = 120000 WHERE "Id" = '{row}'""", ct);
        var untouched = await FingerprintAsync(data, withNewColumn: true, ct);

        var error = await Assert.ThrowsAnyAsync<PostgresException>(() => MigrateAsync(connection, PlanLists, ct));

        Assert.Equal(PostgresErrorCodes.RaiseException, error.SqlState);
        Assert.Contains("SeriesEstimate rollback", error.MessageText, StringComparison.Ordinal);
        Assert.Equal(SeriesEstimate, await LatestMigrationAsync(data, ct));
        Assert.Equal("YES", await NullableAsync(data, ct));
        Assert.Equal(1L, await CheckConstraintAsync(data, ct));
        Assert.Equal(untouched, await FingerprintAsync(data, withNewColumn: true, ct));
    }

    /// <summary>A fresh database on the private server, migrated to the given migration.</summary>
    private async Task<string> DatabaseAtAsync(string migration, CancellationToken ct)
    {
        var connection = new NpgsqlConnectionStringBuilder(postgres.ConnectionString) { Database = $"series_estimate_{Guid.NewGuid():N}" }.ConnectionString;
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
    /// The PlanLists shape with every kind of bill the column could touch: an estimated series with a month already made, a series
    /// finalised before estimates were kept, a stopped finalised series with a payment, a one-off exact bill, a budget and a list.
    /// </summary>
    private static async Task<Seeded> SeedAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        Guid ama = Guid.NewGuid(), household = Guid.NewGuid(), amaHome = Guid.NewGuid(), water = Guid.NewGuid();
        Guid estimated = Guid.NewGuid(), generated = Guid.NewGuid(), finalised = Guid.NewGuid(), finalisedNext = Guid.NewGuid();
        Guid stopped = Guid.NewGuid(), oneOff = Guid.NewGuid(), budget = Guid.NewGuid(), list = Guid.NewGuid();
        await ExecuteAsync(data, $"""
            INSERT INTO "Users" ("Id", "KeycloakSub", "DisplayName", "Email", "EmailVerified") VALUES
                ('{ama}', 'sub-{ama}', 'Ama', 'ama@example.com', TRUE);
            INSERT INTO "Groups" ("Id", "Name", "BaseCurrency", "Colour", "CreatedByUserId", "CreatedAt", "Kind", "CoordinatorMemberId") VALUES
                ('{household}', 'Flat 4B', 'ZAR', 'teal', '{ama}', '2026-12-01T08:00:00Z', 'household', '{amaHome}');
            INSERT INTO "Members" ("Id", "GroupId", "DisplayName", "UserId", "FormerUserId", "PaymentDetails", "JoinedAt") VALUES
                ('{amaHome}', '{household}', 'Ama', '{ama}', NULL, NULL, '2026-12-01T08:00:00Z');
            INSERT INTO "PlanBoards" ("GroupId", "Version") VALUES ('{household}', 9);
            INSERT INTO "PlanAlert" ("GroupId", "MemberId", "LastSent") VALUES ('{household}', '{amaHome}', '2026-12-10');
            INSERT INTO "Expenses" ("Id", "GroupId", "Description", "Category", "Currency", "AmountMinor", "OccurredOn", "SplitMethod",
                                    "CreatedByUserId", "CreatedAt", "UpdatedAt", "Version", "FxRate", "FxRateDate", "FxRateSource", "ConvertedAmountMinor") VALUES
                ('{water}', '{household}', 'Water', 'utilities', 'ZAR', 30000, '2026-12-05', 'Shares', '{ama}',
                 '2026-12-05T12:00:00Z', '2026-12-05T12:00:00Z', 1, NULL, NULL, NULL, NULL);
            INSERT INTO "ExpensePayers" ("ExpenseId", "MemberId", "AmountMinor") VALUES ('{water}', '{amaHome}', 30000);
            INSERT INTO "ExpenseShares" ("ExpenseId", "MemberId", "AmountMinor", "InputValue") VALUES ('{water}', '{amaHome}', 30000, 1);
            INSERT INTO "PlanRecords" ("Id", "GroupId", "Kind", "Title", "Category", "CreatorId", "HolderId", "ClaimedBy",
                                       "AmountMinor", "DueOn", "SeriesId", "Estimated", "Cancelled", "BudgetPeriod") VALUES
                ('{estimated}', '{household}', 'bill', 'Electricity', 'utilities', '{amaHome}', NULL, NULL, 120000, '2026-12-15', '{estimated}', TRUE, FALSE, NULL),
                ('{generated}', '{household}', 'bill', 'Electricity', 'utilities', '{amaHome}', NULL, '{amaHome}', 120000, '2027-01-15', '{estimated}', TRUE, FALSE, NULL),
                ('{finalised}', '{household}', 'bill', 'Gas', 'utilities', '{amaHome}', NULL, NULL, 114000, '2026-12-20', '{finalised}', FALSE, FALSE, NULL),
                ('{finalisedNext}', '{household}', 'bill', 'Gas', 'utilities', '{amaHome}', NULL, NULL, 114000, '2027-01-20', '{finalised}', FALSE, FALSE, NULL),
                ('{stopped}', '{household}', 'bill', 'Water', 'utilities', '{amaHome}', NULL, NULL, 30000, '2026-12-05', NULL, FALSE, FALSE, NULL),
                ('{oneOff}', '{household}', 'bill', 'Plumber', 'other', '{amaHome}', NULL, NULL, 65000, '2026-12-28', NULL, FALSE, FALSE, NULL),
                ('{budget}', '{household}', 'budget', 'Groceries', 'groceries', '{amaHome}', NULL, NULL, 400000, '2026-12-01', NULL, FALSE, FALSE, 'monthly'),
                ('{list}', '{household}', 'list', 'Shop', 'groceries', '{amaHome}', NULL, NULL, 0, NULL, NULL, FALSE, FALSE, NULL);
            INSERT INTO "PlanListItems" ("Id", "GroupId", "PlanId", "Text", "Quantity", "EstimatedPriceMinor", "AddedById", "Position", "Ticked") VALUES
                ('{Guid.NewGuid()}', '{household}', '{list}', 'Milk', 2, 2599, '{amaHome}', 0, FALSE);
            INSERT INTO "PlanEntries" ("Id", "GroupId", "Sequence", "ItemId", "ActorId", "MemberId", "Action", "AmountMinor", "Date",
                                       "ExpenseId", "ReversesId", "Reversed", "Note") VALUES
                ('{Guid.NewGuid()}', '{household}', 1, '{estimated}', '{amaHome}', NULL, 'bill', 0, '2026-12-01', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 2, '{generated}', '{amaHome}', NULL, 'scheduled', 0, '2026-12-15', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 3, '{finalised}', '{amaHome}', NULL, 'bill', 0, '2026-12-01', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 4, '{finalised}', '{amaHome}', NULL, 'finalise', 0, '2026-12-20', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 5, '{stopped}', '{amaHome}', NULL, 'pay', 30000, '2026-12-05', '{water}', NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 6, '{oneOff}', '{amaHome}', NULL, 'bill', 0, '2026-12-01', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 7, '{budget}', '{amaHome}', NULL, 'budget', 0, '2026-12-01', NULL, NULL, FALSE, ''),
                ('{Guid.NewGuid()}', '{household}', 8, '{list}', '{amaHome}', NULL, 'list', 0, '2026-12-01', NULL, NULL, FALSE, '');
            """, ct);
        return new Seeded(estimated, finalised, stopped, budget);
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

    /// <summary>"YES" or "NO" while the column exists, null once it doesn't.</summary>
    private static async Task<string?> NullableAsync(NpgsqlDataSource data, CancellationToken ct)
    {
        await using var command = data.CreateCommand("""
            SELECT is_nullable FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'PlanRecords' AND column_name = 'SeriesEstimateMinor'
            """);
        return await command.ExecuteScalarAsync(ct) as string;
    }

    private static Task<long> CheckConstraintAsync(NpgsqlDataSource data, CancellationToken ct) =>
        ScalarAsync<long>(data, """
            SELECT count(*) FROM pg_constraint
            WHERE conrelid = '"PlanRecords"'::regclass AND contype = 'c' AND conname = 'CK_PlanRecords_SeriesEstimateMinor'
            """, ct);

    /// <summary>
    /// Every row of the tables SeriesEstimate touches or must leave alone, as text. Without the new column it reads the same on
    /// either side of the migration, so equal fingerprints show nothing else moved.
    /// </summary>
    private static Task<string> FingerprintAsync(NpgsqlDataSource data, bool withNewColumn, CancellationToken ct)
    {
        string[] tables = ["Users", "Groups", "Members", "Expenses", "ExpensePayers", "ExpenseShares",
            "PlanBoards", "PlanRecords", "PlanEntries", "PlanAlert", "PlanListItems"];
        var drop = withNewColumn ? "" : " - 'SeriesEstimateMinor'";
        var parts = tables.Select(t =>
            $"(SELECT coalesce(string_agg(r, '|' ORDER BY r), '') FROM (SELECT (to_jsonb(x){drop})::text AS r FROM \"{t}\" x) s)");
        return ScalarAsync<string>(data, $"SELECT {string.Join(" || '#' || ", parts)}", ct);
    }
}
