using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Kitty.Ledger.Data;
using Kitty.Ledger.Domain.Splits;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
// The suite's own expense records share these names, so the API's are named through this alias.
using Exp = Kitty.Ledger.Features.Expenses;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>Budget tags on expenses and budgets that run until a date, end to end through the API.</summary>
[Collection(ApiCollection.Name)]
public class PlanFieldsTests(LedgerApiFactory factory)
{
    private const string Month = "2026-12";
    // The API writes split methods as strings and the shared helpers' options don't, so expense bodies go through these.
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static string Plan(Guid g) => $"/groups/{g}/planning";
    private static string Expenses(Guid g) => $"/groups/{g}/expenses";

    private static async Task<PlanDto> Read(HttpClient c, Guid g, string month = Month) =>
        await (await c.GetAsync(Plan(g) + "?month=" + month, Ct)).ReadAsync<PlanDto>();

    private static async Task<PlanDto> Run(HttpClient c, Guid g, PlanCommand command)
    {
        var r = await c.PostJsonAsync(Plan(g), command);
        Assert.True(r.IsSuccessStatusCode, command.Action + " " + r.StatusCode + " " + (r.IsSuccessStatusCode ? "" : await r.Content.ReadAsStringAsync(Ct)));
        return await r.ReadAsync<PlanDto>();
    }

    private static PlanCommand Budget(PlanDto p, string category, long minor, string? period = null, DateOnly? endsOn = null) =>
        new(Guid.NewGuid(), p.Version, Month, "budget", null, "Budget", category, minor, Date: new(2026, 12, 1),
            BudgetPeriod: period, BudgetEndsOn: endsOn);

    private static Exp.ExpenseWriteDto Spend(Guid me, string currency, long minor, DateOnly on, Guid? plan = null,
        string category = "groceries", string? rate = null) =>
        new(Guid.NewGuid(), "Shop", category, currency, minor, on, [new Exp.PayerDto(me, minor)],
            new Exp.SplitDto(SplitMethod.Equal, [new Exp.ParticipantDto(me, null)]), null, rate, plan);

    private static Exp.ExpenseWriteDto Write(Exp.ExpenseDto e) =>
        new(e.Id, e.Description, e.Category, e.Currency, e.AmountMinor, e.OccurredOn, e.Payers, e.Split, e.Version);

    private static async Task<HttpResponseMessage> Send(HttpClient c, HttpMethod method, string url, Exp.ExpenseWriteDto body)
    {
        using var request = new HttpRequestMessage(method, url) { Content = JsonContent.Create(body, options: Json) };
        request.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString());
        return await c.SendAsync(request, Ct);
    }

    private static async Task<Exp.ExpenseDto> ReadExpense(HttpResponseMessage r) =>
        (await r.Content.ReadFromJsonAsync<Exp.ExpenseDto>(Json, Ct))!;

    private static Task<HttpResponseMessage> Create(HttpClient c, Guid g, Exp.ExpenseWriteDto body) =>
        Send(c, HttpMethod.Post, Expenses(g), body);

    private static async Task<Exp.ExpenseDto> Created(HttpClient c, Guid g, Exp.ExpenseWriteDto body)
    {
        var r = await Create(c, g, body);
        var ok = r.StatusCode == HttpStatusCode.Created;
        Assert.True(ok, r.StatusCode + " " + (ok ? "" : await r.Content.ReadAsStringAsync(Ct)));
        return await ReadExpense(r);
    }

    private static Task<HttpResponseMessage> Edit(HttpClient c, Guid g, Exp.ExpenseWriteDto body) =>
        Send(c, HttpMethod.Put, $"{Expenses(g)}/{body.Id}", body);

    private static async Task<Exp.ExpenseDto> Edited(HttpClient c, Guid g, Exp.ExpenseWriteDto body)
    {
        var r = await Edit(c, g, body);
        var ok = r.StatusCode == HttpStatusCode.OK;
        Assert.True(ok, r.StatusCode + " " + (ok ? "" : await r.Content.ReadAsStringAsync(Ct)));
        return await ReadExpense(r);
    }

    [Fact]
    public async Task Tagged_spending_counts_once_up_to_an_until_date_and_monthly_budgets_keep_their_category()
    {
        var c = factory.NewUser("Budgeter");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Read(c, g);
        var (me, currency) = (p.MeId, p.Currency);
        var foreign = currency == "USD" ? "EUR" : "USD";
        p = await Run(c, g, Budget(p, "groceries", 100000));
        var monthly = p.Items.Single().Id;
        p = await Run(c, g, Budget(p, "groceries", 50000, "until", new(2027, 1, 15)));
        var trip = p.Items.Single(i => i.Id != monthly).Id;

        await Created(c, g, Spend(me, currency, 10000, new(2026, 12, 5)));
        await Created(c, g, Spend(me, currency, 5000, new(2026, 12, 7), monthly, "transport"));
        await Created(c, g, Spend(me, currency, 20000, new(2026, 12, 6), trip));
        await Created(c, g, Spend(me, currency, 30000, new(2027, 1, 15), trip));
        await Created(c, g, Spend(me, foreign, 1000, new(2026, 11, 20), trip, rate: "2.5"));
        var deleted = await Created(c, g, Spend(me, currency, 70000, new(2026, 12, 8), trip));
        (await c.DeleteAsync($"{Expenses(g)}/{deleted.Id}", null)).EnsureSuccessStatusCode();

        p = await Read(c, g);
        var december = p.Items.ToDictionary(i => i.Id);
        // 10000 untagged groceries plus 5000 of transport tagged to it; the 20000 tagged to the trip is not counted again.
        Assert.Equal((15000L, 85000L), (december[monthly].UsedMinor, december[monthly].RemainingMinor));
        // 20000, 30000 on the end date and 1000 at 2.5 from before the budget began; the deleted 70000 is gone. Overspent, owing nothing.
        Assert.Equal((52500L, -2500L), (december[trip].UsedMinor, december[trip].RemainingMinor));
        Assert.Equal("monthly", december[monthly].BudgetPeriod);
        Assert.Null(december[monthly].BudgetEndsOn);
        Assert.Equal("until", december[trip].BudgetPeriod);
        Assert.Equal(new DateOnly(2027, 1, 15), december[trip].BudgetEndsOn);
        Assert.All(p.Items, i => Assert.Null(i.AskPerMemberMinor));
        Assert.Equal(0, p.MissingRates);
        Assert.Equal(2, p.Activity.Length);

        var january = Assert.Single((await Read(c, g, "2027-01")).Items);
        Assert.Equal((trip, 52500L), (january.Id, january.UsedMinor));
        Assert.Empty((await Read(c, g, "2027-02")).Items);
        await using var scope = factory.Services.CreateAsyncScope();
        Assert.Equal(6, await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses.CountAsync(e => e.GroupId == g, Ct));
    }

    [Fact]
    public async Task Tags_must_name_an_open_budget_of_the_same_group_that_covers_the_date()
    {
        var c = factory.NewUser("Tagger");
        var g = (await c.CreateGroupAsync()).Id;
        var elsewhere = (await c.CreateGroupAsync()).Id;
        var p = await Read(c, g);
        var (me, currency) = (p.MeId, p.Currency);
        p = await Run(c, g, Budget(p, "groceries", 100000));
        var monthly = p.Items.Single().Id;
        p = await Run(c, g, Budget(p, "other", 100000, "until", new(2026, 12, 20)));
        var oneOff = p.Items.Single(i => i.Id != monthly).Id;
        p = await Run(c, g, new PlanCommand(Guid.NewGuid(), p.Version, Month, "bill", null, "Rent", "rent", 5000, Date: new(2026, 12, 1)));
        var bill = p.Items.Single(i => i.Kind == "bill").Id;
        p = await Run(c, g, Budget(p, "food", 1000));
        var closed = p.Items.Single(i => i.Category == "food").Id;
        await Run(c, g, new PlanCommand(Guid.NewGuid(), p.Version, Month, "cancel", closed, Date: new(2026, 12, 1)));
        var other = await Run(c, elsewhere, Budget(await Read(c, elsewhere), "groceries", 100000));
        var foreignBudget = other.Items.Single().Id;
        var day = new DateOnly(2026, 12, 10);

        (Guid? Plan, DateOnly On, HttpStatusCode Status)[] refused =
        [
            (foreignBudget, day, HttpStatusCode.BadRequest),
            (Guid.NewGuid(), day, HttpStatusCode.BadRequest),
            (bill, day, HttpStatusCode.BadRequest),
            (monthly, new DateOnly(2027, 1, 1), HttpStatusCode.BadRequest),
            (monthly, new DateOnly(2026, 11, 30), HttpStatusCode.BadRequest),
            (oneOff, new DateOnly(2026, 12, 21), HttpStatusCode.BadRequest),
            (closed, day, HttpStatusCode.Conflict),
        ];
        foreach (var (plan, on, status) in refused)
            Assert.Equal(status, (await Create(c, g, Spend(me, currency, 100, on, plan))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Create(c, g, Spend(me, currency, 100, day, monthly) with { ClearPlan = true })).StatusCode);
        await using (var scope = factory.Services.CreateAsyncScope())
            Assert.False(await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses.AnyAsync(e => e.GroupId == g, Ct));

        Assert.Equal(monthly, (await Created(c, g, Spend(me, currency, 100, new(2026, 12, 31), monthly))).PlanId);
        Assert.Equal(oneOff, (await Created(c, g, Spend(me, currency, 200, new(2026, 12, 20), oneOff))).PlanId);
        Assert.Equal(oneOff, (await Created(c, g, Spend(me, currency, 300, new(2025, 6, 1), oneOff))).PlanId);
        p = await Read(c, g);
        Assert.Equal(100, p.Items.Single(i => i.Id == monthly).UsedMinor);
        Assert.Equal(500, p.Items.Single(i => i.Id == oneOff).UsedMinor);
        Assert.Equal(0, Assert.Single((await Read(c, elsewhere)).Items).UsedMinor);
    }

    [Theory]
    [InlineData("budget", "until", null)]
    [InlineData("budget", "until", "2026-11-30")]
    [InlineData("budget", "monthly", "2027-01-31")]
    [InlineData("budget", "weekly", null)]
    [InlineData("bill", "monthly", null)]
    [InlineData("goal", null, "2027-01-31")]
    public async Task Budget_periods_are_checked_when_a_record_is_created(string action, string? period, string? endsOn)
    {
        var c = factory.NewUser("Periods");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Read(c, g);
        var command = new PlanCommand(Guid.NewGuid(), p.Version, Month, action, null, "Holiday", "other", 10000,
            Date: new(2026, 12, 1), BudgetPeriod: period,
            BudgetEndsOn: endsOn is null ? null : DateOnly.Parse(endsOn, CultureInfo.InvariantCulture));
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(Plan(g), command)).StatusCode);
        Assert.Empty((await Read(c, g)).Items);
    }

    [Fact]
    public async Task Edits_keep_an_omitted_tag_clear_it_only_when_asked_and_recheck_a_moved_date()
    {
        var c = factory.NewUser("Editor");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Read(c, g);
        var (me, currency) = (p.MeId, p.Currency);
        p = await Run(c, g, Budget(p, "groceries", 100000));
        var monthly = p.Items.Single().Id;
        p = await Run(c, g, Budget(p, "other", 100000, "until", new(2026, 12, 20)));
        var oneOff = p.Items.Single(i => i.Id != monthly).Id;
        long Used(PlanDto plan, Guid id) => plan.Items.Single(i => i.Id == id).UsedMinor;

        var tagged = await Created(c, g, Spend(me, currency, 4000, new(2026, 12, 10), oneOff, "transport"));
        Assert.Equal((Guid?)oneOff, tagged.PlanId);

        // A client that knows nothing of tags edits the amount: the tag stays.
        var kept = await Edited(c, g, Write(tagged) with { AmountMinor = 6000, Payers = [new Exp.PayerDto(me, 6000)] });
        Assert.Equal(((Guid?)oneOff, 2), (kept.PlanId, kept.Version));
        Assert.Equal(6000, Used(await Read(c, g), oneOff));

        // Moving it past the budget's end with the tag kept is refused, as is tagging and clearing at once.
        Assert.Equal(HttpStatusCode.BadRequest, (await Edit(c, g, Write(kept) with { OccurredOn = new(2026, 12, 21) })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Edit(c, g, Write(kept) with { PlanId = monthly, ClearPlan = true })).StatusCode);

        var moved = await Edited(c, g, Write(kept) with { PlanId = monthly });
        p = await Read(c, g);
        Assert.Equal((6000L, 0L), (Used(p, monthly), Used(p, oneOff)));

        var cleared = await Edited(c, g, Write(moved) with { ClearPlan = true });
        Assert.Null(cleared.PlanId);
        p = await Read(c, g);
        Assert.Equal((0L, 0L), (Used(p, monthly), Used(p, oneOff)));

        // Cleared stays cleared on a later edit that leaves the tag out.
        var later = await Edited(c, g, Write(cleared) with { Description = "Taxi" });
        Assert.Null(later.PlanId);

        // A deleted expense keeps its tag for the record but stops counting.
        var retagged = await Edited(c, g, Write(later) with { PlanId = oneOff });
        Assert.Equal(6000, Used(await Read(c, g), oneOff));
        (await c.DeleteAsync($"{Expenses(g)}/{retagged.Id}", null)).EnsureSuccessStatusCode();
        Assert.Equal(0, Used(await Read(c, g), oneOff));
        await using var scope = factory.Services.CreateAsyncScope();
        var stored = await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses.AsNoTracking()
            .SingleAsync(e => e.Id == retagged.Id, Ct);
        Assert.Equal((Guid?)oneOff, stored.PlanId);
        Assert.NotNull(stored.DeletedAt);
    }

    [Fact]
    public async Task Edits_recheck_a_kept_tag_and_still_let_one_that_no_longer_holds_be_cleared()
    {
        var c = factory.NewUser("Keeper");
        var g = (await c.CreateGroupAsync()).Id;
        var elsewhere = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Budget(await Read(c, g), "groceries", 100000));
        var (me, currency, closed) = (p.MeId, p.Currency, p.Items.Single().Id);
        var foreignBudget = (await Run(c, elsewhere, Budget(await Read(c, elsewhere), "groceries", 100000))).Items.Single().Id;
        var onClosed = await Created(c, g, Spend(me, currency, 1000, new(2026, 12, 10), closed));
        var onForeign = await Created(c, g, Spend(me, currency, 2000, new(2026, 12, 11), closed));
        // Closed, and retagged into another group as the API never would, in storage so this doesn't lean on planning's rules.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
            await db.PlanRecords.Where(r => r.Id == closed).ExecuteUpdateAsync(u => u.SetProperty(r => r.Cancelled, true), Ct);
            await db.Expenses.Where(e => e.Id == onForeign.Id)
                .ExecuteUpdateAsync(u => u.SetProperty(e => e.PlanId, (Guid?)foreignBudget), Ct);
        }

        // Leaving the tag out keeps it, so it is checked again and refused, as is naming it outright.
        var refused = await Edit(c, g, Write(onClosed) with { Description = "Market" });
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("plan_changed", await refused.ReadCodeAsync());
        Assert.Equal(HttpStatusCode.Conflict, (await Edit(c, g, Write(onClosed) with { PlanId = closed })).StatusCode);
        refused = await Edit(c, g, Write(onForeign) with { Description = "Market" });
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.Equal("plan_tag_invalid", await refused.ReadCodeAsync());
        Assert.Equal(0, Assert.Single((await Read(c, elsewhere)).Items).UsedMinor);

        // Clearing needs only membership. The refusals saved nothing, so the first version still applies, once.
        var cleared = await Edited(c, g, Write(onClosed) with { ClearPlan = true });
        Assert.Equal(((Guid?)null, 2), (cleared.PlanId, cleared.Version));
        cleared = await Edited(c, g, Write(onForeign) with { Description = "Market", ClearPlan = true });
        Assert.Equal(((Guid?)null, 2, "Market"), (cleared.PlanId, cleared.Version, cleared.Description));
        var stale = await Edit(c, g, Write(onClosed) with { ClearPlan = true });
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal("version_conflict", await stale.ReadCodeAsync());
    }

    [Fact]
    public async Task Missing_rates_reach_as_far_as_an_until_budget_counts_and_count_each_expense_once()
    {
        var c = factory.NewUser("Rates");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Read(c, g);
        var (me, currency) = (p.MeId, p.Currency);
        var foreign = currency == "USD" ? "EUR" : "USD";
        var trip = (await Run(c, g, Budget(p, "other", 100000, "until", new(2027, 1, 15)))).Items.Single().Id;

        await Created(c, g, Spend(me, currency, 2000, new(2026, 12, 3), trip));
        Exp.ExpenseDto[] unrated =
        [
            await Created(c, g, Spend(me, foreign, 1000, new(2026, 11, 20), trip, rate: "2.5")),
            await Created(c, g, Spend(me, foreign, 1000, new(2026, 12, 6), trip, rate: "2.5")),
            await Created(c, g, Spend(me, foreign, 1000, new(2027, 1, 10), trip, rate: "2.5")),
            await Created(c, g, Spend(me, foreign, 1000, new(2026, 11, 21), rate: "2.5")),
            await Created(c, g, Spend(me, foreign, 1000, new(2026, 11, 22), trip, rate: "2.5")),
        ];
        (await c.DeleteAsync($"{Expenses(g)}/{unrated[^1].Id}", null)).EnsureSuccessStatusCode();
        var ids = unrated.Select(e => e.Id).ToList();
        // As if each were saved while rates were unavailable.
        await using (var scope = factory.Services.CreateAsyncScope())
            await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().Expenses.Where(e => ids.Contains(e.Id))
                .ExecuteUpdateAsync(u => u.SetProperty(e => e.ConvertedAmountMinor, (long?)null), Ct);

        // December: its own, plus the trip's November and January ones its total takes in; not the untagged or deleted
        // November ones, and the December one only once. Without rates they add nothing to the total.
        p = await Read(c, g);
        Assert.Equal((2000L, 3), (Assert.Single(p.Items).UsedMinor, p.MissingRates));
        // January sees the same three; November, before the trip shows, only its own tagged and untagged ones.
        Assert.Equal(3, (await Read(c, g, "2027-01")).MissingRates);
        Assert.Equal(2, (await Read(c, g, "2026-11")).MissingRates);
        Assert.Equal(0, (await Read(c, g, "2027-02")).MissingRates);
    }

    [Fact]
    public async Task A_budget_stored_without_a_period_stays_monthly_and_takes_tags()
    {
        var c = factory.NewUser("Legacy");
        var g = (await c.CreateGroupAsync()).Id;
        var p = await Run(c, g, Budget(await Read(c, g), "utilities", 20000));
        var budget = p.Items.Single().Id;
        await using (var scope = factory.Services.CreateAsyncScope())
            await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().PlanRecords.Where(r => r.Id == budget)
                .ExecuteUpdateAsync(u => u.SetProperty(r => r.BudgetPeriod, (string?)null), Ct);

        await Created(c, g, Spend(p.MeId, p.Currency, 3000, new(2026, 12, 3), category: "utilities"));
        await Created(c, g, Spend(p.MeId, p.Currency, 4000, new(2026, 12, 4), budget, "food"));

        var item = Assert.Single((await Read(c, g)).Items);
        Assert.Equal(("monthly", 7000L, 13000L), (item.BudgetPeriod, item.UsedMinor, item.RemainingMinor));
        Assert.Empty((await Read(c, g, "2027-01")).Items);
        // It still holds the category for the month.
        Assert.Equal(HttpStatusCode.BadRequest,
            (await c.PostJsonAsync(Plan(g), Budget(await Read(c, g), "utilities", 1000))).StatusCode);
    }
}
