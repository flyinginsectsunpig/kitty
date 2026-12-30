using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain.Splits;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>
/// The same expense or payment sent twice at once under different request keys, and a rename racing a removal. As in
/// <see cref="RemovalRaceTests"/>, the test holds what each request waits for in Postgres, so the order never depends on timing.
/// </summary>
[Collection(ApiCollection.Name)]
public class ReleaseConcurrencyTests(LedgerApiFactory factory)
{
    private const string Expenses = "expenses";
    private const string Settlements = "settlements";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Flat(HttpClient Owner, Guid G, Guid Me, Guid Joe);

    private sealed record Household(HttpClient Coordinator, HttpClient Leaver, Guid G, Guid Me, Guid Sam);

    private static async Task<Flat> FlatAsync(HttpClient owner)
    {
        var g = await owner.CreateGroupAsync();
        return new(owner, g.Id, Assert.Single(g.Members).Id, (await owner.AddPlaceholderAsync(g.Id, "Joe")).Id);
    }

    /// <summary>A household its creator coordinates, with Sam, who will be removed.</summary>
    private async Task<Household> HouseholdAsync()
    {
        var coordinator = factory.NewUser("Coordinator");
        var leaver = factory.NewUser("Sam");
        var g = (await coordinator.CreateGroupAsync()).Id;
        await leaver.JoinAsync(coordinator, g);
        var plan = await PlanAsync(coordinator, g);
        await OkAsync(await coordinator.PostJsonAsync($"/groups/{g}/planning", new PlanCommand(Guid.NewGuid(), plan.Version, plan.Month, "household")));
        return new(coordinator, leaver, g, plan.MeId, (await PlanAsync(leaver, g)).MeId);
    }

    private static async Task<PlanDto> PlanAsync(HttpClient c, Guid g) =>
        await (await c.GetAsync($"/groups/{g}/planning", Ct)).ReadAsync<PlanDto>();

    /// <summary>Sam's removal, ready to send: the plan is read now, before anything holds the group.</summary>
    private static async Task<Func<Task<HttpResponseMessage>>> RemovalAsync(Household h)
    {
        var plan = await PlanAsync(h.Coordinator, h.G);
        var command = new PlanCommand(Guid.NewGuid(), plan.Version, plan.Month, "remove", MemberId: h.Sam);
        return () => h.Coordinator.PostJsonAsync($"/groups/{h.G}/planning", command);
    }

    private static async Task OkAsync(HttpResponseMessage r) =>
        Assert.True(r.IsSuccessStatusCode, r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));

    private static async Task AlreadyExistsAsync(HttpResponseMessage r)
    {
        Assert.Equal(HttpStatusCode.Conflict, r.StatusCode);
        Assert.Equal("already_exists", await r.ReadCodeAsync());
    }

    /// <summary>
    /// Takes the locks in a transaction, sends each request once the one before it waits behind them, then ends the
    /// transaction. Postgres hands a row to its waiters in the order they came.
    /// </summary>
    private async Task InOrderAsync(Func<LedgerDbContext, Task> hold, bool commit, params Func<Task>[] requests)
    {
        await using var holding = factory.Services.CreateAsyncScope();
        await using var watching = factory.Services.CreateAsyncScope();
        var db = holding.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var watcher = watching.ServiceProvider.GetRequiredService<LedgerDbContext>();
        await using var tx = await db.Database.BeginTransactionAsync(Ct);
        await hold(db);
        var holder = (await db.Database.SqlQuery<int>($"""SELECT pg_backend_pid() AS "Value" """).ToListAsync(Ct)).Single();

        var sent = new List<Task>();
        foreach (var request in requests)
        {
            sent.Add(request());
            var waited = Stopwatch.StartNew();
            while (await QueuedAsync(watcher, holder) < sent.Count)
            {
                Assert.False(sent[^1].IsCompleted, $"Request {sent.Count} finished without waiting.");
                Assert.True(waited.Elapsed < TimeSpan.FromSeconds(30), $"Request {sent.Count} never waited.");
                await Task.Delay(20, Ct);
            }
        }
        if (commit) await tx.CommitAsync(Ct);
        else await tx.RollbackAsync(Ct);
        await Task.WhenAll(sent);
    }

    /// <summary>How many connections wait on the holder, directly or behind one another.</summary>
    private static async Task<int> QueuedAsync(LedgerDbContext db, int holder) =>
        (await db.Database.SqlQuery<int>($"""
            WITH RECURSIVE queued(pid) AS (
                SELECT a.pid FROM pg_stat_activity a WHERE {holder} = ANY(pg_blocking_pids(a.pid))
                UNION
                SELECT a.pid FROM pg_stat_activity a JOIN queued q ON q.pid = ANY(pg_blocking_pids(a.pid)))
            SELECT count(*)::int AS "Value" FROM queued
            """).ToListAsync(Ct)).Single();

    private Task BehindGroupAsync(Guid g, params Func<Task>[] requests) =>
        InOrderAsync(db => db.Database.ExecuteSqlAsync($"""SELECT 1 FROM "Groups" WHERE "Id" = {g} FOR UPDATE""", Ct), commit: false, requests);

    /// <summary>Joe owes the owner half of an expense, or the owner paid Joe that half: either way the owner is up by it.</summary>
    private static object Body(string kind, Flat f, Guid id, long half = 2500) => kind == Expenses
        ? ExpenseData.Equal(id, half * 2, f.Me, [f.Me, f.Joe])
        : new { id, fromMemberId = f.Me, toMemberId = f.Joe, currency = "ZAR", amountMinor = half };

    /// <summary>What Body sends, as a row another request has saved.</summary>
    private static object Row(string kind, Flat f, Guid id, Guid userId) => kind == Expenses
        ? new Expense
        {
            Id = id, GroupId = f.G, Description = "Dinner", Category = "food", Currency = "ZAR", AmountMinor = 5000,
            OccurredOn = new DateOnly(2026, 11, 15), SplitMethod = SplitMethod.Equal, Version = 1, CreatedByUserId = userId,
            CreatedAt = DateTimeOffset.UtcNow, UpdatedAt = DateTimeOffset.UtcNow,
            Payers = [new ExpensePayer { MemberId = f.Me, AmountMinor = 5000 }],
            Shares = [new ExpenseShare { MemberId = f.Me, AmountMinor = 2500 }, new ExpenseShare { MemberId = f.Joe, AmountMinor = 2500 }],
        }
        : new Settlement
        {
            Id = id, GroupId = f.G, FromMemberId = f.Me, ToMemberId = f.Joe, Currency = "ZAR", AmountMinor = 2500,
            CreatedByUserId = userId, CreatedAt = DateTimeOffset.UtcNow,
        };

    /// <summary>The group's expenses, payments and audit entries.</summary>
    private async Task<(int Expenses, int Settlements, int Audit)> WrittenAsync(Guid g)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        return (await db.Expenses.CountAsync(e => e.GroupId == g, Ct), await db.Settlements.CountAsync(s => s.GroupId == g, Ct),
            await db.AuditEntries.CountAsync(a => a.GroupId == g, Ct));
    }

    private static async Task<long> NetAsync(Flat f)
    {
        var balances = (await f.Owner.GetFromJsonAsync<BalancesDto>($"/groups/{f.G}/balances", ApiClientExtensions.Json, Ct))!;
        return Assert.Single(balances.Currencies).Members.Single(m => m.MemberId == f.Me).NetMinor;
    }

    private async Task<Member> StoredAsync(Guid memberId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Members.AsNoTracking().SingleAsync(m => m.Id == memberId, Ct);
    }

    [Theory]
    [InlineData(Expenses)]
    [InlineData(Settlements)]
    public async Task The_same_id_sent_twice_at_once_is_saved_once_and_each_key_keeps_its_own_answer(string kind)
    {
        var f = await FlatAsync(factory.NewUser("Owner"));
        var (url, body) = ($"/groups/{f.G}/{kind}", Body(kind, f, Guid.NewGuid()));
        var (firstKey, secondKey) = (Guid.NewGuid().ToString(), Guid.NewGuid().ToString());
        var before = await WrittenAsync(f.G);
        HttpResponseMessage first = null!, second = null!;

        await BehindGroupAsync(f.G,
            async () => first = await f.Owner.PostJsonAsync(url, body, firstKey),
            async () => second = await f.Owner.PostJsonAsync(url, body, secondKey));

        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        await AlreadyExistsAsync(second);

        var replayed = await f.Owner.PostJsonAsync(url, body, firstKey);
        Assert.Equal(HttpStatusCode.Created, replayed.StatusCode);
        Assert.Equal("true", replayed.Headers.GetValues("Idempotent-Replayed").Single());
        Assert.Equal(await first.Content.ReadAsStringAsync(Ct), await replayed.Content.ReadAsStringAsync(Ct));
        var refused = await f.Owner.PostJsonAsync(url, body, secondKey);
        Assert.Equal("true", refused.Headers.GetValues("Idempotent-Replayed").Single());
        await AlreadyExistsAsync(refused);

        var saved = kind == Expenses ? (before.Expenses + 1, before.Settlements) : (before.Expenses, before.Settlements + 1);
        Assert.Equal((saved.Item1, saved.Item2, before.Audit + 1), await WrittenAsync(f.G));
        Assert.Equal(2500, await NetAsync(f));
    }

    /// <summary>Each group has its own lock, so here only the primary key stands between the two.</summary>
    [Theory]
    [InlineData(Expenses, true)]
    [InlineData(Expenses, false)]
    [InlineData(Settlements, true)]
    [InlineData(Settlements, false)]
    public async Task An_id_being_saved_in_another_group_is_taken_only_if_that_save_lands(string kind, bool lands)
    {
        var owner = factory.NewUser("Owner");
        var (there, here) = (await FlatAsync(owner), await FlatAsync(owner));
        var userId = (await owner.MeAsync()).Id;
        var id = Guid.NewGuid();
        var before = await WrittenAsync(here.G);
        HttpResponseMessage sent = null!;

        await InOrderAsync(async db =>
        {
            db.Add(Row(kind, there, id, userId));
            await db.SaveChangesAsync(Ct);
        }, commit: lands, async () => sent = await owner.PostJsonAsync($"/groups/{here.G}/{kind}", Body(kind, here, id)));

        if (lands)
        {
            await AlreadyExistsAsync(sent);
            Assert.Equal(before, await WrittenAsync(here.G));
            Assert.Equal(2500, await NetAsync(there));
        }
        else
        {
            Assert.Equal(HttpStatusCode.Created, sent.StatusCode);
            Assert.Equal(2500, await NetAsync(here));
        }
    }

    [Fact]
    public async Task A_payment_whose_covers_its_own_first_save_used_up_hears_that_it_exists()
    {
        var f = await FlatAsync(factory.NewUser("Owner"));
        var userId = (await f.Owner.MeAsync()).Id;
        var (uber, id) = (Guid.NewGuid(), Guid.NewGuid());
        await OkAsync(await f.Owner.PostJsonAsync($"/groups/{f.G}/expenses", ExpenseData.Equal(uber, 5000, f.Joe, [f.Me, f.Joe])));
        HttpResponseMessage sent = null!;

        // Holding the expenses stops the request between its look for the id and its look at what is left to cover.
        await InOrderAsync(async db =>
        {
            await db.Database.ExecuteSqlRawAsync("""LOCK TABLE "Expenses" IN ACCESS EXCLUSIVE MODE""", Ct);
            var saved = (Settlement)Row(Settlements, f, id, userId);
            saved.Covers.Add(new SettlementCover { ExpenseId = uber, AmountMinor = 2500 });
            db.Add(saved);
            await db.SaveChangesAsync(Ct);
        }, commit: true, async () => sent = await f.Owner.PostJsonAsync($"/groups/{f.G}/settlements", new
        {
            id, fromMemberId = f.Me, toMemberId = f.Joe, currency = "ZAR", amountMinor = 2500L,
            covers = new[] { new { expenseId = uber, amountMinor = 2500L } },
        }));

        await AlreadyExistsAsync(sent);
        Assert.Equal(1, (await WrittenAsync(f.G)).Settlements);
    }

    [Theory]
    [InlineData(Expenses)]
    [InlineData(Settlements)]
    public async Task Another_unique_index_refusing_the_save_is_not_reported_as_already_exists(string kind)
    {
        var f = await FlatAsync(factory.NewUser("Owner"));
        var url = $"/groups/{f.G}/{kind}";
        var body = Body(kind, f, Guid.NewGuid(), half: 98765);
        var key = Guid.NewGuid().ToString();
        await using var scope = factory.Services.CreateAsyncScope();
        var database = scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Database;
        await database.ExecuteSqlRawAsync(kind == Expenses
            ? """CREATE UNIQUE INDEX "IX_Test_Unrelated" ON "Expenses" ("GroupId") WHERE "AmountMinor" = 197530"""
            : """CREATE UNIQUE INDEX "IX_Test_Unrelated" ON "Settlements" ("GroupId") WHERE "AmountMinor" = 98765""", Ct);
        try
        {
            await OkAsync(await f.Owner.PostJsonAsync(url, Body(kind, f, Guid.NewGuid(), half: 98765)));
            Assert.Equal(HttpStatusCode.InternalServerError, (await f.Owner.PostJsonAsync(url, body, key)).StatusCode);
        }
        finally
        {
            await database.ExecuteSqlRawAsync("""DROP INDEX "IX_Test_Unrelated" """, Ct);
        }
        // Nothing was kept for the key, so the same request goes through once the cause is gone.
        Assert.Equal(HttpStatusCode.Created, (await f.Owner.PostJsonAsync(url, body, key)).StatusCode);
    }

    /// <summary>A table bill the owner has claimed in full, locked for review.</summary>
    private static async Task<TableSessionDto> LockedBillAsync(Flat f)
    {
        var bill = await f.Owner.CreateSessionAsync(f.G, f.Me);
        var burger = Guid.NewGuid();
        await OkAsync(await f.Owner.PutItemsAsync(f.G, bill.Id, (burger, "Burger", 12000)));
        await OkAsync(await f.Owner.ClaimAsync(f.G, bill.Id, burger));
        return await f.Owner.LockAsync(f.G, bill.Id);
    }

    [Fact]
    public async Task A_table_bill_confirmed_twice_at_once_is_saved_once_and_both_hear_the_same_expense()
    {
        var f = await FlatAsync(factory.NewUser("Owner"));
        var bill = await LockedBillAsync(f);
        var before = await WrittenAsync(f.G);
        HttpResponseMessage first = null!, second = null!;

        // Both passed the version check before either saved, and each has its own request key.
        await BehindGroupAsync(f.G,
            async () => first = await f.Owner.ConfirmAsync(f.G, bill.Id, bill.Version),
            async () => second = await f.Owner.ConfirmAsync(f.G, bill.Id, bill.Version));

        await OkAsync(first);
        await OkAsync(second);
        var (one, two) = (await first.ReadAsync<TableSessionDto>(), await second.ReadAsync<TableSessionDto>());
        Assert.NotNull(one.ExpenseId);
        Assert.Equal((one.ExpenseId, "confirmed", bill.Version + 1), (two.ExpenseId, two.Status, two.Version));
        Assert.Equal((before.Expenses + 1, before.Settlements, before.Audit + 2), await WrittenAsync(f.G));
    }

    [Theory]
    [InlineData(SessionStatus.Locked, "split_changed")]
    [InlineData(SessionStatus.Open, "review_required")]
    [InlineData(SessionStatus.Cancelled, "session_closed")]
    public async Task A_change_landing_while_a_table_confirm_waits_refuses_it_and_saves_nothing(string status, string code)
    {
        var f = await FlatAsync(factory.NewUser("Owner"));
        var bill = await LockedBillAsync(f);
        var before = await WrittenAsync(f.G);
        HttpResponseMessage confirmed = null!;

        // The version still matched when the confirm looked, so only the update itself can catch this.
        await InOrderAsync(db => db.ReceiptSessions.Where(s => s.Id == bill.Id)
                .ExecuteUpdateAsync(u => u.SetProperty(s => s.Status, status).SetProperty(s => s.Version, s => s.Version + 1), Ct),
            commit: true, async () => confirmed = await f.Owner.ConfirmAsync(f.G, bill.Id, bill.Version));

        Assert.Equal((HttpStatusCode.Conflict, code), (confirmed.StatusCode, await confirmed.ReadCodeAsync()));
        Assert.Equal(before, await WrittenAsync(f.G));
        var after = await f.Owner.GetSessionAsync(f.G, bill.Id);
        Assert.Equal((status, bill.Version + 1, (Guid?)null), (after.Status, after.Version, after.ExpenseId));
    }

    [Fact]
    public async Task Someone_removed_while_their_expense_waits_is_not_told_whether_its_id_exists()
    {
        var h = await HouseholdAsync();
        var remove = await RemovalAsync(h);
        var body = ExpenseData.Equal(Guid.NewGuid(), 5000, h.Me, [h.Me]);
        HttpResponseMessage saved = null!, removed = null!, sent = null!;

        await BehindGroupAsync(h.G,
            async () => saved = await h.Coordinator.PostJsonAsync($"/groups/{h.G}/expenses", body),
            async () => removed = await remove(),
            async () => sent = await h.Leaver.PostJsonAsync($"/groups/{h.G}/expenses", body));

        await OkAsync(saved);
        await OkAsync(removed);
        Assert.Equal(HttpStatusCode.NotFound, sent.StatusCode);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_rename_waiting_behind_its_senders_removal_changes_nothing(bool ownRow)
    {
        var h = await HouseholdAsync();
        var gran = (await h.Coordinator.AddPlaceholderAsync(h.G, "Gran")).Id;
        var target = ownRow ? h.Sam : gran;
        var name = (await StoredAsync(target)).DisplayName;
        var remove = await RemovalAsync(h);
        var before = await WrittenAsync(h.G);
        HttpResponseMessage removed = null!, renamed = null!;

        await BehindGroupAsync(h.G,
            async () => removed = await remove(),
            async () => renamed = await h.Leaver.PatchJsonAsync($"/groups/{h.G}/members/{target}", new { displayName = "Renamed" }));

        await OkAsync(removed);
        Assert.Equal(HttpStatusCode.NotFound, renamed.StatusCode);
        Assert.Equal(name, (await StoredAsync(target)).DisplayName);
        Assert.Equal(before, await WrittenAsync(h.G));
    }

    [Fact]
    public async Task A_rename_ahead_of_its_senders_removal_is_kept_and_the_removal_still_clears_their_payment_details()
    {
        var h = await HouseholdAsync();
        var remove = await RemovalAsync(h);
        HttpResponseMessage removed = null!, renamed = null!;

        await BehindGroupAsync(h.G,
            async () => renamed = await h.Leaver.PatchJsonAsync($"/groups/{h.G}/members/{h.Sam}",
                new { displayName = "Samuel", paymentDetails = "PayShap 082 000 0000" }),
            async () => removed = await remove());

        await OkAsync(renamed);
        await OkAsync(removed);
        var stored = await StoredAsync(h.Sam);
        Assert.Equal(("Samuel", (string?)null, (Guid?)null), (stored.DisplayName, stored.PaymentDetails, stored.UserId));
        Assert.NotNull(stored.FormerUserId);
    }
}
