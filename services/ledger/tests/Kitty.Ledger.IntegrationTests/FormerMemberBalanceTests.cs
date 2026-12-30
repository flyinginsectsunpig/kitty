using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Kitty.Ledger.Data;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>
/// Removal settles a member in every currency and they can never settle again, so nothing already recorded about them may
/// move what they owe or are owed: expenses naming them keep their money and stay, payments to or from them stay, and plan
/// entries for them are not undone. Each refusal is a 409 former_member that changes nothing, and the same operations still
/// go through for current members.
/// </summary>
[Collection(ApiCollection.Name)]
public class FormerMemberBalanceTests(LedgerApiFactory factory)
{
    private const string Month = "2026-12";
    private static readonly DateOnly On = new(2026, 12, 2);
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static string Planning(Guid g) => $"/groups/{g}/planning";

    private sealed record Household(HttpClient Coordinator, HttpClient Leaver, Guid G, Guid Me, Guid Sam);

    /// <summary>A household its creator coordinates, with Sam, who will be removed.</summary>
    private async Task<Household> HouseholdAsync()
    {
        var coordinator = factory.NewUser("Coordinator");
        var leaver = factory.NewUser("Sam");
        var g = (await coordinator.CreateGroupAsync()).Id;
        await leaver.JoinAsync(coordinator, g);
        var p = await Run(coordinator, g, Cmd(await Read(coordinator, g), "household"));
        return new(coordinator, leaver, g, p.MeId, (await Read(leaver, g)).MeId);
    }

    private static async Task<PlanDto> Read(HttpClient c, Guid g) =>
        await (await c.GetAsync(Planning(g) + "?month=" + Month, Ct)).ReadAsync<PlanDto>();

    private static PlanCommand Cmd(PlanDto p, string action, Guid? item = null, long minor = 0) =>
        new(Guid.NewGuid(), p.Version, Month, action, item, "Electricity", "utilities", minor, Date: On);

    private static async Task<PlanDto> Run(HttpClient c, Guid g, PlanCommand command)
    {
        var r = await c.PostJsonAsync(Planning(g), command);
        Assert.True(r.IsSuccessStatusCode, command.Action + " " + r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));
        return await r.ReadAsync<PlanDto>();
    }

    private static async Task<HttpResponseMessage> RemoveSamAsync(Household h) =>
        await h.Coordinator.PostJsonAsync(Planning(h.G), Cmd(await Read(h.Coordinator, h.G), "remove") with { MemberId = h.Sam });

    private static async Task Ok(Task<HttpResponseMessage> request, HttpStatusCode status = HttpStatusCode.OK)
    {
        var r = await request;
        Assert.True(r.StatusCode == status, r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));
    }

    private static async Task<ExpenseDto> ExpenseAsync(Household h, Guid id) =>
        (await h.Coordinator.GetFromJsonAsync<ExpenseDto>($"/groups/{h.G}/expenses/{id}", ApiClientExtensions.Json, Ct))!;

    /// <summary>
    /// An edit of a stored expense, the same as it is but for what is given. A lone payer pays a new amount in full, so the
    /// edit is valid and only the former-member rule can refuse it.
    /// </summary>
    private static object Edit(ExpenseDto e, string? description = null, long? amount = null, string? currency = null,
        string? fxRate = null, (Guid Member, long Minor)[]? payers = null, Guid[]? participants = null)
    {
        var total = amount ?? e.AmountMinor;
        (Guid Member, long Minor)[] paid = payers
            ?? (e.Payers.Count == 1 ? [(e.Payers[0].MemberId, total)] : [.. e.Payers.Select(p => (p.MemberId, p.AmountMinor))]);
        return new
        {
            id = e.Id, description = description ?? e.Description, category = e.Category, currency = currency ?? e.Currency,
            amountMinor = total, occurredOn = e.OccurredOn.ToString("yyyy-MM-dd"),
            payers = paid.Select(p => new { memberId = p.Member, amountMinor = p.Minor }).ToArray(),
            split = participants is null
                ? new { method = e.Split.Method, participants = e.Split.Participants.Select(p => new { memberId = p.MemberId, value = p.Value }).ToArray() }
                : new { method = "equal", participants = participants.Select(m => new { memberId = m, value = (long?)null }).ToArray() },
            version = e.Version, fxRate,
        };
    }

    /// <summary>A 409 former_member naming Sam, saying what was refused and what to do instead.</summary>
    private static async Task RefusedAsync(HttpResponseMessage r, string says)
    {
        var body = await r.Content.ReadAsStringAsync(Ct);
        Assert.True(r.StatusCode == HttpStatusCode.Conflict, r.StatusCode + " " + body);
        using var problem = JsonDocument.Parse(body);
        Assert.Equal("former_member", problem.RootElement.GetProperty("code").GetString());
        var detail = problem.RootElement.GetProperty("detail").GetString()!;
        Assert.StartsWith("Sam left the group", detail);
        Assert.Contains(says, detail);
    }

    private static async Task<string?> CodeAsync(HttpResponseMessage r)
    {
        using var problem = JsonDocument.Parse(await r.Content.ReadAsStringAsync(Ct));
        return problem.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    /// <summary>Everyone, Sam included, owes and is owed nothing in every currency.</summary>
    private static async Task AllSquareAsync(Household h)
    {
        var balances = (await h.Coordinator.GetFromJsonAsync<BalancesDto>($"/groups/{h.G}/balances", ApiClientExtensions.Json, Ct))!;
        Assert.All(balances.Currencies, c => Assert.All(c.Members, m => Assert.True(m.NetMinor == 0, $"{c.Currency} {m.MemberId} {m.NetMinor}")));
        Assert.All(balances.Currencies, c => Assert.Contains(c.Members, m => m.MemberId == h.Sam));
    }

    /// <summary>
    /// Everything a refused change could have touched: every expense as stored and whether deleted, every payment, the plan's
    /// version and reversals, table bills, and how many audit entries and outbox messages the group has.
    /// </summary>
    private async Task<string> LedgerAsync(Guid g)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var expenses = (await db.Expenses.AsNoTracking().Where(e => e.GroupId == g).OrderBy(e => e.Id).ToListAsync(Ct))
            .Select(e => new { Expense = Kitty.Ledger.Features.Expenses.ExpenseMapping.ToDto(e), e.DeletedAt });
        var settlements = await db.Settlements.AsNoTracking().Where(s => s.GroupId == g).OrderBy(s => s.Id)
            .Select(s => new { s.Id, s.FromMemberId, s.ToMemberId, s.Currency, s.AmountMinor, s.ConvertedAmountMinor, s.DeletedAt }).ToListAsync(Ct);
        var board = await db.PlanBoards.AsNoTracking().Where(b => b.GroupId == g).Select(b => (int?)b.Version).SingleOrDefaultAsync(Ct);
        var entries = await db.PlanEntries.AsNoTracking().Where(e => e.GroupId == g).OrderBy(e => e.Id)
            .Select(e => new { e.Id, e.Reversed, e.ExpenseId }).ToListAsync(Ct);
        var tables = await db.ReceiptSessions.AsNoTracking().Where(s => s.GroupId == g).OrderBy(s => s.Id)
            .Select(s => new { s.Id, s.Status, s.Version, s.ExpenseId }).ToListAsync(Ct);
        var audit = await db.AuditEntries.CountAsync(a => a.GroupId == g, Ct);
        var outbox = await db.OutboxMessages.CountAsync(m => m.Key == g.ToString(), Ct);
        return JsonSerializer.Serialize(new { expenses, settlements, board, entries, tables, audit, outbox });
    }

    /// <summary>The R200 case: Sam spends R400 equally with the coordinator, is paid R200 back and is removed square.</summary>
    private async Task<(Household H, ExpenseDto Dinner, Guid Payback)> R200Async()
    {
        var h = await HouseholdAsync();
        var dinner = await h.Leaver.AddEqualAsync(h.G, 40000, h.Sam, [h.Me, h.Sam], on: On);
        var payback = await h.Coordinator.SettleAsync(h.G, h.Me, h.Sam, 20000);
        payback.EnsureSuccessStatusCode();
        return (h, dinner, (await payback.ReadAsync<SettlementDto>()).Id);
    }

    [Fact]
    public async Task After_the_R200_case_the_former_members_expense_and_payment_keep_their_money_and_stay()
    {
        var (h, dinner, payback) = await R200Async();
        await Ok(RemoveSamAsync(h));
        await AllSquareAsync(h);
        var before = await LedgerAsync(h.G);
        var url = $"/groups/{h.G}/expenses/{dinner.Id}";

        // Deleting it would leave the coordinator owed R200 by someone who can no longer pay; a retry hears the same.
        var key = Guid.NewGuid().ToString();
        await RefusedAsync(await h.Coordinator.DeleteAsync(url, key), "deleting this expense would change what they owe");
        await RefusedAsync(await h.Coordinator.DeleteAsync(url, key), "deleting this expense would change what they owe");
        await RefusedAsync(await h.Coordinator.DeleteAsync($"/groups/{h.G}/settlements/{payback}", null),
            "deleting this payment would reopen a balance");
        foreach (var edit in new[]
        {
            Edit(dinner, amount: 40002),
            Edit(dinner, participants: [h.Me]),
            Edit(dinner, participants: [h.Sam]),
            Edit(dinner, payers: [(h.Me, 40000)]),
            Edit(dinner, payers: [(h.Me, 20000), (h.Sam, 20000)]),
            Edit(dinner, currency: "EUR", fxRate: "20"),
        })
            await RefusedAsync(await h.Coordinator.PutJsonAsync(url, edit), "amount, currency, rate, payers and split can't change");
        var advice = await h.Coordinator.DeleteAsync(url, null);
        Assert.Contains("record a new expense or payment between current members", await advice.Content.ReadAsStringAsync(Ct));

        Assert.Equal(before, await LedgerAsync(h.G));
        await AllSquareAsync(h);
        Assert.Equal(HttpStatusCode.OK, (await h.Coordinator.GetAsync(url, Ct)).StatusCode);
        // Nor can Sam be put back into money: not in a new payment, nor added to an expense that never named them.
        Assert.Equal(HttpStatusCode.BadRequest, (await h.Coordinator.SettleAsync(h.G, h.Sam, h.Me, 20000)).StatusCode);

        // What doesn't move money still changes, keeping the money exactly as stored.
        var renamed = await h.Coordinator.PutJsonAsync(url, Edit(dinner, description: "Farewell dinner"));
        Assert.True(renamed.StatusCode == HttpStatusCode.OK, await renamed.Content.ReadAsStringAsync(Ct));
        var after = await ExpenseAsync(h, dinner.Id);
        Assert.Equal(("Farewell dinner", 40000L, dinner.Version + 1), (after.Description, after.AmountMinor, after.Version));
        Assert.Equal(dinner.Payers, after.Payers);
        Assert.Equal(dinner.Shares, after.Shares);
        await AllSquareAsync(h);

        // The coordinator's own expense names nobody who left: it edits and deletes as any other.
        var lunch = await h.Coordinator.AddEqualAsync(h.G, 9000, h.Me, [h.Me], on: On);
        var lunchUrl = $"/groups/{h.G}/expenses/{lunch.Id}";
        var dropped = await h.Coordinator.PutJsonAsync(lunchUrl, Edit(lunch, participants: [h.Me, h.Sam]));
        Assert.Equal(HttpStatusCode.BadRequest, dropped.StatusCode);
        Assert.Equal("member_not_in_group", await CodeAsync(dropped));
        await Ok(h.Coordinator.PutJsonAsync(lunchUrl, Edit(lunch, amount: 9500)));
        await Ok(h.Coordinator.DeleteAsync(lunchUrl, null), HttpStatusCode.NoContent);
        await AllSquareAsync(h);
    }

    [Fact]
    public async Task Across_currencies_and_both_directions_nothing_recorded_with_a_former_member_moves()
    {
        var h = await HouseholdAsync();
        // Sam is owed €10 for a museum they paid for, and owes R200 for groceries the coordinator paid for.
        var museum = await h.Leaver.PostJsonAsync($"/groups/{h.G}/expenses", new
        {
            id = Guid.NewGuid(), description = "Museum", category = "entertainment", currency = "EUR", amountMinor = 2000L,
            occurredOn = On.ToString("yyyy-MM-dd"), payers = new[] { new { memberId = h.Sam, amountMinor = 2000L } },
            split = new { method = "equal", participants = new[] { h.Me, h.Sam }.Select(m => new { memberId = m, value = (long?)null }) },
            fxRate = "20",
        });
        museum.EnsureSuccessStatusCode();
        var euros = await museum.ReadAsync<ExpenseDto>();
        var rands = await h.Coordinator.AddEqualAsync(h.G, 40000, h.Me, [h.Me, h.Sam], on: On);
        // Each currency settled on its own: the coordinator pays Sam €10 and Sam pays the coordinator R200.
        var toSam = await h.Coordinator.PostJsonAsync($"/groups/{h.G}/settlements", new
        {
            id = Guid.NewGuid(), fromMemberId = h.Me, toMemberId = h.Sam, currency = "EUR", amountMinor = 1000L, fxRate = "20",
        });
        toSam.EnsureSuccessStatusCode();
        var fromSam = await h.Leaver.SettleAsync(h.G, h.Sam, h.Me, 20000);
        fromSam.EnsureSuccessStatusCode();
        await Ok(RemoveSamAsync(h));
        await AllSquareAsync(h);
        var before = await LedgerAsync(h.G);

        foreach (var id in new[] { euros.Id, rands.Id })
            await RefusedAsync(await h.Coordinator.DeleteAsync($"/groups/{h.G}/expenses/{id}", null), "deleting this expense");
        foreach (var payment in new[] { (await toSam.ReadAsync<SettlementDto>()).Id, (await fromSam.ReadAsync<SettlementDto>()).Id })
            await RefusedAsync(await h.Coordinator.DeleteAsync($"/groups/{h.G}/settlements/{payment}", null), "deleting this payment");
        foreach (var (expense, edit) in new[]
        {
            // Another rate changes what they owe once converted; another currency changes it in both.
            (euros, Edit(euros, fxRate: "21")),
            (euros, Edit(euros, currency: "ZAR")),
            (euros, Edit(euros, amount: 2001)),
            (rands, Edit(rands, amount: 40001)),
            (rands, Edit(rands, participants: [h.Me])),
            (rands, Edit(rands, currency: "EUR", fxRate: "20")),
        })
            await RefusedAsync(await h.Coordinator.PutJsonAsync($"/groups/{h.G}/expenses/{expense.Id}", edit), "can't change");
        Assert.Equal(before, await LedgerAsync(h.G));
        await AllSquareAsync(h);

        // A new description keeps the stored rate: no fresh lookup quietly changes the converted amount.
        static async Task<(string? Rate, long? Converted)> RateOf(HttpResponseMessage r)
        {
            using var dto = JsonDocument.Parse(await r.Content.ReadAsStringAsync(Ct));
            return (dto.RootElement.GetProperty("fxRate").GetString(), dto.RootElement.GetProperty("convertedAmountMinor").GetInt64());
        }
        var stored = await RateOf(await h.Coordinator.GetAsync($"/groups/{h.G}/expenses/{euros.Id}", Ct));
        Assert.Equal(40000L, stored.Converted);
        var renamed = await h.Coordinator.PutJsonAsync($"/groups/{h.G}/expenses/{euros.Id}", Edit(euros, description: "Gallery"));
        Assert.True(renamed.StatusCode == HttpStatusCode.OK, await renamed.Content.ReadAsStringAsync(Ct));
        Assert.Equal(stored, await RateOf(renamed));
        // The same rate typed in is the same money too.
        var typed = await ExpenseAsync(h, euros.Id);
        await Ok(h.Coordinator.PutJsonAsync($"/groups/{h.G}/expenses/{euros.Id}", Edit(typed, description: "Museum", fxRate: stored.Rate)));
        await AllSquareAsync(h);
    }

    [Theory]
    [InlineData("delete expense")]
    [InlineData("edit expense")]
    [InlineData("delete payment")]
    public async Task A_change_racing_the_removal_either_lands_first_and_blocks_it_or_is_refused(string change)
    {
        for (var round = 0; round < 3; round++)
        {
            var (h, dinner, payback) = await R200Async();
            var removal = Cmd(await Read(h.Coordinator, h.G), "remove") with { MemberId = h.Sam };
            var url = $"/groups/{h.G}/expenses/{dinner.Id}";
            var results = await Task.WhenAll(h.Coordinator.PostJsonAsync(Planning(h.G), removal), change switch
            {
                "delete expense" => h.Coordinator.DeleteAsync(url, null),
                "edit expense" => h.Coordinator.PutJsonAsync(url, Edit(dinner, amount: 40002)),
                _ => h.Coordinator.DeleteAsync($"/groups/{h.G}/settlements/{payback}", null),
            });
            var (removed, changed) = (results[0], results[1]);
            var outcome = $"{change}: removal {removed.StatusCode} {await removed.Content.ReadAsStringAsync(Ct)}, change {changed.StatusCode}";
            Assert.True(removed.IsSuccessStatusCode != changed.IsSuccessStatusCode, outcome);
            if (removed.IsSuccessStatusCode)
            {
                await RefusedAsync(changed, "Sam left the group");
                Assert.Contains(h.Sam, (await Read(h.Coordinator, h.G)).RemovedIds);
                await AllSquareAsync(h);
            }
            else
            {
                // The change landed first, so Sam owes or is owed again and stays a member until that is settled.
                Assert.Equal(HttpStatusCode.BadRequest, removed.StatusCode);
                Assert.Contains("Settle up with the member first", await removed.Content.ReadAsStringAsync(Ct));
                Assert.Empty((await Read(h.Coordinator, h.G)).RemovedIds);
                Assert.Equal(HttpStatusCode.OK, (await h.Leaver.GetAsync(Planning(h.G), Ct)).StatusCode);
            }
        }
    }

    [Fact]
    public async Task A_bill_payment_split_with_a_former_member_is_never_reversed_while_ones_naming_only_members_are()
    {
        var h = await HouseholdAsync();
        var c = h.Coordinator;
        var bill = Cmd(await Read(c, h.G), "bill", null, 40000);
        var p = await Run(c, h.G, bill);
        p = await Run(c, h.G, Cmd(p, "pay", bill.Id, 40000) with { Weights = new() { [h.Me] = 1, [h.Sam] = 1 } });
        var paid = p.Activity.First();
        Assert.Equal("pay", paid.Action);
        await Ok(h.Leaver.SettleAsync(h.G, h.Sam, h.Me, 20000), HttpStatusCode.Created);
        await Ok(RemoveSamAsync(h));
        var before = await LedgerAsync(h.G);

        p = await Read(c, h.G);
        await RefusedAsync(await c.PostJsonAsync(Planning(h.G), Cmd(p, "reverse", bill.Id) with { SourceId = paid.Id }),
            "reversing this payment would delete its expense");
        await RefusedAsync(await c.PostJsonAsync($"/groups/{h.G}/plans/{bill.Id}/reversals",
            new PlanReversalRequest(Guid.NewGuid(), p.Version, paid.Id)), "reversing this payment would delete its expense");
        // Its expense is refused for the same reason first, since reversing it on the plan would be too.
        await RefusedAsync(await c.DeleteAsync($"/groups/{h.G}/expenses/{paid.SourceId}", null), "deleting this expense");
        Assert.Equal(before, await LedgerAsync(h.G));
        Assert.False((await Read(c, h.G)).Activity.Single(e => e.Id == paid.Id).Reversed);
        await AllSquareAsync(h);

        // A payment naming only current members still reverses, deleting its expense.
        var own = Cmd(p, "bill", null, 5000);
        p = await Run(c, h.G, own);
        p = await Run(c, h.G, Cmd(p, "pay", own.Id, 5000) with { Weights = new() { [h.Me] = 1 } });
        var mine = p.Activity.First();
        p = await Run(c, h.G, Cmd(p, "reverse", own.Id) with { SourceId = mine.Id });
        Assert.True(p.Activity.Single(e => e.Id == mine.Id).Reversed);
        Assert.Equal(HttpStatusCode.NotFound, (await c.GetAsync($"/groups/{h.G}/expenses/{mine.SourceId}", Ct)).StatusCode);
        await AllSquareAsync(h);
    }

    [Fact]
    public async Task A_pot_refund_to_a_former_member_is_never_reversed_while_a_members_is()
    {
        var h = await HouseholdAsync();
        var c = h.Coordinator;
        var pot = Cmd(await Read(c, h.G), "collection", null, 40000);
        var p = await Run(c, h.G, pot);
        p = await Run(h.Leaver, h.G, Cmd(p, "deposit", pot.Id, 30000));
        p = await Run(c, h.G, Cmd(p, "refund", pot.Id, 30000) with { MemberId = h.Sam });
        var refund = p.Activity.First();
        await Ok(RemoveSamAsync(h));
        var before = await LedgerAsync(h.G);

        p = await Read(c, h.G);
        await RefusedAsync(await c.PostJsonAsync(Planning(h.G), Cmd(p, "reverse", pot.Id) with { SourceId = refund.Id }),
            "reversing this refund would leave the pot owing them");
        await RefusedAsync(await c.PostJsonAsync($"/groups/{h.G}/plans/{pot.Id}/reversals",
            new PlanReversalRequest(Guid.NewGuid(), p.Version, refund.Id)), "reversing this refund");
        Assert.Equal(before, await LedgerAsync(h.G));
        Assert.Equal(0, (await Read(c, h.G)).Items.Single(i => i.Id == pot.Id).UsedMinor);

        // The holder's own refund to themselves still reverses.
        p = await Run(c, h.G, Cmd(p, "deposit", pot.Id, 1000));
        p = await Run(c, h.G, Cmd(p, "refund", pot.Id, 1000) with { MemberId = h.Me });
        var own = p.Activity.First();
        p = await Run(c, h.G, Cmd(p, "reverse", pot.Id) with { SourceId = own.Id });
        Assert.True(p.Activity.Single(e => e.Id == own.Id).Reversed);
        Assert.Equal(1000, p.Items.Single(i => i.Id == pot.Id).UsedMinor);
        await AllSquareAsync(h);
    }

    [Fact]
    public async Task Credit_in_a_pot_that_still_holds_money_blocks_removal_until_it_is_refunded()
    {
        var h = await HouseholdAsync();
        var c = h.Coordinator;
        var pot = Cmd(await Read(c, h.G), "collection", null, 40000);
        await Run(c, h.G, pot);
        await Run(c, h.G, Cmd(await Read(c, h.G), "deposit", pot.Id, 10000));
        await Run(h.Leaver, h.G, Cmd(await Read(c, h.G), "deposit", pot.Id, 10000));

        async Task Blocked()
        {
            var before = await LedgerAsync(h.G);
            var r = await RemoveSamAsync(h);
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Contains("still holds money the member put in", await r.Content.ReadAsStringAsync(Ct));
            Assert.Equal(before, await LedgerAsync(h.G));
            Assert.Empty((await Read(c, h.G)).RemovedIds);
        }

        await Blocked();
        // Partly spent, it holds R50 of the R200 put in: less than Sam's credit, but still money to give back.
        await Run(c, h.G, Cmd(await Read(c, h.G), "spend", pot.Id, 15000) with { Pooled = true });
        await Blocked();
        await Run(c, h.G, Cmd(await Read(c, h.G), "refund", pot.Id, 4000) with { MemberId = h.Sam });
        await Blocked();
        // All it can refund is refunded. What was spent from Sam's share can't be, and doesn't keep them.
        await Run(c, h.G, Cmd(await Read(c, h.G), "refund", pot.Id, 1000) with { MemberId = h.Sam });
        await Ok(RemoveSamAsync(h));

        var after = await Read(c, h.G);
        Assert.Contains(h.Sam, after.RemovedIds);
        Assert.Contains(after.Activity, e => e.Action == "deposit" && e.ActorId == h.Sam && e.AmountMinor == 10000 && !e.Reversed);
        Assert.Equal([1000L, 4000L], after.Activity.Where(e => e.Action == "refund" && e.MemberId == h.Sam && !e.Reversed).Select(e => e.AmountMinor).Order());
        var item = after.Items.Single(i => i.Id == pot.Id);
        Assert.Equal((0L, false), (item.UsedMinor, item.Closed));
    }

    [Theory]
    [InlineData("spent")]
    [InlineData("refunded")]
    [InlineData("reversed")]
    [InlineData("pledged")]
    public async Task A_member_with_nothing_left_to_refund_in_a_pot_can_be_removed(string how)
    {
        var h = await HouseholdAsync();
        var c = h.Coordinator;
        var pot = Cmd(await Read(c, h.G), "collection", null, 40000);
        var p = await Run(c, h.G, pot);
        // Someone else's money stays in the pot, unless all of it is spent.
        p = await Run(c, h.G, Cmd(p, "deposit", pot.Id, 5000));
        p = await Run(h.Leaver, h.G, Cmd(p, how == "pledged" ? "pledge" : "deposit", pot.Id, 10000));
        var theirs = p.Activity.First();
        if (how == "spent") p = await Run(c, h.G, Cmd(p, "spend", pot.Id, 15000) with { Pooled = true });
        if (how == "refunded") p = await Run(c, h.G, Cmd(p, "refund", pot.Id, 10000) with { MemberId = h.Sam });
        if (how == "reversed") p = await Run(h.Leaver, h.G, Cmd(p, "reverse", pot.Id) with { SourceId = theirs.Id });
        var used = p.Items.Single(i => i.Id == pot.Id).UsedMinor;
        Assert.Equal(how == "spent" ? 0 : 5000, used);

        await Ok(RemoveSamAsync(h));

        var after = await Read(c, h.G);
        Assert.Contains(h.Sam, after.RemovedIds);
        Assert.Contains(after.Activity, e => e.Id == theirs.Id && e.AmountMinor == 10000 && e.Reversed == (how == "reversed"));
        Assert.Equal(used, after.Items.Single(i => i.Id == pot.Id).UsedMinor);
    }

    [Fact]
    public async Task A_spend_reversed_after_the_removal_still_lets_the_holder_refund_the_former_member_for_good()
    {
        var h = await HouseholdAsync();
        var c = h.Coordinator;
        var pot = Cmd(await Read(c, h.G), "collection", null, 40000);
        var p = await Run(c, h.G, pot);
        p = await Run(h.Leaver, h.G, Cmd(p, "deposit", pot.Id, 10000));
        p = await Run(c, h.G, Cmd(p, "spend", pot.Id, 10000) with { Pooled = true });
        var spend = p.Activity.First();
        await Ok(RemoveSamAsync(h));

        p = await Run(c, h.G, Cmd(await Read(c, h.G), "reverse", pot.Id) with { SourceId = spend.Id });
        Assert.Equal(10000, p.Items.Single(i => i.Id == pot.Id).UsedMinor);
        p = await Run(c, h.G, Cmd(p, "refund", pot.Id, 10000) with { MemberId = h.Sam });
        var refund = p.Activity.First();
        Assert.Equal(0, p.Items.Single(i => i.Id == pot.Id).UsedMinor);
        await RefusedAsync(await c.PostJsonAsync(Planning(h.G), Cmd(p, "reverse", pot.Id) with { SourceId = refund.Id }),
            "reversing this refund would leave the pot owing them");
        await AllSquareAsync(h);
    }

    [Fact]
    public async Task A_shop_split_with_a_former_member_keeps_its_expense_while_a_members_own_shop_deletes()
    {
        var h = await HouseholdAsync();
        var c = h.Coordinator;
        var plans = $"/groups/{h.G}/plans";
        var list = Guid.NewGuid();
        await Ok(c.PostJsonAsync(plans, new { id = list, version = (await Read(c, h.G)).Version, kind = "list", title = "Weekly shop",
            category = "groceries" }), HttpStatusCode.Created);
        async Task<Guid> Ticked(string text)
        {
            var item = Guid.NewGuid();
            await Ok(c.PostJsonAsync($"{plans}/{list}/items", new AddListItemRequest(item, (await Read(c, h.G)).Version, text)));
            await Ok(c.PatchJsonAsync($"{plans}/{list}/items/{item}", new SetListItemRequest(Guid.NewGuid(), (await Read(c, h.G)).Version, true)));
            return item;
        }
        async Task<HttpResponseMessage> Checkout(Guid item, Dictionary<Guid, long> weights) =>
            await c.PostJsonAsync($"{plans}/{list}/checkout", new
            {
                id = Guid.NewGuid(), version = (await Read(c, h.G)).Version, mode = "split", amountMinor = 40000L, date = On,
                tickedIds = new[] { item }, weights,
            });
        async Task<ExpenseDto> Bought()
        {
            await using var scope = factory.Services.CreateAsyncScope();
            var id = await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses
                .Where(e => e.GroupId == h.G && e.DeletedAt == null).OrderByDescending(e => e.CreatedAt).Select(e => e.Id).FirstAsync(Ct);
            return await ExpenseAsync(h, id);
        }

        await Ok(Checkout(await Ticked("Milk"), new() { [h.Me] = 1, [h.Sam] = 1 }));
        var shared = await Bought();
        await Ok(h.Leaver.SettleAsync(h.G, h.Sam, h.Me, 20000), HttpStatusCode.Created);
        await Ok(RemoveSamAsync(h));
        var before = await LedgerAsync(h.G);

        var url = $"/groups/{h.G}/expenses/{shared.Id}";
        await RefusedAsync(await c.DeleteAsync(url, null), "deleting this expense");
        await RefusedAsync(await c.PutJsonAsync(url, Edit(shared, amount: 30000)), "can't change");
        await RefusedAsync(await c.PutJsonAsync(url, Edit(shared, participants: [h.Me])), "can't change");
        // A new shop can't be split onto them either.
        var bread = await Ticked("Bread");
        before = await LedgerAsync(h.G);
        Assert.Equal(HttpStatusCode.BadRequest, (await Checkout(bread, new() { [h.Me] = 1, [h.Sam] = 1 })).StatusCode);
        Assert.Equal(before, await LedgerAsync(h.G));
        await AllSquareAsync(h);

        // The coordinator's own shop is an ordinary expense that deletes as any other.
        await Ok(Checkout(bread, new() { [h.Me] = 1 }));
        var own = await Bought();
        Assert.NotEqual(shared.Id, own.Id);
        await Ok(c.DeleteAsync($"/groups/{h.G}/expenses/{own.Id}", null), HttpStatusCode.NoContent);
        await AllSquareAsync(h);
    }

    [Fact]
    public async Task A_table_bill_is_never_split_onto_a_former_member_and_confirms_once_they_are_off_it()
    {
        var h = await HouseholdAsync();
        var c = h.Coordinator;
        var (burger, salad) = (Guid.NewGuid(), Guid.NewGuid());
        var claimed = await c.CreateSessionAsync(h.G, h.Me);
        await Ok(c.PutItemsAsync(h.G, claimed.Id, (burger, "Burger", 20000), (salad, "Salad", 20000)));
        await Ok(c.ClaimAsync(h.G, claimed.Id, burger), HttpStatusCode.NoContent);
        await Ok(h.Leaver.ClaimAsync(h.G, claimed.Id, salad), HttpStatusCode.NoContent);
        var paidBySam = await c.CreateSessionAsync(h.G, h.Sam, "Drinks");
        var round = Guid.NewGuid();
        await Ok(c.PutItemsAsync(h.G, paidBySam.Id, (round, "Round", 30000)));
        await Ok(c.ClaimAsync(h.G, paidBySam.Id, round), HttpStatusCode.NoContent);
        await Ok(RemoveSamAsync(h));
        // Reviewed at the version they are at, so only who is on them stands in the way.
        var (claimedLocked, paidBySamLocked) = (await c.LockAsync(h.G, claimed.Id), await c.LockAsync(h.G, paidBySam.Id));
        var before = await LedgerAsync(h.G);

        await RefusedAsync(await c.ConfirmAsync(h.G, claimed.Id, claimedLocked.Version), "this bill can't be split onto them");
        await RefusedAsync(await c.ConfirmAsync(h.G, paidBySam.Id, paidBySamLocked.Version), "cancel the bill and start it again");
        Assert.Equal(before, await LedgerAsync(h.G));
        Assert.Equal(("locked", (Guid?)null), ((await c.GetSessionAsync(h.G, claimed.Id)).Status, (await c.GetSessionAsync(h.G, claimed.Id)).ExpenseId));

        // Replacing what they claimed lets a member claim it, and the bill confirms on current members alone.
        var salad2 = Guid.NewGuid();
        await Ok(c.PostJsonAsync($"/groups/{h.G}/table-sessions/{claimed.Id}/unlock", new { }));
        await Ok(c.PutItemsAsync(h.G, claimed.Id, (burger, "Burger", 20000), (salad2, "Salad", 20000)));
        await Ok(c.ClaimAsync(h.G, claimed.Id, salad2), HttpStatusCode.NoContent);
        await Ok(c.LockAndConfirmAsync(h.G, claimed.Id));
        var bill = await ExpenseAsync(h, (await c.GetSessionAsync(h.G, claimed.Id)).ExpenseId!.Value);
        Assert.Equal([h.Me], bill.Shares.Select(s => s.MemberId));
        await Ok(c.PostJsonAsync($"/groups/{h.G}/table-sessions/{paidBySam.Id}/cancel", new { }));
        await AllSquareAsync(h);
    }
}
