using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Kitty.Ledger.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

public sealed record VersionedTransferDto(Guid FromMemberId, Guid ToMemberId, long AmountMinor, string? SuggestionVersion);
public sealed record VersionedCurrencyDto(string Currency, List<MemberNetDto> Members, List<VersionedTransferDto> Transfers);
public sealed record VersionedBalancesDto(List<VersionedCurrencyDto> Currencies, VersionedCurrencyDto? Converted);

public static class SuggestionData
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static async Task<VersionedBalancesDto> VersionedBalancesAsync(this HttpClient c, Guid g) =>
        (await c.GetFromJsonAsync<VersionedBalancesDto>($"/groups/{g}/balances", ApiClientExtensions.Json, Ct))!;

    /// <summary>The one payment suggested in a currency, as this person's screen has it.</summary>
    public static async Task<VersionedTransferDto> SuggestedAsync(this HttpClient c, Guid g, string currency = "ZAR") =>
        Assert.Single((await c.VersionedBalancesAsync(g)).Currencies.Single(x => x.Currency == currency).Transfers);

    /// <summary>
    /// Sends each request once the one before it waits for the group's lock, then lets them go: Postgres hands the row over
    /// in the order they came, so which is first never depends on timing.
    /// </summary>
    public static async Task QueueBehindGroupAsync(this LedgerApiFactory factory, Guid g, params Func<Task>[] requests)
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
                Assert.False(sent[^1].IsCompleted, $"Request {sent.Count} finished without waiting.");
                Assert.True(waited.Elapsed < TimeSpan.FromSeconds(30), $"Request {sent.Count} never waited.");
                await Task.Delay(20, Ct);
            }
        }
        await tx.RollbackAsync(Ct);
        await Task.WhenAll(sent);
    }

    private static async Task<int> QueuedAsync(LedgerDbContext db, int holder) =>
        (await db.Database.SqlQuery<int>($"""
            WITH RECURSIVE queued(pid) AS (
                SELECT a.pid FROM pg_stat_activity a WHERE {holder} = ANY(pg_blocking_pids(a.pid))
                UNION
                SELECT a.pid FROM pg_stat_activity a JOIN queued q ON q.pid = ANY(pg_blocking_pids(a.pid)))
            SELECT count(*)::int AS "Value" FROM queued
            """).ToListAsync(Ct)).Single();
}

/// <summary>A suggested payment is recorded once, however many people mark it as paid from screens that are out of date.</summary>
[Collection(ApiCollection.Name)]
public class SuggestionTests(LedgerApiFactory factory)
{
    private const string Changed = "suggestion_changed";
    private const string Legacy = "version_conflict";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Flat(HttpClient Owner, HttpClient Joe, Guid G, Guid Me, Guid JoeId, Guid Dinner);

    /// <summary>Joe paid R300 for dinner for two, so the owner owes Joe R150.</summary>
    private async Task<Flat> FlatAsync()
    {
        var owner = factory.NewUser("Owner");
        var joe = factory.NewUser("Joe");
        var g = (await owner.CreateGroupAsync()).Id;
        var joined = await joe.JoinAsync(owner, g);
        Guid M(string n) => joined.Members.Single(m => m.DisplayName == n).Id;
        var dinner = await owner.AddEqualAsync(g, 30000, M("Joe"), [M("Owner"), M("Joe")]);
        return new(owner, joe, g, M("Owner"), M("Joe"), dinner.Id);
    }

    private static object Payment(Guid id, VersionedTransferDto t, bool? manual = null, long? amount = null) => new
    {
        id, fromMemberId = t.FromMemberId, toMemberId = t.ToMemberId, currency = "ZAR", amountMinor = amount ?? t.AmountMinor,
        suggestionVersion = t.SuggestionVersion, manual,
    };

    private static Task<HttpResponseMessage> PayAsync(HttpClient c, Guid g, object payment, string? key = null) =>
        c.PostJsonAsync($"/groups/{g}/settlements", payment, key);

    private static Task<HttpResponseMessage> PayAsync(HttpClient c, Guid g, VersionedTransferDto t) => PayAsync(c, g, Payment(Guid.NewGuid(), t));

    /// <summary>As an app from before versions sends it.</summary>
    private static Task<HttpResponseMessage> PayUnversionedAsync(HttpClient c, Guid g, VersionedTransferDto t) =>
        c.SettleAsync(g, t.FromMemberId, t.ToMemberId, t.AmountMinor);

    private static async Task CreatedAsync(HttpResponseMessage r) =>
        Assert.True(r.StatusCode == HttpStatusCode.Created, r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));

    private static async Task RefusedAsync(string code, HttpResponseMessage r) =>
        Assert.Equal((HttpStatusCode.Conflict, code), (r.StatusCode, await r.ReadCodeAsync()));

    private static async Task DeletePaymentAsync(Flat f, Guid id) =>
        (await f.Owner.DeleteAsync($"/groups/{f.G}/settlements/{id}", key: null)).EnsureSuccessStatusCode();

    /// <summary>How many payments the group has, and what the owner is up or down.</summary>
    private static async Task<(int Payments, long Net)> StateAsync(Flat f)
    {
        var payments = await f.Owner.GetFromJsonAsync<JsonElement>($"/groups/{f.G}/settlements", Ct);
        var zar = (await f.Owner.VersionedBalancesAsync(f.G)).Currencies.Single(c => c.Currency == "ZAR");
        return (payments.GetArrayLength(), zar.Members.Single(m => m.MemberId == f.Me).NetMinor);
    }

    [Fact]
    public async Task Everyone_sees_the_same_version_until_something_changes()
    {
        var f = await FlatAsync();

        var mine = await f.Owner.SuggestedAsync(f.G);

        Assert.Equal((f.Me, f.JoeId, 15000L), (mine.FromMemberId, mine.ToMemberId, mine.AmountMinor));
        Assert.False(string.IsNullOrEmpty(mine.SuggestionVersion));
        Assert.Equal(mine, await f.Joe.SuggestedAsync(f.G));
    }

    [Fact]
    public async Task Two_people_marking_it_as_paid_at_once_record_it_once()
    {
        var f = await FlatAsync();
        var (mine, joes) = (await f.Owner.SuggestedAsync(f.G), await f.Joe.SuggestedAsync(f.G));
        HttpResponseMessage first = null!, second = null!;

        await factory.QueueBehindGroupAsync(f.G,
            async () => first = await PayAsync(f.Owner, f.G, mine),
            async () => second = await PayAsync(f.Joe, f.G, joes));

        await CreatedAsync(first);
        await RefusedAsync(Changed, second);
        Assert.Equal((1, 0L), await StateAsync(f));
    }

    [Fact]
    public async Task A_screen_from_before_the_payment_cant_record_it_again()
    {
        var f = await FlatAsync();
        var joes = await f.Joe.SuggestedAsync(f.G);
        await CreatedAsync(await PayAsync(f.Owner, f.G, await f.Owner.SuggestedAsync(f.G)));

        await RefusedAsync(Changed, await PayAsync(f.Joe, f.G, joes));

        Assert.Equal((1, 0L), await StateAsync(f));
    }

    [Fact]
    public async Task An_expense_saved_while_the_payment_waits_refuses_it()
    {
        var f = await FlatAsync();
        var suggested = await f.Owner.SuggestedAsync(f.G);
        HttpResponseMessage paid = null!;

        await factory.QueueBehindGroupAsync(f.G,
            async () => await f.Joe.AddEqualAsync(f.G, 1000, f.JoeId, [f.Me, f.JoeId]),
            async () => paid = await PayAsync(f.Owner, f.G, suggested));

        await RefusedAsync(Changed, paid);
        Assert.Equal((0, -15500L), await StateAsync(f));
    }

    /// <summary>Each of these ends with the same R150 owed, so only the version tells the old suggestion from the new one.</summary>
    [Theory]
    [InlineData("an expense added and deleted")]
    [InlineData("the expense edited and edited back")]
    [InlineData("the expense deleted and added again")]
    [InlineData("a payment made and deleted")]
    public async Task An_old_version_never_comes_back(string change)
    {
        var f = await FlatAsync();
        var before = await f.Owner.SuggestedAsync(f.G);
        async Task EditAsync(long amount, int version) => (await f.Owner.PutJsonAsync($"/groups/{f.G}/expenses/{f.Dinner}",
            ExpenseData.Equal(f.Dinner, amount, f.JoeId, [f.Me, f.JoeId], version: version))).EnsureSuccessStatusCode();
        async Task DeleteAsync(Guid expense) =>
            (await f.Owner.DeleteAsync($"/groups/{f.G}/expenses/{expense}", key: null)).EnsureSuccessStatusCode();

        switch (change)
        {
            case "an expense added and deleted":
                await DeleteAsync((await f.Owner.AddEqualAsync(f.G, 1000, f.JoeId, [f.Me, f.JoeId])).Id);
                break;
            case "the expense edited and edited back":
                await EditAsync(40000, version: 1);
                await EditAsync(30000, version: 2);
                break;
            case "the expense deleted and added again":
                await DeleteAsync(f.Dinner);
                await f.Owner.AddEqualAsync(f.G, 30000, f.JoeId, [f.Me, f.JoeId]);
                break;
            default:
                var id = Guid.NewGuid();
                await CreatedAsync(await PayAsync(f.Owner, f.G, Payment(id, before)));
                await DeletePaymentAsync(f, id);
                break;
        }

        var after = await f.Owner.SuggestedAsync(f.G);
        Assert.Equal(before with { SuggestionVersion = after.SuggestionVersion }, after);
        Assert.NotEqual(before.SuggestionVersion, after.SuggestionVersion);
        await RefusedAsync(Changed, await PayAsync(f.Joe, f.G, before));
        await CreatedAsync(await PayAsync(f.Joe, f.G, after));
        Assert.Equal((1, 0L), await StateAsync(f));
    }

    [Fact]
    public async Task Nothing_owed_any_more_refuses_the_old_suggestion()
    {
        var f = await FlatAsync();
        var suggested = await f.Owner.SuggestedAsync(f.G);
        (await f.Joe.DeleteAsync($"/groups/{f.G}/expenses/{f.Dinner}", key: null)).EnsureSuccessStatusCode();

        await RefusedAsync(Changed, await PayAsync(f.Owner, f.G, suggested));
    }

    [Fact]
    public async Task A_retry_after_a_lost_reply_hears_its_first_answer_though_the_suggestion_has_gone()
    {
        var f = await FlatAsync();
        var (body, key) = (Payment(Guid.NewGuid(), await f.Owner.SuggestedAsync(f.G)), Guid.NewGuid().ToString());
        var first = await PayAsync(f.Owner, f.G, body, key);
        await CreatedAsync(first);

        var again = await PayAsync(f.Owner, f.G, body, key);
        await CreatedAsync(again);
        Assert.Equal("true", again.Headers.GetValues("Idempotent-Replayed").Single());
        Assert.Equal(await first.Content.ReadAsStringAsync(Ct), await again.Content.ReadAsStringAsync(Ct));

        // Under another key the id still says it's this payment, not somebody else's.
        await RefusedAsync("already_exists", await PayAsync(f.Owner, f.G, body));
        Assert.Equal((1, 0L), await StateAsync(f));
    }

    [Fact]
    public async Task A_retry_racing_its_own_first_try_hears_that_it_exists_not_that_the_balances_changed()
    {
        var f = await FlatAsync();
        var body = Payment(Guid.NewGuid(), await f.Owner.SuggestedAsync(f.G));
        HttpResponseMessage first = null!, second = null!;

        await factory.QueueBehindGroupAsync(f.G,
            async () => first = await PayAsync(f.Owner, f.G, body),
            async () => second = await PayAsync(f.Owner, f.G, body));

        await CreatedAsync(first);
        await RefusedAsync("already_exists", second);
        Assert.Equal((1, 0L), await StateAsync(f));
    }

    [Fact]
    public async Task A_version_is_only_good_for_its_own_payment()
    {
        var f = await FlatAsync();
        var t = await f.Owner.SuggestedAsync(f.G);

        await RefusedAsync(Changed, await PayAsync(f.Owner, f.G, Payment(Guid.NewGuid(), t, amount: t.AmountMinor - 1)));
        await RefusedAsync(Changed, await PayAsync(f.Owner, f.G, t with { FromMemberId = t.ToMemberId, ToMemberId = t.FromMemberId }));
        await RefusedAsync(Changed, await PayAsync(f.Owner, f.G, t with { SuggestionVersion = "made-up" }));

        Assert.Equal((0, -15000L), await StateAsync(f));
    }

    [Fact]
    public async Task A_payment_entered_by_hand_may_repeat_an_earlier_one()
    {
        var f = await FlatAsync();
        var t = await f.Owner.SuggestedAsync(f.G) with { AmountMinor = 5000, SuggestionVersion = null };

        await CreatedAsync(await PayAsync(f.Owner, f.G, Payment(Guid.NewGuid(), t, manual: true)));
        await CreatedAsync(await PayAsync(f.Owner, f.G, Payment(Guid.NewGuid(), t, manual: true)));

        Assert.Equal((2, -5000L), await StateAsync(f));
    }

    [Fact]
    public async Task A_payment_cant_be_both_a_suggestion_and_entered_by_hand()
    {
        var f = await FlatAsync();

        var r = await PayAsync(f.Owner, f.G, Payment(Guid.NewGuid(), await f.Owner.SuggestedAsync(f.G), manual: true));

        Assert.Equal((HttpStatusCode.BadRequest, "validation_failed"), (r.StatusCode, await r.ReadCodeAsync()));
        Assert.Equal((0, -15000L), await StateAsync(f));
    }

    [Fact]
    public async Task Two_older_apps_at_once_record_it_once()
    {
        var f = await FlatAsync();
        var t = await f.Owner.SuggestedAsync(f.G);
        HttpResponseMessage first = null!, second = null!;

        await factory.QueueBehindGroupAsync(f.G,
            async () => first = await PayUnversionedAsync(f.Owner, f.G, t),
            async () => second = await PayUnversionedAsync(f.Joe, f.G, t));

        await CreatedAsync(first);
        await RefusedAsync(Legacy, second);
        Assert.Contains("Refresh", await second.Content.ReadAsStringAsync(Ct));
        Assert.Equal((1, 0L), await StateAsync(f));
    }

    [Theory]
    [InlineData(true, Changed)]
    [InlineData(false, Legacy)]
    public async Task An_older_app_and_an_updated_one_record_it_once_whichever_is_first(bool olderFirst, string code)
    {
        var f = await FlatAsync();
        var t = await f.Owner.SuggestedAsync(f.G);

        await CreatedAsync(olderFirst ? await PayUnversionedAsync(f.Owner, f.G, t) : await PayAsync(f.Owner, f.G, t));
        await RefusedAsync(code, olderFirst ? await PayAsync(f.Joe, f.G, t) : await PayUnversionedAsync(f.Joe, f.G, t));

        Assert.Equal((1, 0L), await StateAsync(f));
    }

    [Fact]
    public async Task An_older_app_can_mark_it_as_paid_again_once_the_payment_is_deleted()
    {
        var f = await FlatAsync();
        var t = await f.Owner.SuggestedAsync(f.G);
        var id = Guid.NewGuid();
        await CreatedAsync(await PayAsync(f.Owner, f.G, Payment(id, t)));
        await DeletePaymentAsync(f, id);

        await CreatedAsync(await PayUnversionedAsync(f.Owner, f.G, t));

        Assert.Equal((1, 0L), await StateAsync(f));
    }
}
