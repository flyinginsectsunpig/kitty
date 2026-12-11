using System.Net;
using System.Net.Http.Headers;

namespace Kitty.Ledger.IntegrationTests;

public sealed record PayDto(long PayMinor, string Currency, int Payday);
public sealed record PeriodDto(DateOnly Start, DateOnly End);
public sealed record BillLineDto(Guid Id, string Name, long ExpectedMinor, string Currency, bool Varies, string Repeat,
    int? DayOfMonth, DateOnly? OnDate, DateOnly DueOn, bool Paid, long? ActualMinor, DateOnly? PaidDueOn, bool Removed);
public sealed record PersonalDto(PayDto? Pay, PeriodDto Period, List<BillLineDto> Bills, List<BillLineDto> Later);

[Collection(ApiCollection.Name)]
public class PersonalTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private const string Today = "2026-12-11";

    private HttpClient User(string? sub = null)
    {
        var c = factory.CreateClient();
        c.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer",
            TestTokens.For(sub ?? $"sub-{Guid.NewGuid()}", "Zee", "zee@example.com"));
        return c;
    }

    private static async Task<PersonalDto> ReadAsync(HttpClient c, string today = Today)
    {
        var r = await c.GetAsync($"/me/personal?today={today}", Ct);
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        return await r.ReadAsync<PersonalDto>();
    }

    private static object Monthly(Guid id, string name, long minor, int day, bool varies = false) =>
        new { id, name, expectedMinor = minor, currency = "ZAR", varies, repeat = "monthly", dayOfMonth = day, onDate = (DateOnly?)null, today = Today };

    private static async Task<Guid> AddAsync(HttpClient c, object bill)
    {
        var r = await c.PostJsonAsync("/me/bills", bill);
        Assert.Equal(HttpStatusCode.Created, r.StatusCode);
        return (await r.ReadAsync<BillLineDto>()).Id;
    }

    [Fact]
    public async Task New_user_has_no_pay_and_no_bills_and_a_calendar_month_period()
    {
        var p = await ReadAsync(User());
        Assert.Null(p.Pay);
        Assert.Empty(p.Bills);
        Assert.Equal(new PeriodDto(new DateOnly(2026, 12, 1), new DateOnly(2026, 12, 31)), p.Period);
    }

    [Fact]
    public async Task Monthly_bill_falls_in_the_period_set_by_payday()
    {
        var c = User();
        Assert.Equal(HttpStatusCode.OK, (await c.PutJsonAsync("/me/pay", new PayDto(1800000, "ZAR", 25))).StatusCode);
        await AddAsync(c, Monthly(Guid.NewGuid(), "Rent", 600000, 1));

        var p = await ReadAsync(c);
        Assert.Equal(new PayDto(1800000, "ZAR", 25), p.Pay);
        Assert.Equal(new PeriodDto(new DateOnly(2026, 11, 25), new DateOnly(2026, 12, 24)), p.Period);
        var rent = Assert.Single(p.Bills);
        Assert.Equal(new DateOnly(2026, 12, 1), rent.DueOn);
        Assert.False(rent.Paid);
    }

    [Fact]
    public async Task One_off_shows_only_in_its_period_and_waits_in_Later_before()
    {
        var c = User();
        await AddAsync(c, new { id = Guid.NewGuid(), name = "Car service", expectedMinor = 250000L, currency = "ZAR", varies = true, repeat = "once", dayOfMonth = (int?)null, onDate = new DateOnly(2027, 3, 3), today = Today });

        var now = await ReadAsync(c);
        Assert.Empty(now.Bills);
        Assert.Equal("Car service", Assert.Single(now.Later).Name);

        var march = await ReadAsync(c, "2027-03-10");
        Assert.Equal(new DateOnly(2027, 3, 3), Assert.Single(march.Bills).DueOn);
        Assert.Empty(march.Later);
    }

    [Fact]
    public async Task Ticking_records_the_actual_amount_and_unticking_clears_it()
    {
        var c = User();
        var id = await AddAsync(c, Monthly(Guid.NewGuid(), "Electricity", 80000, 5, varies: true));

        Assert.Equal(HttpStatusCode.NoContent, (await c.PutJsonAsync($"/me/bills/{id}/payments/2026-12-05", new { actualMinor = 110000L })).StatusCode);
        var paid = Assert.Single((await ReadAsync(c)).Bills);
        Assert.True(paid.Paid);
        Assert.Equal(110000, paid.ActualMinor);

        Assert.Equal(HttpStatusCode.NoContent, (await c.DeleteAsync($"/me/bills/{id}/payments/2026-12-05", null)).StatusCode);
        var unpaid = Assert.Single((await ReadAsync(c)).Bills);
        Assert.False(unpaid.Paid);
        Assert.Null(unpaid.ActualMinor);
    }

    [Fact]
    public async Task Unpaid_bills_come_first_by_due_date_then_paid_ones()
    {
        var c = User();
        var netflix = await AddAsync(c, Monthly(Guid.NewGuid(), "Netflix", 19900, 12));
        await AddAsync(c, Monthly(Guid.NewGuid(), "Electricity", 80000, 5));
        await AddAsync(c, Monthly(Guid.NewGuid(), "Rent", 600000, 1));
        await c.PutJsonAsync($"/me/bills/{netflix}/payments/2026-12-12", new { actualMinor = 19900L });

        Assert.Equal(["Rent", "Electricity", "Netflix"], (await ReadAsync(c)).Bills.Select(b => b.Name));
    }

    [Fact]
    public async Task Changing_the_day_after_ticking_keeps_it_paid_this_period()
    {
        var c = User();
        var id = await AddAsync(c, Monthly(Guid.NewGuid(), "Rent", 600000, 1));
        await c.PutJsonAsync($"/me/bills/{id}/payments/2026-12-01", new { actualMinor = 600000L });

        var r = await c.PutJsonAsync($"/me/bills/{id}", new { name = "Rent", expectedMinor = 600000L, currency = "ZAR", varies = false, repeat = "monthly", dayOfMonth = 2, onDate = (DateOnly?)null, today = Today });
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);

        var rent = Assert.Single((await ReadAsync(c)).Bills);
        Assert.Equal(new DateOnly(2026, 12, 2), rent.DueOn);
        Assert.True(rent.Paid);
        Assert.Equal(new DateOnly(2026, 12, 1), rent.PaidDueOn); // the tick keeps its own date, so it can be unticked

        Assert.Equal(HttpStatusCode.NoContent, (await c.DeleteAsync($"/me/bills/{id}/payments/{rent.PaidDueOn:yyyy-MM-dd}", null)).StatusCode);
        Assert.False(Assert.Single((await ReadAsync(c)).Bills).Paid);
    }

    [Fact]
    public async Task A_bill_paid_this_period_keeps_counting_after_it_is_deleted()
    {
        var c = User();
        var id = await AddAsync(c, Monthly(Guid.NewGuid(), "Netflix", 19900, 12));
        await c.PutJsonAsync($"/me/bills/{id}/payments/2026-12-12", new { actualMinor = 19900L });
        await c.DeleteAsync($"/me/bills/{id}", null);

        var netflix = Assert.Single((await ReadAsync(c)).Bills);
        Assert.True(netflix.Paid);
        Assert.True(netflix.Removed);
        Assert.Equal(19900, netflix.ActualMinor);
        Assert.Empty((await ReadAsync(c, "2027-01-11")).Bills); // gone from the next period on
    }

    [Fact]
    public async Task A_paid_one_off_moved_out_of_the_period_still_counts_where_it_was_paid()
    {
        var c = User();
        var id = await AddAsync(c, new { id = Guid.NewGuid(), name = "Car service", expectedMinor = 250000L, currency = "ZAR", varies = false, repeat = "once", dayOfMonth = (int?)null, onDate = new DateOnly(2026, 12, 20), today = Today });
        await c.PutJsonAsync($"/me/bills/{id}/payments/2026-12-20", new { actualMinor = 250000L });
        await c.PutJsonAsync($"/me/bills/{id}", new { name = "Car service", expectedMinor = 250000L, currency = "ZAR", varies = false, repeat = "once", dayOfMonth = (int?)null, onDate = new DateOnly(2027, 2, 2), today = Today });

        var p = await ReadAsync(c);
        var service = Assert.Single(p.Bills);
        Assert.True(service.Paid);
        Assert.Empty(p.Later);
    }

    [Fact]
    public async Task A_one_off_dated_before_this_period_is_refused()
    {
        var r = await User().PostJsonAsync("/me/bills", new { id = Guid.NewGuid(), name = "Old", expectedMinor = 1L, currency = "ZAR", varies = false, repeat = "once", dayOfMonth = (int?)null, onDate = new DateOnly(2026, 11, 30), today = Today });
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
    }

    [Fact]
    public async Task Another_users_bill_is_not_found()
    {
        var a = User();
        var b = User();
        var id = await AddAsync(a, Monthly(Guid.NewGuid(), "Rent", 600000, 1));

        Assert.Equal(HttpStatusCode.NotFound, (await b.PutJsonAsync($"/me/bills/{id}", new { name = "Mine now", expectedMinor = 1L, currency = "ZAR", varies = false, repeat = "monthly", dayOfMonth = 1, onDate = (DateOnly?)null, today = Today })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await b.PutJsonAsync($"/me/bills/{id}/payments/2026-12-01", new { actualMinor = 1L })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await b.DeleteAsync($"/me/bills/{id}/payments/2026-12-01", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await b.DeleteAsync($"/me/bills/{id}", null)).StatusCode);
        Assert.Empty((await ReadAsync(b)).Bills);

        var rent = Assert.Single((await ReadAsync(a)).Bills);
        Assert.Equal("Rent", rent.Name);
        Assert.False(rent.Paid);
    }

    [Fact]
    public async Task Deleted_bills_disappear()
    {
        var c = User();
        var id = await AddAsync(c, Monthly(Guid.NewGuid(), "Gym", 50000, 3));
        Assert.Equal(HttpStatusCode.NoContent, (await c.DeleteAsync($"/me/bills/{id}", null)).StatusCode);
        Assert.Empty((await ReadAsync(c)).Bills);
        Assert.Equal(HttpStatusCode.NotFound, (await c.DeleteAsync($"/me/bills/{id}", null)).StatusCode);
    }

    [Fact]
    public async Task Pay_can_be_cleared()
    {
        var c = User();
        await c.PutJsonAsync("/me/pay", new PayDto(1800000, "ZAR", 25));
        Assert.Equal(HttpStatusCode.NoContent, (await c.DeleteAsync("/me/pay", null)).StatusCode);
        Assert.Null((await ReadAsync(c)).Pay);
    }

    [Theory]
    [InlineData("amount")]
    [InlineData("name")]
    [InlineData("day")]
    [InlineData("currency")]
    [InlineData("far")]
    [InlineData("noday")]
    public async Task Invalid_bills_are_refused(string what)
    {
        var bill = what switch
        {
            "amount" => Monthly(Guid.NewGuid(), "Rent", 0, 1),
            "name" => Monthly(Guid.NewGuid(), " ", 600000, 1),
            "day" => Monthly(Guid.NewGuid(), "Rent", 600000, 32),
            "currency" => new { id = Guid.NewGuid(), name = "Rent", expectedMinor = 1L, currency = "XXX", varies = false, repeat = "monthly", dayOfMonth = (int?)1, onDate = (DateOnly?)null, today = Today },
            "far" => new { id = Guid.NewGuid(), name = "Trip", expectedMinor = 1L, currency = "ZAR", varies = false, repeat = "once", dayOfMonth = (int?)null, onDate = (DateOnly?)new DateOnly(2028, 1, 1), today = Today },
            _ => new { id = Guid.NewGuid(), name = "Rent", expectedMinor = 1L, currency = "ZAR", varies = false, repeat = "monthly", dayOfMonth = (int?)null, onDate = (DateOnly?)null, today = Today },
        };
        Assert.Equal(HttpStatusCode.BadRequest, (await User().PostJsonAsync("/me/bills", bill)).StatusCode);
    }

    [Theory]
    [InlineData("")]
    [InlineData("?today=")]
    [InlineData("?today=11-12-2026")]
    public async Task Reading_needs_a_valid_today(string query)
    {
        Assert.Equal(HttpStatusCode.BadRequest, (await User().GetAsync($"/me/personal{query}", Ct)).StatusCode);
    }

    [Fact]
    public async Task Invalid_pay_is_refused()
    {
        var c = User();
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PutJsonAsync("/me/pay", new PayDto(0, "ZAR", 25))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PutJsonAsync("/me/pay", new PayDto(100, "ZAR", 0))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PutJsonAsync("/me/pay", new PayDto(100, "XXX", 1))).StatusCode);
    }
}
