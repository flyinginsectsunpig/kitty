using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Grpc.Net.Client;
using Kitty.Contracts.Ledger.V1;
using Kitty.Ledger.Data;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>
/// Requests that passed their first checks and then waited for the group lock behind a removal or a schedule change. The test
/// holds the group's row in Postgres and queues each request on it in turn, so which one goes first never depends on timing.
/// </summary>
[Collection(ApiCollection.Name)]
public class RemovalRaceTests(LedgerApiFactory factory)
{    private static readonly DateOnly Today = DateOnly.FromDateTime(DateTime.UtcNow);
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Household(HttpClient Coordinator, HttpClient Leaver, Guid G, Guid Me, Guid Sam);

    /// <summary>What adding a period came to: the expense, or why not.</summary>
    private sealed record Posted(StatusCode Status, Guid? ExpenseId = null, bool AlreadyAdded = false);

    /// <summary>A household its creator coordinates, with Sam, who will be removed.</summary>
    private async Task<Household> HouseholdAsync()
    {
        var coordinator = factory.NewUser("Coordinator");
        var leaver = factory.NewUser("Sam");
        var g = (await coordinator.CreateGroupAsync()).Id;
        await leaver.JoinAsync(coordinator, g);
        var plan = await PlanAsync(coordinator, g);
        (await coordinator.PostJsonAsync($"/groups/{g}/planning", new PlanCommand(Guid.NewGuid(), plan.Version, plan.Month, "household")))
            .EnsureSuccessStatusCode();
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

    /// <summary>
    /// Holds the group's row, sends each request once the one before it waits for that row, then lets them go. Postgres
    /// hands a row to its waiters in the order they came.
    /// </summary>
    private async Task InOrderAsync(Guid g, params Func<Task>[] requests)
    {
        await using var holding = factory.Services.CreateAsyncScope();
        await using var watching = factory.Services.CreateAsyncScope();
        var db = holding.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var watcher = watching.ServiceProvider.GetRequiredService<LedgerDbContext>();
        await using var tx = await db.Database.BeginTransactionAsync(Ct);
        await db.Database.ExecuteSqlAsync($"""SELECT 1 FROM "Groups" WHERE "Id" = {g} FOR UPDATE""", Ct);
        var holder = (await db.Database.SqlQuery<int>($"""SELECT pg_backend_pid() AS "Value" """).ToListAsync(Ct)).Single();

        var sent = new List<Task>();
        foreach (var request in requests)
        {
            sent.Add(request());
            var waited = Stopwatch.StartNew();
            while (await QueuedAsync(watcher, holder) < sent.Count)
            {
                Assert.False(sent[^1].IsCompleted, $"Request {sent.Count} finished without waiting for the group.");
                Assert.True(waited.Elapsed < TimeSpan.FromSeconds(30), $"Request {sent.Count} never waited for the group.");
                await Task.Delay(20, Ct);
            }
        }
        await tx.RollbackAsync(Ct);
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

    /// <summary>What a bill or a period writes: expenses, audit entries, expense events and notifications. A removal writes none.</summary>
    private async Task<(int Expenses, int Audit, int Events, int Notifications)> WrittenAsync(Guid g)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var requested = await db.OutboxMessages.Where(m => m.Topic == "notifications.requested").Select(m => m.Payload).ToListAsync(Ct);
        return (await db.Expenses.CountAsync(e => e.GroupId == g, Ct), await db.AuditEntries.CountAsync(a => a.GroupId == g, Ct),
            await db.OutboxMessages.CountAsync(m => m.Key == g.ToString(), Ct),
            requested.Count(p => Kitty.Contracts.Notify.V1.NotificationRequested.Parser.ParseFrom(p).GroupId == g.ToString()));
    }

    private static async Task OkAsync(HttpResponseMessage r) =>
        Assert.True(r.IsSuccessStatusCode, r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));

    /// <summary>A bill Sam hosts without being on it: the coordinator pays and claims everything.</summary>
    private static async Task<TableSessionDto> HostedBySamAsync(Household h)
    {
        var bill = await h.Leaver.CreateSessionAsync(h.G, h.Me);
        var burger = Guid.NewGuid();
        await OkAsync(await h.Leaver.PutItemsAsync(h.G, bill.Id, (burger, "Burger", 20000)));
        await OkAsync(await h.Coordinator.ClaimAsync(h.G, bill.Id, burger));
        return await h.Coordinator.GetSessionAsync(h.G, bill.Id);
    }

    [Fact]
    public async Task A_host_removed_while_their_confirm_waits_confirms_nothing_even_when_not_on_the_bill()
    {
        var h = await HouseholdAsync();
        var bill = await HostedBySamAsync(h);
        var remove = await RemovalAsync(h);
        var before = await WrittenAsync(h.G);
        HttpResponseMessage removed = null!, confirmed = null!;

        await InOrderAsync(h.G,
            async () => removed = await remove(),
            async () => confirmed = await h.Leaver.PostJsonAsync($"/groups/{h.G}/table-sessions/{bill.Id}/confirm", new { }));

        await OkAsync(removed);
        Assert.Equal(HttpStatusCode.NotFound, confirmed.StatusCode);
        Assert.Equal(before, await WrittenAsync(h.G));
        var after = await h.Coordinator.GetSessionAsync(h.G, bill.Id);
        Assert.Equal(("open", bill.Version, (Guid?)null), (after.Status, after.Version, after.ExpenseId));
    }

    [Fact]
    public async Task A_host_still_in_the_group_confirms_a_bill_they_are_not_on_and_can_then_be_removed()
    {
        var h = await HouseholdAsync();
        var bill = await HostedBySamAsync(h);
        var remove = await RemovalAsync(h);
        var before = await WrittenAsync(h.G);
        HttpResponseMessage removed = null!, confirmed = null!;

        await InOrderAsync(h.G,
            async () => confirmed = await h.Leaver.PostJsonAsync($"/groups/{h.G}/table-sessions/{bill.Id}/confirm", new { }),
            async () => removed = await remove());

        await OkAsync(confirmed);
        await OkAsync(removed);
        var after = await h.Coordinator.GetSessionAsync(h.G, bill.Id);
        Assert.Equal("confirmed", after.Status);
        var expense = (await h.Coordinator.GetFromJsonAsync<ExpenseDto>($"/groups/{h.G}/expenses/{after.ExpenseId}", ApiClientExtensions.Json, Ct))!;
        Assert.Equal((20000L, h.Me), (expense.AmountMinor, Assert.Single(expense.Shares).MemberId));
        var written = await WrittenAsync(h.G);
        Assert.Equal((before.Expenses + 1, before.Audit + 2, before.Events + 1), (written.Expenses, written.Audit, written.Events));
    }

    /// <summary>A schedule Sam sets up, due today, that names only the coordinator.</summary>
    private static async Task<Guid> ScheduledBySamAsync(Household h)
    {
        var id = Guid.NewGuid();
        await OkAsync(await h.Leaver.PostJsonAsync($"/groups/{h.G}/recurring", RecurringData.Monthly(id, h.Me, [h.Me], Today)));
        return id;
    }

    /// <summary>pulse adding today's period.</summary>
    private async Task<Posted> PostAsync(Guid scheduleId)
    {
        using var channel = GrpcChannel.ForAddress("http://localhost:8082", new GrpcChannelOptions { HttpHandler = factory.Server.CreateHandler() });
        var pulse = new RecurringService.RecurringServiceClient(channel.Intercept(m =>
        {
            m.Add("authorization", $"Bearer {TestTokens.ForService("kitty-pulse")}");
            return m;
        }));
        try
        {
            var r = await pulse.AddOccurrenceAsync(new AddOccurrenceRequest { ScheduleId = scheduleId.ToString(), Period = Today.ToString("yyyy-MM-dd") },
                cancellationToken: Ct).ResponseAsync;
            return new(StatusCode.OK, Guid.Parse(r.ExpenseId), r.AlreadyAdded);
        }
        catch (RpcException e)
        {
            return new(e.StatusCode);
        }
    }

    [Fact]
    public async Task A_period_waiting_behind_its_creators_removal_is_not_added_though_everyone_it_names_is_still_there()
    {
        var h = await HouseholdAsync();
        var id = await ScheduledBySamAsync(h);
        var remove = await RemovalAsync(h);
        var before = await WrittenAsync(h.G);
        HttpResponseMessage removed = null!;
        Posted posted = null!;

        await InOrderAsync(h.G, async () => removed = await remove(), async () => posted = await PostAsync(id));

        await OkAsync(removed);
        Assert.Equal(new Posted(StatusCode.FailedPrecondition), posted);
        Assert.Equal(before, await WrittenAsync(h.G));
        var schedule = (await h.Coordinator.GetFromJsonAsync<RecurringDto>($"/groups/{h.G}/recurring/{id}", ApiClientExtensions.Json, Ct))!;
        Assert.Equal((true, (DateOnly?)null), (schedule.Paused, schedule.LastAddedOn));
    }

    [Fact]
    public async Task A_period_ahead_of_its_creators_removal_is_added_and_a_replay_behind_it_returns_the_same_expense()
    {
        var h = await HouseholdAsync();
        var id = await ScheduledBySamAsync(h);
        var remove = await RemovalAsync(h);
        HttpResponseMessage removed = null!;
        Posted posted = null!, replayed = null!;

        await InOrderAsync(h.G, async () => posted = await PostAsync(id), async () => removed = await remove(), async () => replayed = await PostAsync(id));

        await OkAsync(removed);
        Assert.Equal((StatusCode.OK, false), (posted.Status, posted.AlreadyAdded));
        // Once added it stays the answer, both to a replay that waited and to one sent after the schedule stopped.
        Assert.Equal(posted with { AlreadyAdded = true }, replayed);
        Assert.Equal(posted with { AlreadyAdded = true }, await PostAsync(id));
        Assert.Equal(1, (await WrittenAsync(h.G)).Expenses);
    }

    [Theory]
    [InlineData("pause", StatusCode.FailedPrecondition)]
    [InlineData("delete", StatusCode.FailedPrecondition)]
    [InlineData("start later", StatusCode.FailedPrecondition)]
    [InlineData("new currency", StatusCode.Unavailable)]
    [InlineData("new amount", StatusCode.OK)]
    public async Task A_period_waiting_behind_a_schedule_change_follows_the_schedule_as_changed(string change, StatusCode expected)
    {
        factory.Fx.Set("EUR", "ZAR", Today, 20m);
        var h = await HouseholdAsync();
        var id = await ScheduledBySamAsync(h);
        var url = $"/groups/{h.G}/recurring/{id}";
        HttpResponseMessage changed = null!;
        Posted posted = null!;

        await InOrderAsync(h.G,
            async () => changed = await (change switch
            {
                "pause" => h.Coordinator.PostJsonAsync(url + "/pause", new { }),
                "delete" => h.Coordinator.DeleteAsync(url, null),
                "start later" => h.Coordinator.PutJsonAsync(url, RecurringData.Monthly(id, h.Me, [h.Me], Today.AddDays(3), version: 1)),
                "new currency" => h.Coordinator.PutJsonAsync(url, new
                {
                    id, description = "Rent", category = "rent", currency = "EUR", amountMinor = 4000L,
                    payers = new[] { new { memberId = h.Me, amountMinor = 4000L } },
                    split = new { method = "equal", participants = new[] { new { memberId = h.Me, value = (long?)null } } },
                    frequency = "monthly", startsOn = Today.ToString("yyyy-MM-dd"), version = 1,
                }),
                _ => h.Coordinator.PutJsonAsync(url, RecurringData.Monthly(id, h.Me, [h.Me], Today, amount: 1300000, version: 1)),
            }),
            async () => posted = await PostAsync(id));

        await OkAsync(changed);
        Assert.Equal(expected, posted.Status);
        Assert.Equal(expected == StatusCode.OK ? 1 : 0, (await WrittenAsync(h.G)).Expenses);
        if (change == "new currency") posted = await PostAsync(id); // pulse's next tick, with the rate for the new currency
        if (posted.ExpenseId is not { } added) return;
        var e = (await h.Coordinator.GetFromJsonAsync<ExpenseFxDto>($"/groups/{h.G}/expenses/{added}", ApiClientExtensions.Json, Ct))!;
        Assert.Equal(change == "new currency" ? (4000L, (long?)80000) : (1300000L, null), (e.AmountMinor, e.ConvertedAmountMinor));
    }

    [Fact]
    public async Task A_former_creators_schedule_never_adds_a_period_or_resumes_while_a_members_does()
    {
        var h = await HouseholdAsync();
        var id = await ScheduledBySamAsync(h);
        await OkAsync(await (await RemovalAsync(h))());
        var url = $"/groups/{h.G}/recurring/{id}";

        var resumed = await h.Coordinator.PostJsonAsync(url + "/resume", new { });
        Assert.Equal(HttpStatusCode.Conflict, resumed.StatusCode);
        Assert.Equal("former_member", await resumed.ReadCodeAsync());
        Assert.True((await h.Coordinator.GetFromJsonAsync<RecurringDto>(url, ApiClientExtensions.Json, Ct))!.Paused);

        // One left live by an earlier version is still refused.
        await using (var scope = factory.Services.CreateAsyncScope())
            await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().RecurringSchedules.Where(s => s.Id == id)
                .ExecuteUpdateAsync(u => u.SetProperty(s => s.Paused, false), Ct);
        Assert.Equal(new Posted(StatusCode.FailedPrecondition), await PostAsync(id));
        Assert.Equal(0, (await WrittenAsync(h.G)).Expenses);

        // The coordinator's own schedule pauses, resumes and adds its period as before.
        var own = Guid.NewGuid();
        await OkAsync(await h.Coordinator.PostJsonAsync($"/groups/{h.G}/recurring", RecurringData.Monthly(own, h.Me, [h.Me], Today)));
        await OkAsync(await h.Coordinator.PostJsonAsync($"/groups/{h.G}/recurring/{own}/pause", new { }));
        Assert.Equal(StatusCode.FailedPrecondition, (await PostAsync(own)).Status);
        await OkAsync(await h.Coordinator.PostJsonAsync($"/groups/{h.G}/recurring/{own}/resume", new { }));
        Assert.Equal(StatusCode.OK, (await PostAsync(own)).Status);
    }

    [Fact]
    public async Task A_schedule_created_behind_its_creators_removal_is_not_saved()
    {
        var h = await HouseholdAsync();
        var remove = await RemovalAsync(h);
        HttpResponseMessage removed = null!, created = null!;

        await InOrderAsync(h.G,
            async () => removed = await remove(),
            async () => created = await h.Leaver.PostJsonAsync($"/groups/{h.G}/recurring", RecurringData.Monthly(Guid.NewGuid(), h.Me, [h.Me], Today)));

        await OkAsync(removed);
        Assert.Equal(HttpStatusCode.NotFound, created.StatusCode);
        Assert.Empty((await h.Coordinator.GetFromJsonAsync<List<RecurringDto>>($"/groups/{h.G}/recurring", ApiClientExtensions.Json, Ct))!);
    }
}
