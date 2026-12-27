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
public class ShoppingTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    // The ledger's planning day runs at UTC+2.
    private static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow.AddHours(2));
    private static DateOnly MonthStart => new(Today.Year, Today.Month, 1);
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

    private static Task<PlanResourceDetailDto> Get(HttpClient c, Guid g, Guid plan) => Expect(c.GetAsync($"{Plans(g)}/{plan}", Ct));

    private static async Task<PlanResourceDetailDto> NewPlan(HttpClient c, Guid g, Func<int, object> body) =>
        await Expect(c.PostJsonAsync(Plans(g), body((await List(c, g)).Version)), HttpStatusCode.Created);

    private static Task<PlanResourceDetailDto> NewList(HttpClient c, Guid g, string title) =>
        NewPlan(c, g, version => new { id = Guid.NewGuid(), version, kind = "list", title, category = "groceries" });

    private static Task<PlanResourceDetailDto> NewBudget(HttpClient c, Guid g, string category, string? month = null) =>
        NewPlan(c, g, version => new { id = Guid.NewGuid(), version, kind = "budget", title = "Food", category, targetMinor = 10000L, month });

    private static Task<PlanResourceDetailDto> NewBill(HttpClient c, Guid g) =>
        NewPlan(c, g, version => new
        {
            id = Guid.NewGuid(), version, kind = "bill", title = "Power", category = "utilities", targetMinor = 9000L, dueOn = Today.AddDays(5)
        });

    private static Task<PlanResourceDetailDto> NewPot(HttpClient c, Guid g) =>
        NewPlan(c, g, version => new { id = Guid.NewGuid(), version, kind = "pot", title = "Kitty", category = "groceries" });

    private static async Task<PlanResourceDetailDto> Contribute(HttpClient c, Guid g, Guid pot, long amount) =>
        await Expect(c.PostJsonAsync($"{Plans(g)}/{pot}/contributions",
            new PlanContributionRequest(Guid.NewGuid(), (await List(c, g)).Version, amount)));

    private static Task<HttpResponseMessage> Add(HttpClient c, Guid g, PlanResourceDetailDto d, string text, int? quantity = null,
        long? price = null) =>
        c.PostJsonAsync($"{Plans(g)}/{d.Plan.Id}/items", new AddListItemRequest(Guid.NewGuid(), d.Version, text, quantity, price));

    private static Task<HttpResponseMessage> Tick(HttpClient c, Guid g, Guid list, Guid item, int version) =>
        c.PatchJsonAsync($"{Plans(g)}/{list}/items/{item}", new SetListItemRequest(Guid.NewGuid(), version, true));

    /// <summary>Four items, some with estimates; the first and third are ticked, the second and fourth left.</summary>
    private static async Task<(PlanResourceDetailDto D, Guid[] Ticked, Guid[] Left)> Shop(HttpClient c, Guid g)
    {
        var d = await NewList(c, g, "Weekly shop");
        foreach (var (text, quantity, price) in new (string, int?, long?)[]
        {
            ("Milk", 2, 150), ("Bread", null, 300), ("Eggs", 12, null), ("Apples", null, 400)
        })
            d = await Expect(Add(c, g, d, text, quantity, price));
        var items = d.Items!;
        d = await Expect(Tick(c, g, d.Plan.Id, items[0].Id, d.Version));
        d = await Expect(Tick(c, g, d.Plan.Id, items[2].Id, d.Version));
        return (d, new[] { items[0].Id, items[2].Id }, new[] { items[1].Id, items[3].Id });
    }

    private static Task<HttpResponseMessage> Checkout(HttpClient c, Guid g, Guid list, int version, string? mode, long amount,
        Guid[]? ticked, Dictionary<Guid, long>? weights = null, Guid? budget = null, Guid? pot = null, DateOnly? date = null,
        Guid? id = null, string? key = null) =>
        c.PostJsonAsync($"{Plans(g)}/{list}/checkout", new
        {
            id = id ?? Guid.NewGuid(), version, mode, amountMinor = amount, date = date ?? Today, tickedIds = ticked, weights,
            budgetId = budget, potId = pot
        }, key);

    private async Task<T> Read<T>(Func<LedgerDbContext, Task<T>> read)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await read(scope.ServiceProvider.GetRequiredService<LedgerDbContext>());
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
    public async Task A_split_shop_records_one_expense_for_the_confirmed_total_and_keeps_unticked_items_in_order()
    {
        var c = factory.NewUser("Shopper");
        var friend = factory.NewUser("Friend");
        var g = (await c.CreateGroupAsync()).Id;
        await friend.JoinAsync(c, g);
        var food = await NewBudget(c, g, "groceries");
        var (d, ticked, left) = await Shop(c, g);
        var (me, them) = (d.MeId, (await List(friend, g)).MeId);

        // The receipt total the shopper confirms, never the estimates added up.
        var done = await Expect(Checkout(c, g, d.Plan.Id, d.Version, "split", 1234, ticked, new Dictionary<Guid, long> { [me] = 1, [them] = 1 }));
        Assert.Equal(d.Version + 1, done.Version);
        Assert.Equal(left, done.Items!.Select(i => i.Id));
        Assert.Equal(new[] { 1, 3 }, done.Items!.Select(i => i.Position));
        Assert.All(done.Items!, i => Assert.False(i.Ticked));
        Assert.Equal(2, done.Plan.ItemCount);
        Assert.Equal(2, done.Plan.ItemsLeft);
        Assert.Equal(0L, done.Plan.UsedMinor);

        var expense = Assert.Single(await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g && e.DeletedAt == null).ToListAsync(Ct)));
        var shop = done.Activity.First();
        Assert.Equal(("checkout", me, 1234L, Today, (Guid?)expense.Id), (shop.Action, shop.ActorId, shop.AmountMinor, shop.Date, shop.SourceId));
        Assert.Equal((1234L, done.Currency, "Weekly shop", "groceries", Today, (Guid?)null),
            (expense.AmountMinor, expense.Currency.Trim(), expense.Description, expense.Category, expense.OccurredOn, expense.PlanId));
        var payer = Assert.Single(expense.Payers);
        Assert.Equal((me, 1234L), (payer.MemberId, payer.AmountMinor));
        // Each owes their confirmed weight of it.
        Assert.Equal(new[] { me, them }.Order(), expense.Shares.Select(s => s.MemberId).Order());
        Assert.All(expense.Shares, s => Assert.Equal(617L, s.AmountMinor));
        // Untagged, it counts once toward the month's budget for the list's category.
        Assert.Equal(1234L, (await Get(c, g, food.Plan.Id)).Plan.UsedMinor);

        // Nothing is ticked now, so there is nothing to check out.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(c, g, d.Plan.Id, done.Version, "split", 100, left,
            new Dictionary<Guid, long> { [me] = 1 })));
    }

    [Fact]
    public async Task A_household_shop_is_the_shoppers_own_and_a_tagged_budget_counts_it_once()
    {
        var c = factory.NewUser("Coordinator");
        var flatmate = factory.NewUser("Flatmate");
        var g = (await c.CreateGroupAsync()).Id;
        await flatmate.JoinAsync(c, g);
        var (d, ticked, _) = await Shop(c, g);
        var them = (await List(flatmate, g)).MeId;
        // Only a household records a shop as the shopper's own, and never with a split.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(c, g, d.Plan.Id, d.Version, "household", 2500, ticked)));
        await Legacy(c, g, "household");
        var food = await NewBudget(c, g, "groceries");
        var v = (await List(c, g)).Version;
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(flatmate, g, d.Plan.Id, v, "household", 2500, ticked,
            new Dictionary<Guid, long> { [them] = 1 })));

        var done = await Expect(Checkout(flatmate, g, d.Plan.Id, v, "household", 2500, ticked, budget: food.Plan.Id));
        Assert.Equal(2, done.Plan.ItemsLeft);
        var expense = Assert.Single(await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g && e.DeletedAt == null).ToListAsync(Ct)));
        Assert.Equal((Guid?)expense.Id, done.Activity.First().SourceId);
        Assert.Equal(((Guid?)food.Plan.Id, "groceries", 2500L), (expense.PlanId, expense.Category, expense.AmountMinor));
        // The shopper paid it and owes all of it, so nobody owes anybody.
        var payer = Assert.Single(expense.Payers);
        var share = Assert.Single(expense.Shares);
        Assert.Equal((them, 2500L, them, 2500L), (payer.MemberId, payer.AmountMinor, share.MemberId, share.AmountMinor));
        // Tagged to the budget, it counts there once and not again by category.
        var budget = await Get(c, g, food.Plan.Id);
        Assert.Equal((2500L, (long?)7500), (budget.Plan.UsedMinor, budget.Plan.RemainingMinor));
    }

    [Fact]
    public async Task A_pot_shop_is_its_holders_one_spend_of_one_expense_that_owes_nobody_and_counts_once()
    {
        var holder = factory.NewUser("Holder");
        var member = factory.NewUser("Member");
        var g = (await holder.CreateGroupAsync()).Id;
        await member.JoinAsync(holder, g);
        var pot = await NewPot(holder, g);
        await Contribute(member, g, pot.Plan.Id, 3000);
        await Contribute(holder, g, pot.Plan.Id, 1000);
        // An until budget counts its tagged spending up to and including its last day.
        var party = await NewPlan(holder, g, version => new
        {
            id = Guid.NewGuid(), version, kind = "budget", title = "Party", category = "other", targetMinor = 5000L,
            budgetPeriod = "until", budgetEndsOn = MonthStart
        });
        var bill = await NewBill(holder, g);
        var (d, ticked, left) = await Shop(holder, g);
        var (list, v, me) = (d.Plan.Id, d.Version, d.MeId);

        // Only the holder pays from a pot, only from a pot, up to what it holds, and never split.
        foreach (var (who, potId, amount, weights) in new (HttpClient, Guid?, long, Dictionary<Guid, long>?)[]
        {
            (member, pot.Plan.Id, 1000, null),
            (holder, pot.Plan.Id, 4001, null),
            (holder, pot.Plan.Id, 1000, new Dictionary<Guid, long> { [me] = 1 }),
            (holder, null, 1000, null),
            (holder, party.Plan.Id, 1000, null),
            (holder, bill.Plan.Id, 1000, null),
            (holder, list, 1000, null)
        })
            Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(who, g, list, v, "pot", amount, ticked, weights, pot: potId, date: MonthStart)));
        Assert.Equal(v, (await List(holder, g)).Version);

        var done = await Expect(Checkout(holder, g, list, v, "pot", 2500, ticked, budget: party.Plan.Id, pot: pot.Plan.Id, date: MonthStart));
        // The shop on the list and the spend on the pot.
        Assert.Equal(v + 2, done.Version);
        var shop = done.Activity.First();
        Assert.Equal(("checkout", 2500L, (Guid?)null), (shop.Action, shop.AmountMinor, shop.SourceId));
        Assert.DoesNotContain(done.Activity, e => e.Action == "spend");
        Assert.Equal(left, done.Items!.Select(i => i.Id));

        var expense = Assert.Single(await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g && e.DeletedAt == null).ToListAsync(Ct)));
        Assert.Equal(((Guid?)party.Plan.Id, "other", 2500L, MonthStart), (expense.PlanId, expense.Category, expense.AmountMinor, expense.OccurredOn));
        // Paid and owed by the holder alone: the pot's money creates no debt.
        var payer = Assert.Single(expense.Payers);
        var share = Assert.Single(expense.Shares);
        Assert.Equal((me, 2500L, me, 2500L), (payer.MemberId, payer.AmountMinor, share.MemberId, share.AmountMinor));

        var kitty = await Get(holder, g, pot.Plan.Id);
        Assert.Equal(1500L, kitty.Plan.UsedMinor);
        var spend = kitty.Activity.First();
        Assert.Equal(("spend", me, 2500L, MonthStart, (Guid?)expense.Id), (spend.Action, spend.ActorId, spend.AmountMinor, spend.Date, spend.SourceId));
        Assert.Equal(2500L, (await Get(holder, g, party.Plan.Id)).Plan.UsedMinor);
        // Linked once, by the pot's spend, so it can be linked nowhere else.
        Assert.Equal(1, await Read(db => db.PlanEntries.CountAsync(e => e.ExpenseId == expense.Id, Ct)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(holder.PostJsonAsync($"{Plans(g)}/{bill.Plan.Id}/payments",
            new PlanPaymentRequest(Guid.NewGuid(), done.Version, 2500, ExpenseId: expense.Id))));
    }

    [Fact]
    public async Task A_split_or_household_shops_expense_edits_and_deletes_as_any_other_while_its_checkout_stays_the_receipt()
    {
        var c = factory.NewUser("Coordinator");
        var flatmate = factory.NewUser("Flatmate");
        var g = (await c.CreateGroupAsync()).Id;
        await flatmate.JoinAsync(c, g);
        var (d, ticked, left) = await Shop(c, g);
        var (list, me, them) = (d.Plan.Id, d.MeId, (await List(flatmate, g)).MeId);
        string Expense(Guid id) => $"/groups/{g}/expenses/{id}";
        PlanEventDto Receipt(PlanResourceDetailDto detail, Guid id) => detail.Activity.Single(e => e.Id == id);

        var split = await Expect(Checkout(c, g, list, d.Version, "split", 1234, ticked, new Dictionary<Guid, long> { [me] = 1, [them] = 1 }));
        var shop = split.Activity.First();
        var bought = shop.SourceId!.Value;
        // Anyone in the group corrects it as any expense, and deletes it: no planning entry has to be reversed first.
        var edited = await flatmate.PutJsonAsync(Expense(bought), ExpenseData.Equal(bought, 1500, me, [me, them], on: Today, version: 1));
        Assert.True(edited.StatusCode == HttpStatusCode.OK, await edited.Content.ReadAsStringAsync(Ct));
        Assert.Equal(1500L, (await edited.ReadAsync<ExpenseDto>()).AmountMinor);
        Assert.Equal(HttpStatusCode.NoContent, (await c.DeleteAsync(Expense(bought), key: null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await c.GetAsync(Expense(bought), Ct)).StatusCode);
        // The checkout stays in the list's history as the shopper confirmed it.
        var after = await Get(c, g, list);
        Assert.Equal(("checkout", 1234L, (Guid?)bought, false), (Receipt(after, shop.Id).Action, Receipt(after, shop.Id).AmountMinor,
            Receipt(after, shop.Id).SourceId, Receipt(after, shop.Id).Reversed));
        Assert.Equal(left, after.Items!.Select(i => i.Id));

        // A household shop tagged to a budget: the edit keeps the tag and the budget follows it, the delete takes it out.
        await Legacy(c, g, "household");
        var food = await NewBudget(c, g, "groceries");
        var v = (await Expect(Tick(c, g, list, left[0], (await List(c, g)).Version))).Version;
        var own = await Expect(Checkout(flatmate, g, list, v, "household", 2500, new[] { left[0] }, budget: food.Plan.Id));
        var mine = own.Activity.First().SourceId!.Value;
        var kept = await flatmate.PutJsonAsync(Expense(mine), ExpenseData.Equal(mine, 3000, them, [them], on: Today, version: 1));
        Assert.True(kept.StatusCode == HttpStatusCode.OK, await kept.Content.ReadAsStringAsync(Ct));
        Assert.Equal(3000L, (await Get(c, g, food.Plan.Id)).Plan.UsedMinor);
        Assert.Equal(HttpStatusCode.NoContent, (await flatmate.DeleteAsync(Expense(mine), key: null)).StatusCode);
        Assert.Equal(0L, (await Get(c, g, food.Plan.Id)).Plan.UsedMinor);
        Assert.Equal(2500L, Receipt(await Get(c, g, list), own.Activity.First().Id).AmountMinor);

        // A pot's spend and a bill's payment still hold theirs: reverse those on the plan first.
        var pot = await NewPot(c, g);
        await Contribute(c, g, pot.Plan.Id, 3000);
        v = (await Expect(Tick(c, g, list, left[1], (await List(c, g)).Version))).Version;
        await Expect(Checkout(c, g, list, v, "pot", 2500, new[] { left[1] }, pot: pot.Plan.Id));
        var spent = (await Get(c, g, pot.Plan.Id)).Activity.First(e => e.Action == "spend").SourceId!.Value;
        var bill = await NewBill(c, g);
        var paid = (await Expect(c.PostJsonAsync($"{Plans(g)}/{bill.Plan.Id}/payments",
            new PlanPaymentRequest(Guid.NewGuid(), (await List(c, g)).Version, 1000)))).Activity.First().SourceId!.Value;
        foreach (var held in new[] { spent, paid })
        {
            var refused = await c.PutJsonAsync(Expense(held), ExpenseData.Equal(held, 100, me, [me], on: Today, version: 1));
            Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
            Assert.Equal("linked_purchase", await refused.ReadCodeAsync());
            var gone = await c.DeleteAsync(Expense(held), key: null);
            Assert.Equal(HttpStatusCode.Conflict, gone.StatusCode);
            Assert.Equal("linked_purchase", await gone.ReadCodeAsync());
        }
        Assert.Equal(2, await Read(db => db.Expenses.CountAsync(e => e.GroupId == g && e.DeletedAt == null, Ct)));
    }

    [Fact]
    public async Task A_shop_takes_a_monthly_budget_from_an_earlier_month_and_counts_in_its_own_month_alone()
    {
        var c = factory.NewUser("Shopper");
        var g = (await c.CreateGroupAsync()).Id;
        var lastMonth = MonthStart.AddMonths(-1).ToString("yyyy-MM", CultureInfo.InvariantCulture);
        var food = await NewBudget(c, g, "groceries", lastMonth);
        var (d, ticked, _) = await Shop(c, g);
        var done = await Expect(Checkout(c, g, d.Plan.Id, d.Version, "split", 1800, ticked, new Dictionary<Guid, long> { [d.MeId] = 1 },
            budget: food.Plan.Id));
        var expense = Assert.Single(await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g).ToListAsync(Ct)));
        Assert.Equal(((Guid?)food.Plan.Id, (Guid?)expense.Id), (expense.PlanId, done.Activity.First().SourceId));
        Assert.Equal(1800L, (await Get(c, g, food.Plan.Id)).Plan.UsedMinor);
        Assert.Equal(0L, (await Expect(c.GetAsync($"{Plans(g)}/{food.Plan.Id}?month={lastMonth}", Ct))).Plan.UsedMinor);
        // The month it already covers can't take another for its category.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(c.PostJsonAsync(Plans(g), new
        {
            id = Guid.NewGuid(), version = done.Version, kind = "budget", title = "Food", category = "groceries", targetMinor = 5000L
        })));
    }

    [Fact]
    public async Task A_refused_shop_changes_nothing_whatever_it_got_wrong()
    {
        var c = factory.NewUser("Shopper");
        var friend = factory.NewUser("Friend");
        var g = (await c.CreateGroupAsync()).Id;
        await friend.JoinAsync(c, g);
        var bill = await NewBill(c, g);
        var food = await NewBudget(c, g, "groceries");
        // Groceries' monthly budget already recurs into next month, so the one starting then is another category's.
        var later = await NewBudget(c, g, "transport", Today.AddMonths(1).ToString("yyyy-MM", CultureInfo.InvariantCulture));
        var closed = await NewBudget(c, g, "other");
        await Expect(c.PatchJsonAsync($"{Plans(g)}/{closed.Plan.Id}", new UpdatePlanRequest(Guid.NewGuid(), (await List(c, g)).Version, Closed: true)));
        var other = await Expect(Add(c, g, await NewList(c, g, "Other"), "Soap"));
        var soap = other.Items!.Single().Id;
        await Expect(Tick(c, g, other.Plan.Id, soap, other.Version));
        var (d, ticked, left) = await Shop(c, g);
        var (list, v, me, them) = (d.Plan.Id, d.Version, d.MeId, (await List(friend, g)).MeId);
        var both = new Dictionary<Guid, long> { [me] = 1, [them] = 1 };

        var refused = new (string Why, Func<Task<HttpResponseMessage>> Send)[]
        {
            ("nothing ticked", () => Checkout(c, g, list, v, "split", 1000, Array.Empty<Guid>(), both)),
            ("ticked items left out", () => Checkout(c, g, list, v, "split", 1000, new[] { ticked[0] }, both)),
            ("an unticked item", () => Checkout(c, g, list, v, "split", 1000, ticked.Append(left[0]).ToArray(), both)),
            ("an item twice", () => Checkout(c, g, list, v, "split", 1000, new[] { ticked[0], ticked[0] }, both)),
            ("another list's item", () => Checkout(c, g, list, v, "split", 1000, new[] { ticked[0], soap }, both)),
            ("no items sent", () => Checkout(c, g, list, v, "split", 1000, null, both)),
            ("no mode", () => Checkout(c, g, list, v, null, 1000, ticked, both)),
            ("no amount", () => Checkout(c, g, list, v, "split", 0, ticked, both)),
            ("a negative amount", () => Checkout(c, g, list, v, "split", -1000, ticked, both)),
            ("over the expense limit", () => Checkout(c, g, list, v, "split", 10_000_000_001, ticked, both)),
            ("a split without weights", () => Checkout(c, g, list, v, "split", 1000, ticked)),
            ("a zero weight", () => Checkout(c, g, list, v, "split", 1000, ticked, new Dictionary<Guid, long> { [me] = 1, [them] = 0 })),
            ("a non-member", () => Checkout(c, g, list, v, "split", 1000, ticked, new Dictionary<Guid, long> { [me] = 1, [Guid.NewGuid()] = 1 })),
            ("a split from a pot", () => Checkout(c, g, list, v, "split", 1000, ticked, both, pot: list)),
            ("household outside a household", () => Checkout(c, g, list, v, "household", 1000, ticked)),
            ("a future date", () => Checkout(c, g, list, v, "split", 1000, ticked, both, date: Today.AddDays(1))),
            ("no date", () => c.PostJsonAsync($"{Plans(g)}/{list}/checkout",
                new { id = Guid.NewGuid(), version = v, mode = "split", amountMinor = 1000L, tickedIds = ticked, weights = both })),
            ("a bill as budget", () => Checkout(c, g, list, v, "split", 1000, ticked, both, budget: bill.Plan.Id)),
            ("the list as budget", () => Checkout(c, g, list, v, "split", 1000, ticked, both, budget: list)),
            ("next month's budget", () => Checkout(c, g, list, v, "split", 1000, ticked, both, budget: later.Plan.Id)),
            ("a closed budget", () => Checkout(c, g, list, v, "split", 1000, ticked, both, budget: closed.Plan.Id)),
            ("last month on this month's budget", () => Checkout(c, g, list, v, "split", 1000, ticked, both, budget: food.Plan.Id,
                date: MonthStart.AddDays(-1))),
            ("a budget as pot", () => Checkout(c, g, list, v, "pot", 1000, ticked, pot: food.Plan.Id))
        };
        foreach (var (why, send) in refused)
        {
            var r = await send();
            Assert.True(r.StatusCode == HttpStatusCode.BadRequest, why + " " + r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));
        }

        var after = await Get(c, g, list);
        Assert.Equal(v, after.Version);
        Assert.Equal(d.Items!.Select(i => (i.Id, i.Position, i.Ticked)), after.Items!.Select(i => (i.Id, i.Position, i.Ticked)));
        Assert.DoesNotContain(after.Activity, e => e.Action == "checkout");
        Assert.Empty(await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g).ToListAsync(Ct)));

        // The same shop, sent right, still goes through on that version, and leaves the other list alone.
        var done = await Expect(Checkout(c, g, list, v, "split", 1000, ticked, both, budget: food.Plan.Id));
        Assert.Equal(left, done.Items!.Select(i => i.Id));
        Assert.True((await Get(c, g, other.Plan.Id)).Items!.Single().Ticked);
    }

    [Fact]
    public async Task Stale_replayed_and_racing_shops_never_record_a_second_expense()
    {
        var c = factory.NewUser("Shopper");
        var friend = factory.NewUser("Friend");
        var g = (await c.CreateGroupAsync()).Id;
        await friend.JoinAsync(c, g);
        var (d, ticked, left) = await Shop(c, g);
        var list = d.Plan.Id;
        var mine = new Dictionary<Guid, long> { [d.MeId] = 1 };
        var theirs = new Dictionary<Guid, long> { [(await List(friend, g)).MeId] = 1 };

        // A shop on an old or unknown version conflicts and changes nothing.
        Assert.Equal(HttpStatusCode.Conflict, await Status(Checkout(c, g, list, d.Version - 1, "split", 1000, ticked, mine)));
        Assert.Equal(HttpStatusCode.Conflict, await Status(Checkout(c, g, list, d.Version + 1, "split", 1000, ticked, mine)));
        Assert.Equal(d.Version, (await List(c, g)).Version);

        // A retry under the same idempotency key replays the answer; the same operation ID again conflicts.
        var op = Guid.NewGuid();
        var key = Guid.NewGuid().ToString();
        var first = await Expect(Checkout(c, g, list, d.Version, "split", 1000, ticked, mine, id: op, key: key));
        var again = await Expect(Checkout(c, g, list, d.Version, "split", 1000, ticked, mine, id: op, key: key));
        Assert.Equal(first.Version, again.Version);
        var replay = await Checkout(c, g, list, first.Version, "split", 1000, ticked, mine, id: op);
        Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
        Assert.Equal("plan_changed", await replay.ReadCodeAsync());
        Assert.Equal(first.Version, (await List(c, g)).Version);
        Assert.Single(await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g && e.DeletedAt == null).ToListAsync(Ct)));

        // Two shops racing on one version: one wins, the other changes nothing.
        var now = await Expect(Tick(c, g, list, left[0], first.Version));
        var race = await Task.WhenAll(
            Checkout(c, g, list, now.Version, "split", 700, new[] { left[0] }, mine),
            Checkout(friend, g, list, now.Version, "split", 700, new[] { left[0] }, theirs));
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.OK);
        Assert.Single(race, r => r.StatusCode == HttpStatusCode.Conflict);
        Assert.Equal(2, (await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g && e.DeletedAt == null).ToListAsync(Ct))).Count);
        var end = await Get(c, g, list);
        Assert.Equal(now.Version + 1, end.Version);
        Assert.Equal(new[] { left[1] }, end.Items!.Select(i => i.Id));
    }

    [Fact]
    public async Task A_shop_reaches_only_its_own_groups_lists_budgets_pots_and_current_members()
    {
        var c = factory.NewUser("Owner");
        var friend = factory.NewUser("Friend");
        var stranger = factory.NewUser("Stranger");
        var g = (await c.CreateGroupAsync()).Id;
        await friend.JoinAsync(c, g);
        var other = (await stranger.CreateGroupAsync()).Id;
        var theirBudget = await NewBudget(stranger, other, "groceries");
        var theirPot = await NewPot(stranger, other);
        await Contribute(stranger, other, theirPot.Plan.Id, 5000);
        var (theirs, theirTicked, _) = await Shop(stranger, other);
        var strangerId = theirs.MeId;
        var (d, ticked, _) = await Shop(c, g);
        var (list, v, me) = (d.Plan.Id, d.Version, d.MeId);
        var them = (await List(friend, g)).MeId;
        var mine = new Dictionary<Guid, long> { [me] = 1 };

        // Another group's list through mine, and my list from outside my group, both look missing.
        Assert.Equal(HttpStatusCode.NotFound, await Status(Checkout(c, g, theirs.Plan.Id, v, "split", 1000, theirTicked, mine)));
        Assert.Equal(HttpStatusCode.NotFound, await Status(Checkout(stranger, g, list, v, "split", 1000, ticked,
            new Dictionary<Guid, long> { [strangerId] = 1 })));
        Assert.Equal(HttpStatusCode.NotFound, await Status(Checkout(stranger, other, list, theirs.Version, "split", 1000, ticked,
            new Dictionary<Guid, long> { [strangerId] = 1 })));
        // Another group's budget, pot or member is not here to use.
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(c, g, list, v, "split", 1000, ticked, mine, budget: theirBudget.Plan.Id)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(c, g, list, v, "pot", 1000, ticked, pot: theirPot.Plan.Id)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(c, g, list, v, "split", 1000, ticked,
            new Dictionary<Guid, long> { [me] = 1, [strangerId] = 1 })));

        // Only a list is shopped, and never through /planning.
        var bill = await NewBill(c, g);
        v = bill.Version;
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(c, g, bill.Plan.Id, v, "split", 1000, ticked, mine)));
        Assert.Equal(HttpStatusCode.BadRequest,
            (await LegacyPost(c, g, "checkout", x => x with { ItemId = list, AmountMinor = 1000, Weights = mine })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await LegacyPost(c, g, "checkout", x => x with { ItemId = bill.Plan.Id, AmountMinor = 1000 })).StatusCode);

        // Once removed, a member shops nothing; a closed list is shopped by nobody.
        await Legacy(c, g, "household");
        await Legacy(c, g, "remove", x => x with { MemberId = them });
        Assert.Equal(HttpStatusCode.NotFound, await Status(Checkout(friend, g, list, (await List(c, g)).Version, "household", 1000, ticked)));
        var shut = await Expect(c.PatchJsonAsync($"{Plans(g)}/{list}", new UpdatePlanRequest(Guid.NewGuid(), (await List(c, g)).Version, Closed: true)));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(Checkout(c, g, list, shut.Version, "household", 1000, ticked)));
        Assert.Equal(ticked, shut.Items!.Where(i => i.Ticked).Select(i => i.Id));

        var untouched = await Get(stranger, other, theirs.Plan.Id);
        Assert.Equal(theirs.Version, untouched.Version);
        Assert.Equal(theirTicked, untouched.Items!.Where(i => i.Ticked).Select(i => i.Id));
        Assert.Empty(await Read(db => db.Expenses.AsNoTracking().Where(e => e.GroupId == g || e.GroupId == other).ToListAsync(Ct)));
    }
}
