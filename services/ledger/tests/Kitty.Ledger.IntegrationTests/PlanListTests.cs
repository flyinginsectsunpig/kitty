using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Kitty.Ledger.IntegrationTests;

[Collection(ApiCollection.Name)]
public class PlanListTests(LedgerApiFactory factory)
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

    private static async Task<PlanResourceDetailDto> NewList(HttpClient c, Guid g, string title) =>
        await Expect(c.PostJsonAsync(Plans(g), new
        {
            id = Guid.NewGuid(), version = (await List(c, g)).Version, kind = "list", title, category = "groceries"
        }), HttpStatusCode.Created);

    private static Task<HttpResponseMessage> Add(HttpClient c, Guid g, PlanResourceDetailDto d, string text, int? quantity = null,
        long? price = null) =>
        c.PostJsonAsync($"{Plans(g)}/{d.Plan.Id}/items", new AddListItemRequest(Guid.NewGuid(), d.Version, text, quantity, price));

    private static Task<HttpResponseMessage> Tick(HttpClient c, Guid g, Guid list, Guid item, int version, bool? ticked = true) =>
        c.PatchJsonAsync($"{Plans(g)}/{list}/items/{item}", new SetListItemRequest(Guid.NewGuid(), version, ticked));

    private static Task<HttpResponseMessage> Order(HttpClient c, Guid g, Guid list, int version, params Guid[] ids) =>
        c.PutJsonAsync($"{Plans(g)}/{list}/items/order", new ReorderListItemsRequest(Guid.NewGuid(), version, ids));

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
    public async Task A_list_keeps_ordered_items_under_its_managers_rules_and_never_touches_money()
    {
        var owner = factory.NewUser("Owner");
        var member = factory.NewUser("Member");
        var g = (await owner.CreateGroupAsync()).Id;
        await member.JoinAsync(owner, g);
        var balances = await owner.GetStringAsync($"/groups/{g}/balances", Ct);
        var v = (await List(owner, g)).Version;
        // A list holds no money and keeps no dates.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner.PostJsonAsync(Plans(g), new { id = Guid.NewGuid(), version = v, kind = "list", title = "Priced", targetMinor = 1000 })));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner.PostJsonAsync(Plans(g), new { id = Guid.NewGuid(), version = v, kind = "list", title = "Dated", dueOn = Today })));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner.PostJsonAsync(Plans(g), new { id = Guid.NewGuid(), version = v, kind = "list", title = "Asking", askPerMemberMinor = 100 })));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner.PostJsonAsync(Plans(g), new { id = Guid.NewGuid(), version = v, kind = "list", title = " " })));

        var d = await NewList(owner, g, "Groceries");
        Assert.Equal(PlanResourceKind.List, d.Plan.Kind);
        Assert.Equal(("Groceries", (long?)null, (long?)null, 0L, false), (d.Plan.Title, d.Plan.TargetMinor, d.Plan.RemainingMinor, d.Plan.UsedMinor, d.Plan.Closed));
        Assert.Null(d.Plan.Custody);
        Assert.Equal(0, d.Plan.ItemCount);
        Assert.Equal(0, d.Plan.ItemsLeft);
        Assert.Empty(d.Items!);
        var url = $"{Plans(g)}/{d.Plan.Id}";

        d = await Expect(Add(member, g, d, " Milk ", 2, 150));
        var milk = d.Items!.Single();
        Assert.Equal(("Milk", (int?)2, (long?)150, d.MeId, 0, false), (milk.Text, milk.Quantity, milk.EstimatedPriceMinor, milk.AddedById, milk.Position, milk.Ticked));
        d = await Expect(Add(owner, g, d, "Bread", price: 300));
        d = await Expect(Add(owner, g, d, "Eggs"));
        Assert.Equal(new[] { "Milk", "Bread", "Eggs" }, d.Items!.Select(i => i.Text));
        Assert.Equal(new[] { 0, 1, 2 }, d.Items!.Select(i => i.Position));
        var (bread, eggs) = (d.Items![1].Id, d.Items![2].Id);
        foreach (var (text, quantity, price) in new (string, int?, long?)[]
        {
            ("", null, null), (" ", null, null), (new string('x', 121), null, null), ("Zero", 0, null), ("Owed", null, -1)
        })
            Assert.Equal(HttpStatusCode.BadRequest, await Status(Add(owner, g, d, text, quantity, price)));

        // A new order names every item once.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Order(owner, g, d.Plan.Id, d.Version, eggs, milk.Id)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Order(owner, g, d.Plan.Id, d.Version, eggs, milk.Id, milk.Id)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Order(owner, g, d.Plan.Id, d.Version, eggs, milk.Id, bread, Guid.NewGuid())));
        d = await Expect(Order(member, g, d.Plan.Id, d.Version, eggs, milk.Id, bread));
        Assert.Equal(new[] { eggs, milk.Id, bread }, d.Items!.Select(i => i.Id));
        Assert.Equal(new[] { 0, 1, 2 }, d.Items!.Select(i => i.Position));

        d = await Expect(Tick(member, g, d.Plan.Id, milk.Id, d.Version));
        Assert.True(d.Items!.Single(i => i.Id == milk.Id).Ticked);
        Assert.Equal(3, d.Plan.ItemCount);
        Assert.Equal(2, d.Plan.ItemsLeft);
        Assert.Equal((Guid?)milk.Id, d.Activity.First().ListItemId);
        Assert.Equal(new[] { "tick_item", "reorder_items", "add_item", "add_item", "add_item", "list" }, d.Activity.Select(e => e.Action));

        // No money operation applies to a list.
        var entry = d.Activity.First().Id;
        foreach (var (path, body) in new (string, object)[]
        {
            ("/contributions", new PlanContributionRequest(Guid.NewGuid(), d.Version, 100)),
            ("/pledges", new PlanPledgeRequest(Guid.NewGuid(), d.Version, 100)),
            ("/payments", new PlanPaymentRequest(Guid.NewGuid(), d.Version, 100)),
            ("/spends", new PlanSpendRequest(Guid.NewGuid(), d.Version, 100, Pooled: true)),
            ("/refunds", new PlanRefundRequest(Guid.NewGuid(), d.Version, d.MeId, 100)),
            ("/withdrawals", new PlanWithdrawalRequest(Guid.NewGuid(), d.Version, 100)),
            ("/reversals", new PlanReversalRequest(Guid.NewGuid(), d.Version, entry))
        })
            Assert.Equal(HttpStatusCode.BadRequest, await Status(owner.PostJsonAsync(url + path, body)));

        // Only its creator or a coordinator renames or closes it; closing keeps its items and stops changes.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(member.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, "Mine"))));
        d = await Expect(owner.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, " Weekly shop ")));
        Assert.Equal("Weekly shop", d.Plan.Title);
        Assert.Equal(HttpStatusCode.BadRequest, await Status(member.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true))));
        d = await Expect(owner.PatchJsonAsync(url, new UpdatePlanRequest(Guid.NewGuid(), d.Version, Closed: true)));
        Assert.True(d.Plan.Closed);
        Assert.Equal(3, d.Items!.Length);
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Add(member, g, d, "Late")));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Tick(member, g, d.Plan.Id, milk.Id, d.Version, false)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Order(owner, g, d.Plan.Id, d.Version, milk.Id, eggs, bread)));

        Assert.Equal(balances, await owner.GetStringAsync($"/groups/{g}/balances", Ct));
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        Assert.False(await db.Expenses.AnyAsync(e => e.GroupId == g, Ct));
    }

    [Fact]
    public async Task Ticks_set_a_state_and_stale_or_replayed_writes_conflict()
    {
        var c = factory.NewUser("Shopper");
        var other = factory.NewUser("Flatmate");
        var g = (await c.CreateGroupAsync()).Id;
        await other.JoinAsync(c, g);
        var d = await NewList(c, g, "Shop");
        d = await Expect(Add(c, g, d, "Milk"));
        var list = d.Plan.Id;
        var milk = d.Items!.Single().Id;
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Tick(c, g, list, milk, d.Version, null)));

        // The state it should end in, never a toggle: sending it again, from anyone, leaves it there.
        d = await Expect(Tick(c, g, list, milk, d.Version));
        d = await Expect(Tick(other, g, list, milk, d.Version));
        Assert.True(d.Items!.Single().Ticked);
        Assert.Equal(0, d.Plan.ItemsLeft);
        d = await Expect(Tick(c, g, list, milk, d.Version, false));
        d = await Expect(Tick(other, g, list, milk, d.Version, false));
        Assert.False(d.Items!.Single().Ticked);
        Assert.Equal(1, d.Plan.ItemsLeft);
        Assert.Equal(new[] { "untick_item", "untick_item", "tick_item", "tick_item" }, d.Activity.Take(4).Select(e => e.Action));

        // A write on an old version conflicts, as does a replayed operation ID on the current one.
        Assert.Equal(HttpStatusCode.Conflict, await Status(Tick(other, g, list, milk, d.Version - 1)));
        Assert.Equal(HttpStatusCode.Conflict, await Status(Add(other, g, d with { Version = d.Version - 1 }, "Bread")));
        var tick = new SetListItemRequest(Guid.NewGuid(), d.Version, true);
        d = await Expect(c.PatchJsonAsync($"{Plans(g)}/{list}/items/{milk}", tick));
        var replay = await c.PatchJsonAsync($"{Plans(g)}/{list}/items/{milk}", tick with { Version = d.Version });
        Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
        Assert.Equal("plan_changed", await replay.ReadCodeAsync());
        Assert.True(d.Items!.Single().Ticked);

        // The same idempotency key replays the answer without adding the item twice.
        var key = Guid.NewGuid().ToString();
        var once = new AddListItemRequest(Guid.NewGuid(), d.Version, "Bread");
        var first = await Expect(c.PostJsonAsync($"{Plans(g)}/{list}/items", once, key));
        var again = await Expect(c.PostJsonAsync($"{Plans(g)}/{list}/items", once, key));
        Assert.Equal(first.Version, again.Version);
        d = await Expect(c.GetAsync($"{Plans(g)}/{list}", Ct));
        Assert.Equal(first.Version, d.Version);
        Assert.Equal(2, d.Items!.Length);

        var race = await Task.WhenAll(Tick(c, g, list, milk, d.Version, false), Tick(other, g, list, milk, d.Version, true));
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.OK);
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.Conflict);
        d = await Expect(c.GetAsync($"{Plans(g)}/{list}", Ct));
        // Whoever won set the state; the loser changed nothing.
        Assert.Equal(race[1].IsSuccessStatusCode, d.Items!.Single(i => i.Id == milk).Ticked);
    }

    [Fact]
    public async Task List_routes_reach_only_their_own_items_in_their_own_group_for_current_members()
    {
        var c = factory.NewUser("Owner");
        var friend = factory.NewUser("Friend");
        var stranger = factory.NewUser("Stranger");
        var g = (await c.CreateGroupAsync()).Id;
        await friend.JoinAsync(c, g);
        var other = (await stranger.CreateGroupAsync()).Id;
        var theirs = await Expect(Add(stranger, other, await NewList(stranger, other, "Theirs"), "Their milk"));
        var theirItem = theirs.Items!.Single().Id;

        var a = await NewList(c, g, "A");
        var b = await NewList(c, g, "B");
        var d = await Expect(Add(c, g, a with { Version = b.Version }, "A item"));
        var aItem = d.Items!.Single().Id;
        d = await Expect(Add(friend, g, b with { Version = d.Version }, "B item"));
        var bItem = d.Items!.Single().Id;
        var removed = d.MeId;

        // One list's item never changes through another list, nor another group's item through mine.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Tick(c, g, b.Plan.Id, aItem, d.Version)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Order(c, g, b.Plan.Id, d.Version, aItem)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Order(c, g, b.Plan.Id, d.Version, bItem, aItem)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Tick(c, g, a.Plan.Id, theirItem, d.Version)));

        // Another group's list through mine, and my group from outside, both look missing.
        var foreign = $"{Plans(g)}/{theirs.Plan.Id}";
        Assert.Equal(HttpStatusCode.NotFound, await Status(c.GetAsync(foreign, Ct)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(c.PostJsonAsync(foreign + "/items", new AddListItemRequest(Guid.NewGuid(), d.Version, "Sneaky"))));
        Assert.Equal(HttpStatusCode.NotFound, await Status(Tick(c, g, theirs.Plan.Id, theirItem, d.Version)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(stranger.GetAsync($"{Plans(g)}/{a.Plan.Id}", Ct)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(Tick(stranger, g, a.Plan.Id, aItem, d.Version)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(Order(stranger, other, a.Plan.Id, theirs.Version, aItem)));

        // Only a list has items.
        var bill = await Expect(c.PostJsonAsync(Plans(g), new
        {
            id = Guid.NewGuid(), version = d.Version, kind = "bill", title = "Power", category = "utilities", targetMinor = 5000,
            dueOn = Today.AddDays(5)
        }), HttpStatusCode.Created);
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Add(c, g, bill, "Bulb")));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Tick(c, g, bill.Plan.Id, aItem, bill.Version)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Order(c, g, bill.Plan.Id, bill.Version)));

        // Once removed, a member changes nothing, and what they added stays on the list as theirs.
        await Legacy(c, g, "household");
        await Legacy(c, g, "remove", x => x with { MemberId = removed });
        var v = (await List(c, g)).Version;
        Assert.Equal(HttpStatusCode.NotFound, await Status(Tick(friend, g, b.Plan.Id, bItem, v)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(Add(friend, g, b with { Version = v }, "Late")));
        var kept = (await Expect(c.GetAsync($"{Plans(g)}/{b.Plan.Id}", Ct))).Items!.Single();
        Assert.Equal((bItem, removed, false), (kept.Id, kept.AddedById, kept.Ticked));

        var untouched = await Expect(stranger.GetAsync($"{Plans(other)}/{theirs.Plan.Id}", Ct));
        Assert.Equal((theirs.Version, "Their milk", false), (untouched.Version, untouched.Items!.Single().Text, untouched.Items!.Single().Ticked));
    }

    [Fact]
    public async Task Legacy_planning_never_shows_a_list_or_its_activity_and_cannot_change_one()
    {
        var c = factory.NewUser("Planner");
        var g = (await c.CreateGroupAsync()).Id;
        await Legacy(c, g, "bill", x => x with { Title = "Power", Category = "utilities", AmountMinor = 8000, DueOn = Today.AddDays(3) });
        var d = await NewList(c, g, "Shop");
        d = await Expect(Add(c, g, d, "Milk", price: 250));
        d = await Expect(Tick(c, g, d.Plan.Id, d.Items!.Single().Id, d.Version));

        var legacy = await (await c.GetAsync($"/groups/{g}/planning?month={ThisMonth}", Ct)).ReadAsync<PlanDto>();
        Assert.Equal(d.Version, legacy.Version);
        Assert.Equal("Power", Assert.Single(legacy.Items).Title);
        Assert.DoesNotContain(legacy.Activity, e => e.ItemId == d.Plan.Id);
        Assert.All(legacy.Activity, e => Assert.Null(e.ListItemId));

        // Old clients can neither create a list nor reach one through /planning.
        Assert.Equal(HttpStatusCode.BadRequest, (await LegacyPost(c, g, "list", x => x with { Title = "Sneaky" })).StatusCode);
        foreach (var action in new[] { "rename", "cancel", "pay", "claim", "add_item" })
            Assert.Equal(HttpStatusCode.BadRequest,
                (await LegacyPost(c, g, action, x => x with { ItemId = d.Plan.Id, Title = "Renamed", AmountMinor = 100 })).StatusCode);

        var typed = await List(c, g);
        Assert.Equal(d.Version, typed.Version);
        var list = Assert.Single(typed.Plans, p => p.Kind == PlanResourceKind.List);
        Assert.Equal(("Shop", false, (int?)1, (int?)0), (list.Title, list.Closed, list.ItemCount, list.ItemsLeft));
        Assert.Contains(typed.Plans, p => p.Kind == PlanResourceKind.Bill && p.Title == "Power");
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        Assert.False(await db.Expenses.AnyAsync(e => e.GroupId == g, Ct));
    }

    [Fact]
    public async Task My_plans_flag_open_lists_with_items_left_in_every_group()
    {
        var me = factory.NewUser("Me");
        var friend = factory.NewUser("Friend");
        var stranger = factory.NewUser("Stranger");
        var home = await NewGroup(me, "Home", "EUR");
        var trip = await NewGroup(friend, "Trip", "USD");
        await me.JoinAsync(friend, trip);
        var hidden = (await stranger.CreateGroupAsync()).Id;
        await Expect(Add(stranger, hidden, await NewList(stranger, hidden, "Hidden"), "Secret"));

        var shop = await Expect(Add(me, home, await NewList(me, home, "Shop"), "Milk"));
        var done = await Expect(Add(me, home, await NewList(me, home, "Done"), "Bread"));
        await Expect(Tick(me, home, done.Plan.Id, done.Items!.Single().Id, done.Version));
        var closed = await Expect(Add(me, home, await NewList(me, home, "Closed"), "Eggs"));
        await Expect(me.PatchJsonAsync($"{Plans(home)}/{closed.Plan.Id}", new UpdatePlanRequest(Guid.NewGuid(), closed.Version, Closed: true)));
        var packing = await NewList(friend, trip, "Packing");

        static bool Needs(MyPlanDto[] feed, string title) => feed.Single(f => f.Plan.Title == title).NeedsYou;
        var mine = await Mine(me);
        Assert.DoesNotContain(mine, f => f.GroupId == hidden || f.Plan.Title == "Closed");
        Assert.All(mine, f => Assert.Equal(PlanResourceKind.List, f.Plan.Kind));
        // Each list in its own group's currency.
        Assert.All(mine, f => Assert.Equal(f.GroupId == home ? ("Home", "EUR") : ("Trip", "USD"), (f.GroupName, f.Currency)));
        Assert.True(mine[0].NeedsYou);
        Assert.True(Needs(mine, "Shop"));
        Assert.False(Needs(mine, "Done"));
        Assert.False(Needs(mine, "Packing"));
        var theirs = await Mine(friend);
        Assert.False(Needs(theirs, "Packing"));
        Assert.DoesNotContain(theirs, f => f.GroupId == home || f.GroupId == hidden);

        // An item left to get flags the list for everyone in its group; ticking the last one clears it.
        var p = await Expect(Add(friend, trip, packing, "Passport"));
        Assert.True(Needs(await Mine(me), "Packing"));
        Assert.True(Needs(await Mine(friend), "Packing"));
        await Expect(Tick(me, trip, p.Plan.Id, p.Items!.Single().Id, p.Version));
        Assert.False(Needs(await Mine(friend), "Packing"));
        await Expect(Tick(me, home, shop.Plan.Id, shop.Items!.Single().Id, (await List(me, home)).Version));
        Assert.DoesNotContain(await Mine(me), f => f.NeedsYou);
    }

    [Fact]
    public async Task Lists_persist_in_their_own_table_under_the_migration_after_plan_fields()
    {
        var c = factory.NewUser("Keeper");
        var g = (await c.CreateGroupAsync()).Id;
        var d = await Expect(Add(c, g, await NewList(c, g, "Hardware"), "Screws", 3, 499));
        d = await Expect(Tick(c, g, d.Plan.Id, d.Items!.Single().Id, d.Version));
        var item = d.Items!.Single().Id;

        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
            var migrations = db.Database.GetMigrations().ToList();
            Assert.Contains("20261218130000_PlanFields", migrations);
            Assert.Equal(migrations.IndexOf("20261218130000_PlanFields") + 1, migrations.IndexOf("20261220180000_PlanLists"));
            // The hand-written snapshot carries the model exactly.
            Assert.False(db.Database.HasPendingModelChanges());
            var row = await db.PlanListItems.AsNoTracking().SingleAsync(i => i.Id == item, Ct);
            Assert.Equal((g, d.Plan.Id, "Screws", (int?)3, (long?)499, d.MeId, 0, true),
                (row.GroupId, row.PlanId, row.Text, row.Quantity, row.EstimatedPriceMinor, row.AddedById, row.Position, row.Ticked));
            var record = await db.PlanRecords.AsNoTracking().SingleAsync(r => r.Id == d.Plan.Id, Ct);
            Assert.Equal(("list", 0L, (long?)null), (record.Kind, record.AmountMinor, record.AskPerMemberMinor));
            Assert.Equal(new[] { "list", "add_item", "tick_item" },
                await db.PlanEntries.Where(e => e.ItemId == d.Plan.Id).OrderBy(e => e.Sequence).Select(e => e.Action).ToListAsync(Ct));
            Assert.Equal((Guid?)item, (await db.PlanEntries.SingleAsync(e => e.ItemId == d.Plan.Id && e.Action == "tick_item", Ct)).ListItemId);
        }

        // The database refuses what the writer would: a negative price, or money on a list.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
            db.PlanListItems.Add(new PlanListItem
            {
                Id = Guid.NewGuid(), GroupId = g, PlanId = d.Plan.Id, Text = "Refund", EstimatedPriceMinor = -1, AddedById = d.MeId, Position = 1
            });
            var ex = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync(Ct));
            Assert.Equal(PostgresErrorCodes.CheckViolation, Assert.IsType<PostgresException>(ex.InnerException).SqlState);
        }
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
            var ex = await Assert.ThrowsAnyAsync<Exception>(() =>
                db.PlanRecords.Where(r => r.Id == d.Plan.Id).ExecuteUpdateAsync(u => u.SetProperty(r => r.AmountMinor, 100L), Ct));
            Assert.Equal(PostgresErrorCodes.CheckViolation, Assert.IsType<PostgresException>(ex as PostgresException ?? ex.InnerException).SqlState);
        }
        Assert.Equal(1, (await Expect(c.GetAsync($"{Plans(g)}/{d.Plan.Id}", Ct))).Plan.ItemCount);
    }
}
