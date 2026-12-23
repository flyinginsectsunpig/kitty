using System.Net;
using Kitty.Ledger.Features.Planning;
using Microsoft.Extensions.DependencyInjection;
using Kitty.Ledger.Data;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.IntegrationTests;

[Collection(ApiCollection.Name)]
public class PlanningTests(LedgerApiFactory factory)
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

    [Fact]
    public async Task Instalments_link_once_and_protect_source_from_legacy_edits()
    {
        var c = factory.NewUser("Payer");
        var other = factory.NewUser("Other");
        var g = (await c.CreateGroupAsync()).Id;
        await other.JoinAsync(c, g);
        var p = await Read(c, g);
        var peer = (await Read(other, g)).MeId;
        p = await Run(c, g, Cmd(p, "bill", null, 500000));
        var bill = p.Items.Single().Id;
        p = await Run(other, g, Cmd(p, "claim", bill));
        var add = Cmd(p, "pay", bill, 200000);
        var key = Guid.NewGuid().ToString();
        // p is now the peer's view. Use the payer and peer explicitly.
        var payer = (await Read(c, g)).MeId;
        add = add with { Weights = new() { [peer] = 1, [payer] = 1 } };
        var first = await c.PostJsonAsync(Path(g), add, key);
        first.EnsureSuccessStatusCode();
        (await c.PostJsonAsync(Path(g), add, key)).EnsureSuccessStatusCode();
        p = await Read(c, g);
        Assert.Equal(300000, p.Items.Single().RemainingMinor);
        var linked = p.Activity.First().SourceId;
        Assert.Equal(HttpStatusCode.Conflict, (await c.DeleteAsync($"/groups/{g}/expenses/{linked}", null)).StatusCode);
        var expense = await c.SpendAsync(g, 150000, payer, [payer], "Meter", new(2026, 12, 2));
        p = await Run(c, g, Cmd(p, "link", bill, 150000) with { SourceId = expense });
        Assert.Equal(150000, p.Items.Single().RemainingMinor);
        var command = Cmd(p, "pay", bill, 150000);
        var race = await Task.WhenAll(c.PostJsonAsync(Path(g), command), other.PostJsonAsync(Path(g), command with { Id = Guid.NewGuid() }));
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.OK);
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.Conflict);
        p = await Read(c, g);
        Assert.True(p.Items.Single().Closed);
        Assert.Equal(0, p.Items.Single().RemainingMinor);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "pay", bill, 1))).StatusCode);
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        Assert.Equal(500000, await db.Expenses.Where(e => e.GroupId == g && e.DeletedAt == null).SumAsync(e => e.AmountMinor, Ct));
    }

    [Fact]
    public async Task Collection_and_goals_do_not_invent_debt_or_double_count_purchases()
    {
        var c = factory.NewUser("Holder");
        var other = factory.NewUser("Tenant");
        var g = (await c.CreateGroupAsync()).Id;
        await other.JoinAsync(c, g);
        var before = await c.GetStringAsync($"/groups/{g}/balances", Ct);
        var p = await Run(c, g, Cmd(await Read(c,g), "budget", null, 400000));
        p = await Run(c, g, Cmd(p, "collection", null, 400000));
        var rent = p.Items.Single(x => x.Kind == "collection").Id;
        p = await Run(other, g, Cmd(p, "deposit", rent, 300000));
        var tenant = p.MeId;
        Assert.Equal(0, p.Items.Single(i => i.Kind == "budget").UsedMinor);
        Assert.Equal(HttpStatusCode.BadRequest, (await other.PostJsonAsync(Path(g), Cmd(p, "spend", rent, 1000) with { Pooled = true })).StatusCode);
        p = await Run(c, g, Cmd(p, "refund", rent, 35000) with { MemberId = tenant });
        p = await Run(c, g, Cmd(p, "spend", rent, 265000) with { Pooled = true });
        Assert.Equal(135000, p.Items.Single(i => i.Kind == "budget").RemainingMinor);
        Assert.Equal(0, p.Items.Single(i => i.Id == rent).UsedMinor);
        p = await Run(c, g, Cmd(p, "goal", null, 500000));
        var goal = p.Items.Single(i => i.Kind == "goal").Id;
        p = await Run(c, g, Cmd(p, "contribute", goal, 500000));
        var deposit = p.Activity.First().Id;
        p = await Run(c, g, Cmd(p, "withdraw", goal, 50000));
        p = await Run(c, g, Cmd(p, "spend", goal, 150000) with { Pooled = true });
        Assert.Equal(300000, p.Items.Single(i => i.Id == goal).UsedMinor);
        using var summary = System.Text.Json.JsonDocument.Parse(await c.GetStringAsync($"/groups/{g}/spending", Ct));
        Assert.Equal(415000, summary.RootElement.GetProperty("currencies")[0].GetProperty("total").GetProperty("minor").GetInt64());
        Assert.Contains("Shared funds", await c.GetStringAsync($"/groups/{g}/expense-lines", Ct));
        Assert.Contains("Shared funds", await c.GetStringAsync($"/groups/{g}/wrapped", Ct));
        Assert.Equal(-15000, p.Items.Single(i => i.Kind == "budget").RemainingMinor);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "reverse", goal) with { SourceId = deposit })).StatusCode);
        p = await Run(c, g, Cmd(p, "reverse", goal) with { SourceId = p.Activity.First().Id });
        Assert.Equal(450000, p.Items.Single(i => i.Id == goal).UsedMinor);
        Assert.Equal(before, await c.GetStringAsync($"/groups/{g}/balances", Ct));
    }

    [Fact]
    public async Task Household_coordinator_controls_entry_and_removed_member_cannot_replay_private_data()
    {
        var c = factory.NewUser("Admin");
        var other = factory.NewUser("Member");
        var outsider = factory.NewUser("Guest");
        var g = (await c.CreateGroupAsync()).Id;
        await other.JoinAsync(c, g);
        var old = await other.CreateInviteAsync(g);
        var p = await Run(c, g, Cmd(await Read(c,g), "household"));
        Assert.NotEqual(HttpStatusCode.OK, (await outsider.PostJsonAsync($"/invites/{old.Token}/accept", new {})).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.PostJsonAsync($"/groups/{g}/invites", new {})).StatusCode);
        var command = Cmd(p, "bill", null, 120000) with { Estimated = true };
        var key = Guid.NewGuid().ToString();
        (await other.PostJsonAsync(Path(g), command, key)).EnsureSuccessStatusCode();
        p = await Read(other, g);
        var member = p.MeId;
        p = await Run(c, g, Cmd(p, "finalise", command.Id, 114000));
        p = await Run(c, g, Cmd(p, "pay", command.Id, 114000) with { Pooled = true });
        Assert.True(p.Items.Single().Closed);
        var schedule = Guid.NewGuid();
        (await c.PostJsonAsync($"/groups/{g}/recurring", RecurringData.Monthly(schedule, p.MeId,
            [p.MeId, member], DateOnly.FromDateTime(DateTime.UtcNow).AddDays(5)))).EnsureSuccessStatusCode();
        p = await Run(c, g, Cmd(p, "remove") with { MemberId = member });
        Assert.Contains(member, p.RemovedIds);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.SettleAsync(g, p.MeId, member, 50)).StatusCode);
        await using var scope = factory.Services.CreateAsyncScope();
        Assert.True(await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().RecurringSchedules
            .AnyAsync(s => s.Id == schedule && s.Paused, Ct));
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync(Path(g), Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.PostJsonAsync(Path(g), command, key)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync($"/groups/{g}/balances", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_member_who_owes_or_is_owed_in_any_currency_is_removed_only_once_settled()
    {
        var c = factory.NewUser("Coordinator");
        var other = factory.NewUser("Flatmate");
        var g = (await c.CreateGroupAsync()).Id;
        await other.JoinAsync(c, g);
        var p = await Run(c, g, Cmd(await Read(c, g), "household"));
        var (me, member) = (p.MeId, (await Read(other, g)).MeId);
        // They owe R200 worth of euros and are owed R200: square once converted, but not in either currency.
        await c.SpendAsync(g, 2000, me, [me, member], "Museum", new(2026, 12, 2), currency: "EUR", fxRate: "20");
        await other.SpendAsync(g, 40000, member, [me, member], "Groceries", new(2026, 12, 3));
        var balances = await (await c.GetAsync($"/groups/{g}/balances", Ct)).ReadAsync<BalancesDto>();
        Assert.Equal(0, balances.Converted!.Members.Single(m => m.MemberId == member).NetMinor);

        async Task<string> Refused()
        {
            var r = await c.PostJsonAsync(Path(g), Cmd(await Read(c, g), "remove") with { MemberId = member });
            var body = await r.Content.ReadAsStringAsync(Ct);
            Assert.True(r.StatusCode == HttpStatusCode.BadRequest, r.StatusCode + " " + body);
            // Refused before anything changed: still a member, still reading the plan.
            Assert.Empty((await Read(c, g)).RemovedIds);
            Assert.Equal(HttpStatusCode.OK, (await other.GetAsync(Path(g), Ct)).StatusCode);
            return body;
        }
        var both = await Refused();
        Assert.Contains("EUR, ZAR", both);

        (await other.PostJsonAsync($"/groups/{g}/settlements", new
        {
            id = Guid.NewGuid(), fromMemberId = member, toMemberId = me, currency = "EUR", amountMinor = 1000, fxRate = "20",
        })).EnsureSuccessStatusCode();
        var owed = await Refused();
        Assert.Contains("in ZAR", owed);
        Assert.DoesNotContain("EUR", owed);

        (await c.SettleAsync(g, me, member, 20000)).EnsureSuccessStatusCode();
        p = await Run(c, g, Cmd(await Read(c, g), "remove") with { MemberId = member });
        Assert.Contains(member, p.RemovedIds);
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync(Path(g), Ct)).StatusCode);
    }

    [Fact]
    public async Task Monthly_occurrences_do_not_post_expenses_or_duplicate_reminders()
    {
        var c = factory.NewUser("Calendar");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Cmd(await Read(c,g), "bill", null, 8000) with { Monthly = true, DueOn = new(2028, 1, 31) });
        var original = p.Items.Single().Id;
        await Run(c, g, Cmd(p, "reminders"));
        async Task<int> Refresh(DateOnly date)
        {
            await using var scope = factory.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<PlanningCalendar>().RunAsync(g, date, Ct);
        }
        Assert.Equal(1, await Refresh(new(2028, 1, 31)));
        Assert.Equal(0, await Refresh(new(2028, 1, 31)));
        Assert.Equal(1, await Refresh(new(2028, 2, 29)));
        p = await Read(c, g);
        Assert.Equal(new DateOnly?[] { new(2028,1,31), new(2028,2,29), new(2028,3,31) }, p.Items.Select(i => i.DueOn));
        Assert.All(p.Items, i => Assert.Equal(0, i.UsedMinor));
        await Run(c, g, Cmd(p, "stop", original));
        await Refresh(new(2028, 5, 1));
        Assert.Equal(3, (await Read(c,g)).Items.Length);
        await using var scope = factory.Services.CreateAsyncScope();
        Assert.False(await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses.AnyAsync(e => e.GroupId == g, Ct));
    }

    [Fact]
    public async Task Collection_proof_is_private_to_contributor_and_collector_and_revoked_after_reversal()
    {
        var c = factory.NewUser("Holder");
        var tenant = factory.NewUser("Tenant");
        var peer = factory.NewUser("Peer");
        var group = await c.CreateGroupAsync();
        var g = group.Id;
        await tenant.JoinAsync(c, g);
        await peer.JoinAsync(c, g);
        var p = await Run(c, g, Cmd(await Read(c,g), "collection", null, 400000));
        var item = p.Items.Single().Id;
        p = await Run(tenant, g, Cmd(p,"deposit",item,100000));
        var entry = p.Activity.First().Id;
        var url = $"/groups/{g}/documents/entry/{entry}";
        var photo = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        var doc = new Kitty.Ledger.Features.Documents.DocumentUpload(Guid.NewGuid(), 0, photo, false, ExpectedRecipientId: (await c.MeAsync()).Id);
        (await tenant.PostJsonAsync(url, doc)).EnsureSuccessStatusCode();
        (await c.GetAsync(url + "/" + doc.Id, Ct)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await peer.GetAsync(url, Ct)).StatusCode);
        await Run(tenant, g, Cmd(p,"reverse",item) with { SourceId = entry });
        Assert.Equal(HttpStatusCode.NotFound, (await c.GetAsync(url + "/" + doc.Id, Ct)).StatusCode);
    }

    [Theory]
    [InlineData("collection", "deposit", "refund")]
    [InlineData("goal", "contribute", "withdraw")]
    public async Task A_closed_fund_never_traps_reversed_money(string kind, string deposit, string withdrawal)
    {
        var c = factory.NewUser("Holder");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Cmd(await Read(c, g), kind, null, 500));
        var id = p.Items.Single().Id;
        p = await Run(c, g, Cmd(p, deposit, id, 500));
        p = await Run(c, g, Cmd(p, withdrawal, id, 500));
        var source = p.Activity.First().Id;
        p = await Run(c, g, Cmd(p, "cancel", id));
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "reverse", id) with { SourceId = source })).StatusCode);
        Assert.Equal(0, (await Read(c, g)).Items.Single().UsedMinor);
    }

    [Fact]
    public async Task Pledges_stay_separate_from_saved_money_and_can_be_corrected()
    {
        var c = factory.NewUser("Saver");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Cmd(await Read(c, g), "goal", null, 500000));
        var goal = p.Items.Single().Id;
        p = await Run(c, g, Cmd(p, "pledge", goal, 200000));
        var first = p.Activity.First().Id;
        Assert.Equal((0L, 500000L), (p.Items.Single().UsedMinor, p.Items.Single().RemainingMinor));
        p = await Run(c, g, Cmd(p, "pledge", goal, 150000));
        Assert.True(p.Activity.Single(e => e.Id == first).Reversed);
        Assert.Equal(first, p.Activity.First().SourceId);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "pledge", goal, 500001))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "withdraw", goal, 1))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "spend", goal, 1) with { Pooled = true })).StatusCode);
        p = await Run(c, g, Cmd(p, "contribute", goal, 100000));
        Assert.Equal(100000, p.Items.Single().UsedMinor);
        var current = p.Activity.Single(e => e.Action == "pledge" && !e.Reversed).Id;
        p = await Run(c, g, Cmd(p, "reverse", goal) with { SourceId = current });
        Assert.DoesNotContain(p.Activity, e => e.Action == "pledge" && !e.Reversed);
        Assert.Equal((100000L, 400000L), (p.Items.Single().UsedMinor, p.Items.Single().RemainingMinor));
        p = await Run(c, g, Cmd(p, "bill", null, 1000));
        var bill = p.Items.Single(i => i.Kind == "bill").Id;
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Path(g), Cmd(p, "pledge", bill, 100))).StatusCode);
    }

    [Fact]
    public async Task A_replayed_operation_never_records_a_second_payment()
    {
        var c = factory.NewUser("Replay");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Cmd(await Read(c, g), "bill", null, 9000));
        var pay = Cmd(p, "pay", p.Items.Single().Id, 3000);
        p = await Run(c, g, pay);
        Assert.Equal(HttpStatusCode.Conflict, (await c.PostJsonAsync(Path(g), pay with { Version = p.Version })).StatusCode);
        Assert.Equal(6000, (await Read(c, g)).Items.Single().RemainingMinor);
        await using var scope = factory.Services.CreateAsyncScope();
        Assert.Equal(1, await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses.CountAsync(e => e.GroupId == g, Ct));
    }
}
