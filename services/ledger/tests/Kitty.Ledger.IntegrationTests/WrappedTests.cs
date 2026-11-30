using System.Net;
using System.Net.Http.Json;

namespace Kitty.Ledger.IntegrationTests;

public sealed record WrappedBigOneDto(string Description, MoneyDto Amount, string PaidBy, DateOnly Date);
public sealed record WrappedBankerDto(string Name, int Percent);
public sealed record WrappedCategoryDto(string Category, MoneyDto Total);
public sealed record WrappedDayDto(DateOnly Date, int Count);
public sealed record WrappedGroupDto(MoneyDto Total, int Count, int MemberCount, MoneyDto? PerPerson, WrappedBigOneDto? BigOne,
    WrappedBankerDto? Banker, WrappedCategoryDto? TopCategory, WrappedDayDto? BusiestDay);
public sealed record WrappedYouDto(MoneyDto Share, int Count);
public sealed record WrappedDto(string GroupName, DateOnly? From, DateOnly? To, DateOnly? FirstOn, DateOnly? LastOn, bool Empty,
    int ExcludedCount, WrappedGroupDto Group, WrappedYouDto You);

/// <summary>Kitty Wrapped's facts (phase 6c): the moments of a group's story for a date range.</summary>
[Collection(ApiCollection.Name)]
public class WrappedTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly DateOnly Oct = new(2026, 10, 10);
    private static readonly DateOnly Nov = new(2026, 11, 10);

    private async Task<(HttpClient Owner, Guid G, Guid Me, Guid Gran)> GroupAsync()
    {
        var owner = factory.NewUser("Owner");
        var g = await owner.CreateGroupAsync("Durban trip");
        var gran = await owner.AddPlaceholderAsync(g.Id, "Gran");
        return (owner, g.Id, g.Members[0].Id, gran.Id);
    }

    private static async Task<WrappedDto> WrappedAsync(HttpClient c, Guid g, string query = "") =>
        (await c.GetFromJsonAsync<WrappedDto>($"/groups/{g}/wrapped{query}", ApiClientExtensions.Json, Ct))!;

    [Fact]
    public async Task Wrapped_matches_the_spending_total()
    {
        var (owner, g, me, gran) = await GroupAsync();
        await owner.AddEqualAsync(g, 30000, me, [me, gran], on: Oct);
        await owner.AddEqualAsync(g, 10000, gran, [me, gran], on: Nov);

        var w = await WrappedAsync(owner, g);
        Assert.Equal("Durban trip", w.GroupName);
        Assert.False(w.Empty);
        Assert.Equal(40000, w.Group.Total.Minor);
        Assert.Matches(@"^R\s400,00$", w.Group.Total.Text);
        Assert.Equal((2, 2), (w.Group.Count, w.Group.MemberCount));
        Assert.Equal(20000, w.Group.PerPerson!.Minor);
        Assert.Equal("Owner", w.Group.BigOne!.PaidBy);
        Assert.Equal(new WrappedBankerDto("Owner", 75), w.Group.Banker);
        Assert.Equal((20000L, 2), (w.You.Share.Minor, w.You.Count));
    }

    [Fact]
    public async Task Dates_filter_and_first_last_on()
    {
        var (owner, g, me, gran) = await GroupAsync();
        await owner.AddEqualAsync(g, 30000, me, [me, gran], on: Oct);
        await owner.AddEqualAsync(g, 10000, gran, [me, gran], on: Nov);

        var all = await WrappedAsync(owner, g);
        Assert.Equal((Oct, Nov), (all.FirstOn, all.LastOn));
        var nov = await WrappedAsync(owner, g, "?from=2026-11-01&to=2026-11-30");
        Assert.Equal((new DateOnly(2026, 11, 1), new DateOnly(2026, 11, 30)), (nov.From, nov.To));
        Assert.Equal((10000L, 1), (nov.Group.Total.Minor, nov.Group.Count));
        var none = await WrappedAsync(owner, g, "?from=2025-01-01&to=2025-12-31");
        Assert.True(none.Empty);
        Assert.Null(none.Group.BigOne);
    }

    [Fact]
    public async Task From_after_to_is_rejected()
    {
        var (owner, g, _, _) = await GroupAsync();
        var r = await owner.GetAsync($"/groups/{g}/wrapped?from=2026-12-01&to=2026-11-01", Ct);
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Equal("validation_failed", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Non_member_gets_404()
    {
        var (_, g, _, _) = await GroupAsync();
        Assert.Equal(HttpStatusCode.NotFound, (await factory.NewUser("Outsider").GetAsync($"/groups/{g}/wrapped", Ct)).StatusCode);
    }

    [Fact]
    public async Task Deleted_expenses_and_settlements_do_not_count()
    {
        var (owner, g, me, gran) = await GroupAsync();
        await owner.AddEqualAsync(g, 30000, me, [me, gran], on: Oct);
        var gone = await owner.AddEqualAsync(g, 90000, me, [me, gran], on: Oct);
        (await owner.DeleteAsync($"/groups/{g}/expenses/{gone.Id}", key: null)).EnsureSuccessStatusCode();
        (await owner.PostJsonAsync($"/groups/{g}/settlements",
            new { id = Guid.NewGuid(), fromMemberId = gran, toMemberId = me, currency = "ZAR", amountMinor = 15000 })).EnsureSuccessStatusCode();

        var w = await WrappedAsync(owner, g);
        Assert.Equal((30000L, 1), (w.Group.Total.Minor, w.Group.Count));
    }
}
