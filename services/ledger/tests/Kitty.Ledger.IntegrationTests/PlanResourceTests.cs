using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Kitty.Ledger.Data;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

[Collection(ApiCollection.Name)]
public class PlanResourceTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    // The ledger's planning day runs at UTC+2.
    private static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow.AddHours(2));
    private static string ThisMonth => Today.ToString("yyyy-MM", CultureInfo.InvariantCulture);
    private static string Plans(Guid g) => $"/groups/{g}/plans";
    // The shared client options read enums as numbers; the ledger writes them as camelCase names.
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };

    private static async Task<T> Body<T>(HttpResponseMessage r) => (await r.Content.ReadFromJsonAsync<T>(Wire, Ct))!;

    private static async Task<HttpStatusCode> Status(Task<HttpResponseMessage> request) => (await request).StatusCode;

    private static async Task<PlanResourceDetailDto> Expect(Task<HttpResponseMessage> request, HttpStatusCode status = HttpStatusCode.OK)
    {
        var r = await request;
        Assert.True(r.StatusCode == status, r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));
        return await Body<PlanResourceDetailDto>(r);
    }

    private static async Task<PlanResourceListDto> List(HttpClient c, Guid g)
    {
        var r = await c.GetAsync(Plans(g), Ct);
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        Assert.Contains("no-store", r.Headers.CacheControl?.ToString());
        return await Body<PlanResourceListDto>(r);
    }

    private static async Task<MyPlanDto[]> Mine(HttpClient c)
    {
        var r = await c.GetAsync("/me/plans", Ct);
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        Assert.Contains("no-store", r.Headers.CacheControl?.ToString());
        return await Body<MyPlanDto[]>(r);
    }

    private static Task<HttpResponseMessage> PostPlan(HttpClient c, Guid g, int version, string kind, string title,
        long? target = null, DateOnly? due = null, long? ask = null) =>
        c.PostJsonAsync(Plans(g), new
        {
            id = Guid.NewGuid(), version, kind, title, category = "other", targetMinor = target, dueOn = due, askPerMemberMinor = ask
        });

    private static async Task<Guid> NewGroup(HttpClient c, string name, string currency)
    {
        var id = Guid.NewGuid();
        var r = await c.PostJsonAsync("/groups", new { id, name, baseCurrency = currency });
        Assert.True(r.StatusCode == HttpStatusCode.Created, await r.Content.ReadAsStringAsync(Ct));
        return id;
    }

    private static async Task<HttpResponseMessage> LegacyPost(HttpClient c, Guid g, string action, Func<PlanCommand, PlanCommand>? shape = null)
    {
        var current = await (await c.GetAsync($"/groups/{g}/planning?month={ThisMonth}", Ct)).ReadAsync<PlanDto>();
        var command = new PlanCommand(Guid.NewGuid(), current.Version, ThisMonth, action);
        return await c.PostJsonAsync($"/groups/{g}/planning", shape?.Invoke(command) ?? command);
    }

    private static async Task<PlanDto> Legacy(HttpClient c, Guid g, string action, Func<PlanCommand, PlanCommand>? shape = null)
    {
        var r = await LegacyPost(c, g, action, shape);
        Assert.True(r.IsSuccessStatusCode, action + " " + await r.Content.ReadAsStringAsync(Ct));
        return await r.ReadAsync<PlanDto>();
    }

    [Fact]
    public async Task A_targetless_pot_keeps_pledges_apart_from_money_and_creates_no_debt()
    {
        var holder = factory.NewUser("Holder");
        var member = factory.NewUser("Member");
        var g = (await holder.CreateGroupAsync()).Id;
        await member.JoinAsync(holder, g);
        var balances = await holder.GetStringAsync($"/groups/{g}/balances", Ct);
        var d = await Expect(PostPlan(holder, g, (await List(holder, g)).Version, "pot", "Gift", ask: 5000), HttpStatusCode.Created);
        Assert.Equal(PlanResourceKind.Pot, d.Plan.Kind);
        Assert.Equal(PotCustody.Holder, d.Plan.Custody);
        Assert.Equal(d.MeId, d.Plan.HolderId);
        Assert.Null(d.Plan.TargetMinor);
        Assert.Null(d.Plan.RemainingMinor);
        Assert.Equal(5000L, d.Plan.AskPerMemberMinor);
        var url = $"{Plans(g)}/{d.Plan.Id}";

        d = await Expect(member.PostJsonAsync(url + "/pledges", new PlanPledgeRequest(Guid.NewGuid(), d.Version, 5000)));
        var payer = d.MeId;
        Assert.Equal((5000L, 0L, (long?)5000), (d.Plan.PledgedMinor, d.Plan.UsedMinor, d.Plan.AskLeftMinor));
        d = await Expect(member.PostJsonAsync(url + "/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 3000)));
        var contribution = d.Activity.First().Id;
        Assert.Equal("deposit", d.Activity.First().Action);
        Assert.Equal((3000L, (long?)2000), (d.Plan.UsedMinor, d.Plan.AskLeftMinor));

        // Only the holder spends, only what is held, and only as a confirmed purchase from held money or a linked one.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(member.PostJsonAsync(url + "/spends", new PlanSpendRequest(Guid.NewGuid(), d.Version, 1000, Pooled: true))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(holder.PostJsonAsync(url + "/spends", new PlanSpendRequest(Guid.NewGuid(), d.Version, 1000))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(holder.PostJsonAsync(url + "/spends", new PlanSpendRequest(Guid.NewGuid(), d.Version, 3001, Pooled: true))));
        d = await Expect(holder.PostJsonAsync(url + "/spends", new PlanSpendRequest(Guid.NewGuid(), d.Version, 1000, Pooled: true)));

        // Refunds go only to contributors, up to their own net credit and what is still held.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(holder.PostJsonAsync(url + "/refunds", new PlanRefundRequest(Guid.NewGuid(), d.Version, d.MeId, 1))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(holder.PostJsonAsync(url + "/refunds", new PlanRefundRequest(Guid.NewGuid(), d.Version, payer, 2001))));
        d = await Expect(holder.PostJsonAsync(url + "/refunds", new PlanRefundRequest(Guid.NewGuid(), d.Version, payer, 500)));
        Assert.Equal(1500, d.Plan.UsedMinor);

        // Taking the contribution back would leave a refund and a purchase paid from nothing.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(member.PostJsonAsync(url + "/reversals", new PlanReversalRequest(Guid.NewGuid(), d.Version, contribution))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(holder.PostJsonAsync(url + "/withdrawals", new PlanWithdrawalRequest(Guid.NewGuid(), d.Version, 1))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(member.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(holder.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true))));

        d = await Expect(holder.PostJsonAsync(url + "/spends", new PlanSpendRequest(Guid.NewGuid(), d.Version, 1500, Pooled: true)));
        d = await Expect(holder.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true)));
        Assert.True(d.Plan.Closed);
        Assert.Equal(0, d.Plan.UsedMinor);
        Assert.Equal(HttpStatusCode.BadRequest, await Status(member.PostJsonAsync(url + "/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 1))));
        Assert.Equal(balances, await holder.GetStringAsync($"/groups/{g}/balances", Ct));
    }

    [Fact]
    public async Task Plan_routes_reach_only_their_own_plan_in_their_own_group()
    {
        var c = factory.NewUser("Owner");
        var stranger = factory.NewUser("Stranger");
        var g = (await c.CreateGroupAsync()).Id;
        var other = (await stranger.CreateGroupAsync()).Id;
        var theirs = await Expect(PostPlan(stranger, other, (await List(stranger, other)).Version, "pot", "Theirs", 10000), HttpStatusCode.Created);
        var v = (await List(c, g)).Version;
        Assert.Equal(HttpStatusCode.BadRequest, await Status(PostPlan(c, g, v, "pot", "Zero", 0)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(PostPlan(c, g, v, "pot", "No ask", ask: 0)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(PostPlan(c, g, v, "bill", "Asking bill", 1000, ask: 100)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync(Plans(g), new { id = Guid.NewGuid(), version = v, title = "No kind", targetMinor = 1000 })));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.GetAsync(Plans(g) + "?month=2026-13", Ct)));

        var a = await Expect(PostPlan(c, g, v, "pot", "A", 10000), HttpStatusCode.Created);
        var b = await Expect(PostPlan(c, g, a.Version, "pot", "B", 10000), HttpStatusCode.Created);
        var bill = await Expect(PostPlan(c, g, b.Version, "bill", "Bill", 5000, Today.AddDays(5)), HttpStatusCode.Created);
        var d = await Expect(c.PostJsonAsync($"{Plans(g)}/{a.Plan.Id}/contributions", new PlanContributionRequest(Guid.NewGuid(), bill.Version, 4000)));
        var entry = d.Activity.First().Id;

        // Another group's plan through my group, and my group from outside, both look missing.
        var foreign = $"{Plans(g)}/{theirs.Plan.Id}";
        Assert.Equal(HttpStatusCode.NotFound, await Status(c.GetAsync(foreign, Ct)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(c.PostJsonAsync(foreign + "/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 1))));
        Assert.Equal(HttpStatusCode.NotFound, await Status(c.PatchJsonAsync(foreign, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true))));
        Assert.Equal(HttpStatusCode.NotFound, await Status(stranger.GetAsync(Plans(g), Ct)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(stranger.GetAsync($"{Plans(g)}/{a.Plan.Id}", Ct)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(stranger.PostJsonAsync($"{Plans(g)}/{a.Plan.Id}/reversals", new PlanReversalRequest(Guid.NewGuid(), d.Version, entry))));

        // One plan's entry never reverses through another, and each operation keeps to its kinds.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync($"{Plans(g)}/{b.Plan.Id}/reversals", new PlanReversalRequest(Guid.NewGuid(), d.Version, entry))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync($"{Plans(g)}/{a.Plan.Id}/payments", new PlanPaymentRequest(Guid.NewGuid(), d.Version, 100))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync($"{Plans(g)}/{bill.Plan.Id}/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 100))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync($"{Plans(g)}/{b.Plan.Id}/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 10001))));

        var list = await List(c, g);
        Assert.Equal(d.Version, list.Version);
        Assert.Equal((4000L, 0L), (list.Plans.Single(p => p.Id == a.Plan.Id).UsedMinor, list.Plans.Single(p => p.Id == b.Plan.Id).UsedMinor));
        Assert.Equal(0, (await Expect(stranger.GetAsync($"{Plans(other)}/{theirs.Plan.Id}", Ct))).Plan.UsedMinor);
    }

    [Fact]
    public async Task Only_the_creator_changes_a_plan_and_stale_or_replayed_writes_conflict()
    {
        var c = factory.NewUser("Creator");
        var other = factory.NewUser("Flatmate");
        var g = (await c.CreateGroupAsync()).Id;
        await other.JoinAsync(c, g);
        var d = await Expect(PostPlan(c, g, (await List(c, g)).Version, "bill", "Internet", 60000, Today.AddDays(20)), HttpStatusCode.Created);
        var url = $"{Plans(g)}/{d.Plan.Id}";
        Assert.Equal(HttpStatusCode.BadRequest, await Status(other.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, "Mine"))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: false))));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, "Both", true))));
        d = await Expect(c.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, " Fibre ")));
        Assert.Equal("Fibre", d.Plan.Title);

        var pay = new PlanPaymentRequest(Guid.NewGuid(), d.Version, 20000);
        d = await Expect(c.PostJsonAsync(url + "/payments", pay));
        var first = d.Activity.First().Id;
        // A replayed operation ID conflicts even at the current version, as does any write on an old one.
        Assert.Equal(HttpStatusCode.Conflict, await Status(c.PostJsonAsync(url + "/payments", pay with { Version = d.Version })));
        Assert.Equal(HttpStatusCode.Conflict, await Status(other.PostJsonAsync(url + "/payments", pay with { Id = Guid.NewGuid() })));
        // The same idempotency key replays the answer without paying twice.
        var key = Guid.NewGuid().ToString();
        var once = new PlanPaymentRequest(Guid.NewGuid(), d.Version, 10000);
        d = await Expect(c.PostJsonAsync(url + "/payments", once, key));
        await Expect(c.PostJsonAsync(url + "/payments", once, key));
        var race = await Task.WhenAll(
            c.PostJsonAsync(url + "/payments", new PlanPaymentRequest(Guid.NewGuid(), d.Version, 1000)),
            other.PostJsonAsync(url + "/payments", new PlanPaymentRequest(Guid.NewGuid(), d.Version, 1000)));
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.OK);
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.Conflict);
        d = await Expect(c.GetAsync(url, Ct));
        Assert.Equal((31000L, (long?)29000), (d.Plan.UsedMinor, d.Plan.RemainingMinor));

        // Only whoever recorded a payment reverses it, which removes its purchase too.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(other.PostJsonAsync(url + "/reversals", new PlanReversalRequest(Guid.NewGuid(), d.Version, first))));
        d = await Expect(c.PostJsonAsync(url + "/reversals", new PlanReversalRequest(Guid.NewGuid(), d.Version, first)));
        Assert.Equal(11000, d.Plan.UsedMinor);
        Assert.Contains(d.Activity, e => e.Id == first && e.Reversed);

        Assert.Equal(HttpStatusCode.BadRequest, await Status(other.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true))));
        d = await Expect(c.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true)));
        Assert.True(d.Plan.Closed);
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync(url + "/payments", new PlanPaymentRequest(Guid.NewGuid(), d.Version, 1))));
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        Assert.Equal(2, await db.Expenses.CountAsync(e => e.GroupId == g && e.DeletedAt == null, Ct));
    }

    [Fact]
    public async Task Legacy_savings_and_collections_read_as_pots_and_keep_their_own_accounting()
    {
        var c = factory.NewUser("Keeper");
        var g = (await c.CreateGroupAsync()).Id;
        var month = new DateOnly(Today.Year, Today.Month, 1);
        await Legacy(c, g, "goal", x => x with { Title = "Holiday", AmountMinor = 500000 });
        await Legacy(c, g, "collection", x => x with { Title = "Rent", AmountMinor = 400000 });
        await Legacy(c, g, "budget", x => x with { Title = "Food", Category = "groceries", AmountMinor = 300000 });
        await Legacy(c, g, "budget", x => x with
        {
            Title = "Trip", Category = "transport", AmountMinor = 90000, BudgetPeriod = "until", BudgetEndsOn = month.AddMonths(2)
        });
        await Legacy(c, g, "bill", x => x with { Title = "Power", Category = "utilities", AmountMinor = 8000, Monthly = true, DueOn = Today.AddDays(40) });
        // The legacy route never makes a pot without a target.
        Assert.Equal(HttpStatusCode.BadRequest, (await LegacyPost(c, g, "collection", x => x with { Title = "Open" })).StatusCode);

        var list = await List(c, g);
        PlanResourceDto Plan(string title) => list.Plans.Single(x => x.Title == title);
        Assert.Equal(PlanResourceKind.Pot, Plan("Holiday").Kind);
        Assert.Equal(PotCustody.Members, Plan("Holiday").Custody);
        Assert.Equal(500000L, Plan("Holiday").TargetMinor);
        Assert.Equal(PlanResourceKind.Pot, Plan("Rent").Kind);
        Assert.Equal(PotCustody.Holder, Plan("Rent").Custody);
        Assert.Equal(list.MeId, Plan("Rent").HolderId);
        Assert.Equal(400000L, Plan("Rent").TargetMinor);
        Assert.Equal(PlanResourceKind.Budget, Plan("Food").Kind);
        Assert.Equal("monthly", Plan("Food").BudgetPeriod);
        Assert.Equal("until", Plan("Trip").BudgetPeriod);
        Assert.Equal(month.AddMonths(2), Plan("Trip").BudgetEndsOn);
        Assert.Equal(PlanResourceKind.Bill, Plan("Power").Kind);
        Assert.True(Plan("Power").Monthly);

        var holiday = $"{Plans(g)}/{Plan("Holiday").Id}";
        var rent = $"{Plans(g)}/{Plan("Rent").Id}";
        var d = await Expect(c.PostJsonAsync(holiday + "/contributions", new PlanContributionRequest(Guid.NewGuid(), list.Version, 200000)));
        Assert.Equal("contribute", d.Activity.First().Action);
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync(holiday + "/pledges", new PlanPledgeRequest(Guid.NewGuid(), d.Version, 500001))));
        d = await Expect(c.PostJsonAsync(holiday + "/pledges", new PlanPledgeRequest(Guid.NewGuid(), d.Version, 100000)));
        Assert.Equal((100000L, 200000L), (d.Plan.PledgedMinor, d.Plan.UsedMinor));
        d = await Expect(c.PostJsonAsync(holiday + "/withdrawals", new PlanWithdrawalRequest(Guid.NewGuid(), d.Version, 50000)));
        var withdrawal = d.Activity.First().Id;
        Assert.Equal(150000, d.Plan.UsedMinor);
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync(rent + "/withdrawals", new PlanWithdrawalRequest(Guid.NewGuid(), d.Version, 1))));
        d = await Expect(c.PostJsonAsync(rent + "/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 100000)));
        Assert.Equal("deposit", d.Activity.First().Action);
        Assert.Equal((100000L, (long?)300000), (d.Plan.UsedMinor, d.Plan.RemainingMinor));
        d = await Expect(c.PostJsonAsync(holiday + "/reversals", new PlanReversalRequest(Guid.NewGuid(), d.Version, withdrawal)));
        Assert.Equal(200000, d.Plan.UsedMinor);

        // The legacy route reads the same history, every entry under the action it was recorded with.
        var legacy = await (await c.GetAsync($"/groups/{g}/planning?month={ThisMonth}", Ct)).ReadAsync<PlanDto>();
        Assert.Equal(d.Version, legacy.Version);
        Assert.Equal("goal", legacy.Items.Single(i => i.Title == "Holiday").Kind);
        Assert.Equal(200000, legacy.Items.Single(i => i.Title == "Holiday").UsedMinor);
        Assert.Equal("collection", legacy.Items.Single(i => i.Title == "Rent").Kind);
        Assert.Contains(legacy.Activity, e => e.Id == withdrawal && e.Action == "withdraw" && e.Reversed);
    }

    [Fact]
    public async Task My_plans_list_only_current_groups_in_their_own_currency_and_what_needs_me()
    {
        var me = factory.NewUser("Me");
        var friend = factory.NewUser("Friend");
        var stranger = factory.NewUser("Stranger");
        var home = await NewGroup(me, "Home", "EUR");
        var trip = await NewGroup(friend, "Trip", "USD");
        var left = await NewGroup(friend, "Left", "EUR");
        await friend.JoinAsync(me, home);
        await me.JoinAsync(friend, trip);
        await me.JoinAsync(friend, left);
        var hidden = (await stranger.CreateGroupAsync()).Id;
        await Expect(PostPlan(stranger, hidden, (await List(stranger, hidden)).Version, "pot", "Hidden", ask: 100), HttpStatusCode.Created);

        foreach (var (title, due) in new[]
        {
            ("Soon", Today.AddDays(3)), ("Overdue", Today.AddDays(-10)), ("Later", Today.AddDays(30)),
            ("Claimed", Today.AddDays(30)), ("Paid", Today.AddDays(1))
        })
            await Expect(PostPlan(me, home, (await List(me, home)).Version, "bill", title, 1000, due), HttpStatusCode.Created);
        var bills = (await List(me, home)).Plans;
        await Legacy(me, home, "claim", x => x with { ItemId = bills.Single(b => b.Title == "Claimed").Id });
        var paid = bills.Single(b => b.Title == "Paid").Id;
        await Expect(me.PostJsonAsync($"{Plans(home)}/{paid}/payments", new PlanPaymentRequest(Guid.NewGuid(), (await List(me, home)).Version, 1000)));
        var gift = (await Expect(PostPlan(friend, trip, (await List(friend, trip)).Version, "pot", "Gift", ask: 5000), HttpStatusCode.Created)).Plan.Id;

        await Legacy(friend, left, "household");
        await Expect(PostPlan(friend, left, (await List(friend, left)).Version, "bill", "Left bill", 1000, Today), HttpStatusCode.Created);
        var removed = (await List(me, left)).MeId;
        await Legacy(friend, left, "remove", x => x with { MemberId = removed });
        Assert.Equal(HttpStatusCode.NotFound, (await me.GetAsync(Plans(left), Ct)).StatusCode);

        static bool Needs(MyPlanDto[] feed, string title) => feed.Single(f => f.Plan.Title == title).NeedsYou;
        var mine = await Mine(me);
        Assert.DoesNotContain(mine, f => f.GroupId == hidden || f.GroupId == left);
        Assert.DoesNotContain(mine, f => f.Plan.Title == "Paid");
        Assert.True(mine[0].NeedsYou);
        // Each plan in its own group's currency; nothing is added up across them.
        Assert.All(mine, f => Assert.Equal(f.GroupId == home ? ("Home", "EUR") : ("Trip", "USD"), (f.GroupName, f.Currency)));
        Assert.All(mine, f => Assert.Equal("casual", f.GroupKind));
        Assert.True(Needs(mine, "Soon"));
        Assert.True(Needs(mine, "Overdue"));
        Assert.False(Needs(mine, "Later"));
        Assert.True(Needs(mine, "Claimed"));
        Assert.True(Needs(mine, "Gift"));

        // A pledge is a promise, not money: only contributions meet the ask.
        var url = $"{Plans(trip)}/{gift}";
        await Expect(me.PostJsonAsync(url + "/pledges", new PlanPledgeRequest(Guid.NewGuid(), (await List(me, trip)).Version, 5000)));
        Assert.True(Needs(await Mine(me), "Gift"));
        await Expect(me.PostJsonAsync(url + "/contributions", new PlanContributionRequest(Guid.NewGuid(), (await List(me, trip)).Version, 3000)));
        Assert.True(Needs(await Mine(me), "Gift"));
        await Expect(me.PostJsonAsync(url + "/contributions", new PlanContributionRequest(Guid.NewGuid(), (await List(me, trip)).Version, 2000)));
        Assert.False(Needs(await Mine(me), "Gift"));

        var theirs = await Mine(friend);
        Assert.True(Needs(theirs, "Gift"));
        Assert.False(Needs(theirs, "Claimed"));
        Assert.Contains(theirs, f => f.GroupId == left && f.Plan.Title == "Left bill");
        Assert.DoesNotContain(theirs, f => f.GroupId == hidden);
    }

    [Fact]
    public async Task A_former_members_pledge_stops_counting_while_their_money_and_history_stay()
    {
        var holder = factory.NewUser("Holder");
        var leaver = factory.NewUser("Leaver");
        var g = (await holder.CreateGroupAsync()).Id;
        await leaver.JoinAsync(holder, g);
        var d = await Expect(PostPlan(holder, g, (await List(holder, g)).Version, "pot", "Gift", 10000), HttpStatusCode.Created);
        var url = $"{Plans(g)}/{d.Plan.Id}";
        d = await Expect(holder.PostJsonAsync(url + "/pledges", new PlanPledgeRequest(Guid.NewGuid(), d.Version, 2000)));
        d = await Expect(leaver.PostJsonAsync(url + "/pledges", new PlanPledgeRequest(Guid.NewGuid(), d.Version, 3000)));
        d = await Expect(leaver.PostJsonAsync(url + "/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 1500)));
        var removed = d.MeId;
        Assert.Equal((5000L, 1500L), (d.Plan.PledgedMinor, d.Plan.UsedMinor));

        await Legacy(holder, g, "household");
        // The pot still holds what they put in, so they stay until it is refunded or, as here, spent.
        Assert.Equal(HttpStatusCode.BadRequest, (await LegacyPost(holder, g, "remove", x => x with { MemberId = removed })).StatusCode);
        await Expect(holder.PostJsonAsync(url + "/spends", new PlanSpendRequest(Guid.NewGuid(), (await List(holder, g)).Version, 1500, Pooled: true)));
        await Legacy(holder, g, "remove", x => x with { MemberId = removed });

        // Their promise no longer counts anywhere the pot is read; what they put in still does, and the history keeps both.
        var after = await Expect(holder.GetAsync(url, Ct));
        Assert.Equal((2000L, 0L, (long?)8500), (after.Plan.PledgedMinor, after.Plan.UsedMinor, after.Plan.RemainingMinor));
        Assert.Contains(after.Activity, e => e.Action == "pledge" && e.ActorId == removed && !e.Reversed);
        Assert.Contains(after.Activity, e => e.Action == "deposit" && e.ActorId == removed && e.AmountMinor == 1500);
        Assert.Equal(2000L, (await List(holder, g)).Plans.Single(p => p.Id == d.Plan.Id).PledgedMinor);
        Assert.Equal(2000L, (await Mine(holder)).Single(p => p.Plan.Id == d.Plan.Id).Plan.PledgedMinor);
    }

    [Fact]
    public async Task A_monthly_budget_from_an_earlier_month_reads_everywhere_with_this_months_spending_alone()
    {
        var c = factory.NewUser("Budgeter");
        var g = (await c.CreateGroupAsync()).Id;
        var month = new DateOnly(Today.Year, Today.Month, 1);
        var last = month.AddMonths(-1).ToString("yyyy-MM", CultureInfo.InvariantCulture);
        var created = await Expect(c.PostJsonAsync(Plans(g), new
        {
            id = Guid.NewGuid(), version = (await List(c, g)).Version, kind = "budget", title = "Food", category = "groceries",
            targetMinor = 50000L, month = last
        }), HttpStatusCode.Created);
        var (budget, me) = (created.Plan.Id, created.MeId);
        await c.SpendAsync(g, 7000, me, [me], "Last month", month.AddDays(-1), category: "groceries");
        await c.SpendAsync(g, 3000, me, [me], "This month", month, category: "groceries");

        var mine = Assert.Single(await Mine(c), p => p.Plan.Id == budget);
        Assert.Equal((3000L, (long?)47000, false, "monthly"), (mine.Plan.UsedMinor, mine.Plan.RemainingMinor, mine.NeedsYou, mine.Plan.BudgetPeriod));
        Assert.Equal(3000L, (await List(c, g)).Plans.Single(p => p.Id == budget).UsedMinor);
        var detail = await Expect(c.GetAsync($"{Plans(g)}/{budget}", Ct));
        Assert.Equal((ThisMonth, 3000L), (detail.Month, detail.Plan.UsedMinor));
        Assert.Equal(7000L, (await Expect(c.GetAsync($"{Plans(g)}/{budget}?month={last}", Ct))).Plan.UsedMinor);
    }
}
