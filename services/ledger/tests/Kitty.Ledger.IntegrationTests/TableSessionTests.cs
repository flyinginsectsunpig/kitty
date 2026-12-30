using System.Net;
using System.Net.Http.Json;

namespace Kitty.Ledger.IntegrationTests;

public sealed record ClaimantDto(string Kind, Guid Id, string DisplayName);
public sealed record TableItemDto(Guid Id, string Description, int Quantity, long LineTotalMinor, List<ClaimantDto> Claimants);
public sealed record TableChargeDto(Guid Id, string Kind, long AmountMinor);
public sealed record TableGuestDto(Guid Id, string DisplayName, Guid? MappedMemberId);
public sealed record PreviewShareDto(string Kind, Guid Id, string DisplayName, long AmountMinor);
public sealed record TableViewerDto(string Kind, Guid Id);
public sealed record TableSessionDto(Guid Id, string Title, string Currency, string Status, int Version, Guid PayerMemberId,
    string PayerDisplayName, Guid? ExpenseId, TableViewerDto Viewer, List<TableItemDto> Items, List<TableChargeDto> Charges,
    List<TableGuestDto> Guests, List<PreviewShareDto> Preview);
public sealed record ActiveTableDto(Guid Id, string Title, string Status, bool HostedByMe);

public static class TableData
{
    public static async Task<TableSessionDto> CreateSessionAsync(this HttpClient host, Guid groupId, Guid payerMemberId, string title = "Dinner",
        string currency = "ZAR")
    {
        var r = await host.PostJsonAsync($"/groups/{groupId}/table-sessions",
            new { id = Guid.NewGuid(), title, currency, payerMemberId });
        r.EnsureSuccessStatusCode();
        return await r.ReadAsync<TableSessionDto>();
    }

    public static Task<HttpResponseMessage> PutItemsAsync(this HttpClient c, Guid groupId, Guid sessionId, params (Guid Id, string Name, long Minor)[] items) =>
        c.PutJsonAsync($"/groups/{groupId}/table-sessions/{sessionId}/items",
            new { items = items.Select(i => new { id = i.Id, description = i.Name, quantity = 1, lineTotalMinor = i.Minor }) });

    public static Task<HttpResponseMessage> ClaimAsync(this HttpClient c, Guid groupId, Guid sessionId, Guid itemId) =>
        c.PutJsonAsync($"/groups/{groupId}/table-sessions/{sessionId}/items/{itemId}/claim", new { });

    public static async Task<TableSessionDto> GetSessionAsync(this HttpClient c, Guid groupId, Guid sessionId) =>
        (await c.GetFromJsonAsync<TableSessionDto>($"/groups/{groupId}/table-sessions/{sessionId}", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!;

    /// <summary>Locks the bill and returns the split as the host reviews it.</summary>
    public static async Task<TableSessionDto> LockAsync(this HttpClient host, Guid groupId, Guid sessionId)
    {
        var r = await host.PostJsonAsync($"/groups/{groupId}/table-sessions/{sessionId}/lock", new { });
        r.EnsureSuccessStatusCode();
        return await r.ReadAsync<TableSessionDto>();
    }

    public static Task<HttpResponseMessage> ConfirmAsync(this HttpClient host, Guid groupId, Guid sessionId, int? expectedVersion) =>
        host.PostJsonAsync($"/groups/{groupId}/table-sessions/{sessionId}/confirm"
            + (expectedVersion is { } v ? $"?expectedVersion={v}" : ""), new { });

    /// <summary>Locks the bill, then confirms exactly the split that came back.</summary>
    public static async Task<HttpResponseMessage> LockAndConfirmAsync(this HttpClient host, Guid groupId, Guid sessionId) =>
        await host.ConfirmAsync(groupId, sessionId, (await host.LockAsync(groupId, sessionId)).Version);
}

[Collection(ApiCollection.Name)]
public class TableSessionTests(LedgerApiFactory factory)
{
    private readonly Guid Burger = Guid.NewGuid(), Salad = Guid.NewGuid(), Fries = Guid.NewGuid(); // per test: item ids are primary keys

    private async Task<(HttpClient Host, HttpClient Friend, GroupDto Group, Guid HostMember, Guid FriendMember, TableSessionDto Session)> TableAsync(
        string currency = "ZAR")
    {
        var host = factory.NewUser("Host");
        var g = await host.CreateGroupAsync();
        var friend = factory.NewUser("Friend");
        var joined = await friend.JoinAsync(host, g.Id);
        var hostMember = joined.Members.Single(m => m.DisplayName == "Host").Id;
        var friendMember = joined.Members.Single(m => m.DisplayName == "Friend").Id;
        var s = await host.CreateSessionAsync(g.Id, hostMember, currency: currency);
        (await host.PutItemsAsync(g.Id, s.Id, (Burger, "Burger", 12000), (Salad, "Salad", 8000), (Fries, "Fries", 3000))).EnsureSuccessStatusCode();
        return (host, friend, joined, hostMember, friendMember, s);
    }

    [Fact]
    public async Task Members_claim_and_preview_updates()
    {
        var (host, friend, g, hostMember, friendMember, s) = await TableAsync();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        (await friend.ClaimAsync(g.Id, s.Id, Salad)).EnsureSuccessStatusCode();
        (await friend.ClaimAsync(g.Id, s.Id, Fries)).EnsureSuccessStatusCode();
        (await host.ClaimAsync(g.Id, s.Id, Fries)).EnsureSuccessStatusCode();

        var view = await friend.GetSessionAsync(g.Id, s.Id);
        Assert.Equal(2, view.Items.Single(i => i.Id == Fries).Claimants.Count);
        Assert.Equal(13500, view.Preview.Single(p => p.Id == hostMember).AmountMinor);  // 12000 + 1500
        Assert.Equal(9500, view.Preview.Single(p => p.Id == friendMember).AmountMinor); // 8000 + 1500
        Assert.True(view.Version > s.Version);
    }

    [Fact]
    public async Task Session_tells_each_viewer_who_they_are_and_who_is_paying()
    {
        var (host, friend, g, hostMember, friendMember, s) = await TableAsync();
        var hostView = await host.GetSessionAsync(g.Id, s.Id);
        var friendView = await friend.GetSessionAsync(g.Id, s.Id);

        Assert.Equal(new TableViewerDto("member", hostMember), hostView.Viewer);
        Assert.Equal(new TableViewerDto("member", friendMember), friendView.Viewer);
        Assert.Equal("Host", friendView.PayerDisplayName);
    }

    [Fact]
    public async Task Item_id_already_used_on_another_bill_returns_409_not_500()
    {
        var (host, _, g, hostMember, _, _) = await TableAsync(); // this bill owns Burger
        var other = await host.CreateSessionAsync(g.Id, hostMember, "Second bill");

        var r = await host.PutItemsAsync(g.Id, other.Id, (Burger, "Copied burger", 100));
        Assert.Equal(HttpStatusCode.Conflict, r.StatusCode);
        Assert.Equal("already_exists", await r.ReadCodeAsync());
        Assert.Empty((await host.GetSessionAsync(g.Id, other.Id)).Items);
    }

    [Fact]
    public async Task Replacing_charges_with_the_same_id_updates_them()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        var tipId = Guid.NewGuid();
        Task<HttpResponseMessage> PutTip(long amount) => host.PutJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/charges",
            new { charges = new[] { new { id = tipId, kind = "tip", amountMinor = amount } } });

        (await PutTip(1000)).EnsureSuccessStatusCode();
        var second = await PutTip(2500);
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        var charge = Assert.Single((await second.ReadAsync<TableSessionDto>()).Charges);
        Assert.Equal((tipId, 2500L), (charge.Id, charge.AmountMinor));
    }

    [Fact]
    public async Task Lock_and_unlock_are_audited()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/lock", new { })).EnsureSuccessStatusCode();
        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/unlock", new { })).EnsureSuccessStatusCode();

        var feed = (await host.GetFromJsonAsync<List<ActivityDto>>($"/groups/{g.Id}/activity", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!;
        var statuses = feed.Where(a => a.EntityType == "table_session" && a.After?.TryGetProperty("status", out _) == true)
            .Select(a => a.After!.Value.GetProperty("status").GetString()).ToList();
        Assert.Equal(["open", "locked"], statuses); // newest first
    }

    [Fact]
    public async Task Claiming_twice_is_harmless_and_unclaim_removes_it()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        Assert.Single((await host.GetSessionAsync(g.Id, s.Id)).Items.Single(i => i.Id == Burger).Claimants);

        (await host.DeleteAsync($"/groups/{g.Id}/table-sessions/{s.Id}/items/{Burger}/claim", key: null)).EnsureSuccessStatusCode();
        Assert.Empty((await host.GetSessionAsync(g.Id, s.Id)).Items.Single(i => i.Id == Burger).Claimants);
    }

    [Fact]
    public async Task Concurrent_claims_on_one_item_both_survive()
    {
        var (host, friend, g, _, _, s) = await TableAsync();
        var results = await Task.WhenAll(
            Enumerable.Range(0, 5).SelectMany(_ => new[] { host.ClaimAsync(g.Id, s.Id, Fries), friend.ClaimAsync(g.Id, s.Id, Fries) }));
        Assert.All(results, r => Assert.True(r.IsSuccessStatusCode, $"claim returned {(int)r.StatusCode}"));
        Assert.Equal(2, (await host.GetSessionAsync(g.Id, s.Id)).Items.Single(i => i.Id == Fries).Claimants.Count);
    }

    [Fact]
    public async Task Claim_after_lock_returns_409()
    {
        var (host, friend, g, _, _, s) = await TableAsync();
        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/lock", new { })).EnsureSuccessStatusCode();
        var r = await friend.ClaimAsync(g.Id, s.Id, Salad);
        Assert.Equal(HttpStatusCode.Conflict, r.StatusCode);
        Assert.Equal("session_locked", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Non_host_cannot_edit_items_or_confirm()
    {
        var (host, friend, g, _, _, s) = await TableAsync();
        var edit = await friend.PutItemsAsync(g.Id, s.Id, (Burger, "Free burger", 0));
        Assert.Equal(HttpStatusCode.Forbidden, edit.StatusCode);
        Assert.Equal("host_only", await edit.ReadCodeAsync());
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        var locked = await host.LockAsync(g.Id, s.Id);
        // Host only comes before the version, so a member learns nothing by guessing one.
        foreach (var version in new int?[] { null, locked.Version, locked.Version - 1 })
        {
            var confirm = await friend.ConfirmAsync(g.Id, s.Id, version);
            Assert.Equal((HttpStatusCode.Forbidden, "host_only"), (confirm.StatusCode, await confirm.ReadCodeAsync()));
        }

        (await host.ConfirmAsync(g.Id, s.Id, locked.Version)).EnsureSuccessStatusCode();
        var retry = await friend.ConfirmAsync(g.Id, s.Id, locked.Version);
        Assert.Equal((HttpStatusCode.Forbidden, "host_only"), (retry.StatusCode, await retry.ReadCodeAsync()));
    }

    [Theory]
    [InlineData("not-a-number")]
    [InlineData("2147483648")]
    public async Task Malformed_version_leaves_the_review_intact(string value)
    {
        var (host, _, g, _, _, s) = await TableAsync();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        var locked = await host.LockAsync(g.Id, s.Id);
        var response = await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/confirm?expectedVersion={value}", new { });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var after = await host.GetSessionAsync(g.Id, s.Id);
        Assert.Equal(("locked", locked.Version, (Guid?)null), (after.Status, after.Version, after.ExpenseId));
        (await host.ConfirmAsync(g.Id, s.Id, locked.Version)).EnsureSuccessStatusCode();
    }

    /// <summary>A refused confirm says why, saves no expense and leaves the bill exactly as it was.</summary>
    private static async Task RefusedAsync(HttpClient host, Guid groupId, Guid sessionId, int? expectedVersion, string code)
    {
        var before = await host.GetSessionAsync(groupId, sessionId);
        var r = await host.ConfirmAsync(groupId, sessionId, expectedVersion);
        Assert.Equal((HttpStatusCode.Conflict, code), (r.StatusCode, await r.ReadCodeAsync()));

        var after = await host.GetSessionAsync(groupId, sessionId);
        Assert.Equal((before.Status, before.Version, (Guid?)null), (after.Status, after.Version, after.ExpenseId));
        Assert.Empty((await host.GetFromJsonAsync<ExpensePageDto>($"/groups/{groupId}/expenses", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!.Items);
    }

    [Fact]
    public async Task Only_a_locked_bill_can_be_confirmed_and_only_with_the_version_reviewed()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        var open = await host.GetSessionAsync(g.Id, s.Id);
        await RefusedAsync(host, g.Id, s.Id, null, "review_required");
        await RefusedAsync(host, g.Id, s.Id, open.Version, "review_required"); // the exact version, but anyone can still claim

        var locked = await host.LockAsync(g.Id, s.Id);
        await RefusedAsync(host, g.Id, s.Id, null, "review_required");
        await RefusedAsync(host, g.Id, s.Id, open.Version, "split_changed");
        await RefusedAsync(host, g.Id, s.Id, locked.Version + 1, "split_changed");

        Assert.Equal(HttpStatusCode.OK, (await host.ConfirmAsync(g.Id, s.Id, locked.Version)).StatusCode);
    }

    [Fact]
    public async Task A_claim_made_between_two_locks_makes_the_first_review_stale()
    {
        var (host, friend, g, hostMember, friendMember, s) = await TableAsync();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        (await friend.ClaimAsync(g.Id, s.Id, Salad)).EnsureSuccessStatusCode();
        (await host.ClaimAsync(g.Id, s.Id, Fries)).EnsureSuccessStatusCode();
        var reviewed = await host.LockAsync(g.Id, s.Id);
        Assert.Equal(15000, reviewed.Preview.Single(p => p.Id == hostMember).AmountMinor);

        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/unlock", new { })).EnsureSuccessStatusCode();
        (await friend.ClaimAsync(g.Id, s.Id, Fries)).EnsureSuccessStatusCode();
        await RefusedAsync(host, g.Id, s.Id, reviewed.Version, "review_required");
        var again = await host.LockAsync(g.Id, s.Id);
        await RefusedAsync(host, g.Id, s.Id, reviewed.Version, "split_changed");

        var confirmed = await (await host.ConfirmAsync(g.Id, s.Id, again.Version)).ReadAsync<TableSessionDto>();
        var expense = (await host.GetFromJsonAsync<ExpenseDto>($"/groups/{g.Id}/expenses/{confirmed.ExpenseId}", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!;
        // What the second lock showed is what was saved.
        foreach (var member in new[] { hostMember, friendMember })
            Assert.Equal(again.Preview.Single(p => p.Id == member).AmountMinor, expense.Shares.Single(x => x.MemberId == member).AmountMinor);
        Assert.Equal(13500, expense.Shares.Single(x => x.MemberId == hostMember).AmountMinor);
    }

    [Fact]
    public async Task Locking_a_locked_bill_returns_it_without_changing_the_version()
    {
        // How a host reviews a bill that was already locked, for example on another device.
        var (host, _, g, _, _, s) = await TableAsync();
        var locked = await host.LockAsync(g.Id, s.Id);
        var again = await host.LockAsync(g.Id, s.Id);
        Assert.Equal(("locked", locked.Version), (again.Status, again.Version));
    }

    [Fact]
    public async Task A_cancelled_bill_cannot_be_confirmed_even_with_its_version()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        await host.LockAsync(g.Id, s.Id);
        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/cancel", new { })).EnsureSuccessStatusCode();
        await RefusedAsync(host, g.Id, s.Id, (await host.GetSessionAsync(g.Id, s.Id)).Version, "session_closed");
    }

    [Fact]
    public async Task Confirm_creates_one_itemized_expense_and_balances_update()
    {
        var (host, friend, g, hostMember, friendMember, s) = await TableAsync();
        (await host.PutJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/charges",
            new { charges = new[] { new { id = Guid.NewGuid(), kind = "tip", amountMinor = 2300 } } })).EnsureSuccessStatusCode();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        (await friend.ClaimAsync(g.Id, s.Id, Salad)).EnsureSuccessStatusCode();
        // Fries unclaimed: shared by both.
        using var counter = new ExpenseCounter();

        var confirmed = await (await host.LockAndConfirmAsync(g.Id, s.Id)).ReadAsync<TableSessionDto>();
        Assert.Equal("confirmed", confirmed.Status);
        Assert.NotNull(confirmed.ExpenseId);
        Assert.Contains((1L, "itemized"), counter.Points); // the dashboard's expenses per day counts table bills too

        var expense = (await host.GetFromJsonAsync<ExpenseDto>($"/groups/{g.Id}/expenses/{confirmed.ExpenseId}", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!;
        Assert.Equal("itemized", expense.Split.Method);
        Assert.Equal(25300, expense.AmountMinor); // 23000 items + 2300 tip
        Assert.Equal(25300, expense.Shares.Sum(x => x.AmountMinor));
        Assert.Equal(hostMember, Assert.Single(expense.Payers).MemberId);
        // Host: 12000 + 1500 = 13500 → tip 2300 × 13500/23000 = 1350; friend 9500 → 950
        Assert.Equal(14850, expense.Shares.Single(x => x.MemberId == hostMember).AmountMinor);
        Assert.Equal(10450, expense.Shares.Single(x => x.MemberId == friendMember).AmountMinor);

        var balances = (await host.GetFromJsonAsync<BalancesDto>($"/groups/{g.Id}/balances", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!;
        Assert.Equal(-10450, balances.Currencies.Single().Members.Single(m => m.MemberId == friendMember).NetMinor);
    }

    private async Task<ExpenseFxDto> ConfirmedExpenseAsync(string currency)
    {
        var (host, _, g, _, _, s) = await TableAsync(currency);
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        var r = await host.LockAndConfirmAsync(g.Id, s.Id);
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        var confirmed = await r.ReadAsync<TableSessionDto>();
        return (await host.GetFromJsonAsync<ExpenseFxDto>($"/groups/{g.Id}/expenses/{confirmed.ExpenseId}", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!;
    }

    [Fact]
    public async Task Table_confirm_in_foreign_currency_stores_the_rate()
    {
        // The bill is dated the day the table was opened (today, UTC+2).
        factory.Fx.Set("EUR", "ZAR", DateOnly.FromDateTime(DateTime.UtcNow), 19.1987m);

        var expense = await ConfirmedExpenseAsync("EUR");

        Assert.Equal("19.1987", expense.FxRate);
        Assert.Equal("ecb", expense.FxRateSource);
        Assert.Equal(441570, expense.ConvertedAmountMinor); // EUR 230.00 of items
    }

    [Fact]
    public async Task Table_confirm_saves_without_rate_when_pulse_is_down()
    {
        factory.Fx.Set("EUR", "ZAR", DateOnly.FromDateTime(DateTime.UtcNow), 19.1987m);
        using var down = factory.Fx.GoDown();

        var expense = await ConfirmedExpenseAsync("EUR");

        Assert.Null(expense.FxRate);
        Assert.Null(expense.ConvertedAmountMinor);
    }

    [Fact]
    public async Task Confirm_twice_returns_same_expense()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        (await host.ClaimAsync(g.Id, s.Id, Burger)).EnsureSuccessStatusCode();
        var locked = await host.LockAsync(g.Id, s.Id);
        var first = await (await host.ConfirmAsync(g.Id, s.Id, locked.Version)).ReadAsync<TableSessionDto>();
        Assert.NotNull(first.ExpenseId);
        // A retry after a lost answer finds the bill confirmed, whatever version it carries.
        foreach (var version in new int?[] { locked.Version, locked.Version - 1, first.Version, null })
        {
            var again = await host.ConfirmAsync(g.Id, s.Id, version);
            Assert.Equal(HttpStatusCode.OK, again.StatusCode);
            Assert.Equal(first.ExpenseId, (await again.ReadAsync<TableSessionDto>()).ExpenseId);
        }

        var page = (await host.GetFromJsonAsync<ExpensePageDto>($"/groups/{g.Id}/expenses", ApiClientExtensions.Json,
            TestContext.Current.CancellationToken))!;
        Assert.Single(page.Items);
    }

    [Fact]
    public async Task Confirm_with_nobody_claiming_returns_400()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        var locked = await host.LockAsync(g.Id, s.Id);
        var r = await host.ConfirmAsync(g.Id, s.Id, locked.Version);
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        var after = await host.GetSessionAsync(g.Id, s.Id);
        Assert.Equal(("locked", locked.Version, (Guid?)null), (after.Status, after.Version, after.ExpenseId));
    }

    [Fact]
    public async Task Cancelled_session_rejects_claims()
    {
        var (host, friend, g, _, _, s) = await TableAsync();
        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{s.Id}/cancel", new { })).EnsureSuccessStatusCode();
        var r = await friend.ClaimAsync(g.Id, s.Id, Burger);
        Assert.Equal(HttpStatusCode.Conflict, r.StatusCode);
        Assert.Equal("session_closed", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Invalid_items_are_rejected()
    {
        var (host, _, g, _, _, s) = await TableAsync();
        var r = await host.PutItemsAsync(g.Id, s.Id, (Guid.NewGuid(), "", 100));
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        var negative = await host.PutItemsAsync(g.Id, s.Id, (Guid.NewGuid(), "Refund", -100));
        Assert.Equal(HttpStatusCode.BadRequest, negative.StatusCode);
    }

    [Fact]
    public async Task Non_member_gets_404()
    {
        var (_, _, g, _, _, s) = await TableAsync();
        var stranger = factory.NewUser("Eve");
        Assert.Equal(HttpStatusCode.NotFound,
            (await stranger.GetAsync($"/groups/{g.Id}/table-sessions/{s.Id}", TestContext.Current.CancellationToken)).StatusCode);
    }

    [Fact]
    public async Task Group_lists_its_open_bills_so_people_can_get_back_to_them()
    {
        var (host, friend, g, hostMember, _, open) = await TableAsync();
        var locked = await host.CreateSessionAsync(g.Id, hostMember, "Drinks");
        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{locked.Id}/lock", new { })).EnsureSuccessStatusCode();
        var cancelled = await host.CreateSessionAsync(g.Id, hostMember, "Never mind");
        (await host.PostJsonAsync($"/groups/{g.Id}/table-sessions/{cancelled.Id}/cancel", new { })).EnsureSuccessStatusCode();

        var url = $"/groups/{g.Id}/table-sessions";
        var forHost = await host.GetFromJsonAsync<List<ActiveTableDto>>(url, ApiClientExtensions.Json, TestContext.Current.CancellationToken);
        Assert.Equal([new ActiveTableDto(locked.Id, "Drinks", "locked", true), new ActiveTableDto(open.Id, "Dinner", "open", true)], forHost);

        var forFriend = await friend.GetFromJsonAsync<List<ActiveTableDto>>(url, ApiClientExtensions.Json, TestContext.Current.CancellationToken);
        Assert.All(forFriend!, t => Assert.False(t.HostedByMe));

        var stranger = factory.NewUser("Eve");
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync(url, TestContext.Current.CancellationToken)).StatusCode);
    }
}
