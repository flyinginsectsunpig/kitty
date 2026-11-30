using System.Net;
using System.Net.Http.Json;

namespace Kitty.Ledger.IntegrationTests;

public sealed record SpinEntryDto(Guid MemberId, string DisplayName, int Tickets, double Chance);
public sealed record SpinPreviewDto(string Mode, List<SpinEntryDto> Entries);
public sealed record SpinDto(Guid Id, string Mode, List<SpinEntryDto> Entries, Guid WinnerMemberId, string WinnerDisplayName,
    Guid SpunByMemberId, string SpunByDisplayName, DateTimeOffset CreatedAt);

/// <summary>"Who pays?" (phase 6b): the ledger shows the chances, picks the winner and records it in the activity.</summary>
[Collection(ApiCollection.Name)]
public class SpinTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Owner pays R9 for all three, Gran pays R3 for Gran and Sam: Owner +600, Gran −150, Sam −450.</summary>
    private async Task<(HttpClient Owner, Guid G, Guid Me, Guid Gran, Guid Sam)> GroupAsync()
    {
        var owner = factory.NewUser("Owner");
        var g = await owner.CreateGroupAsync();
        var gran = await owner.AddPlaceholderAsync(g.Id, "Gran");
        var sam = await owner.AddPlaceholderAsync(g.Id, "Sam");
        var me = g.Members[0].Id;
        await owner.AddEqualAsync(g.Id, 900, me, [me, gran.Id, sam.Id]);
        await owner.AddEqualAsync(g.Id, 300, gran.Id, [gran.Id, sam.Id]);
        return (owner, g.Id, me, gran.Id, sam.Id);
    }

    private static string PreviewUrl(Guid g, string mode, params Guid[] members) =>
        $"/groups/{g}/spins/preview?mode={mode}" + string.Concat(members.Select(m => $"&memberIds={m}"));

    private static async Task<SpinPreviewDto> PreviewAsync(HttpClient c, Guid g, string mode, params Guid[] members) =>
        (await c.GetFromJsonAsync<SpinPreviewDto>(PreviewUrl(g, mode, members), ApiClientExtensions.Json, Ct))!;

    private static object Body(Guid id, string mode, IEnumerable<Guid> members, IEnumerable<SpinEntryDto> expected) => new
    {
        id, mode, memberIds = members.ToArray(),
        expectedTickets = expected.Select(e => new { memberId = e.MemberId, tickets = e.Tickets }).ToArray(),
    };

    private static async Task<List<ActivityDto>> SpinActivityAsync(HttpClient c, Guid g) =>
        (await c.GetFromJsonAsync<List<ActivityDto>>($"/groups/{g}/activity", ApiClientExtensions.Json, Ct))!
        .Where(a => a.EntityType == "spin").ToList();

    [Fact]
    public async Task Weighted_preview_gives_tickets_by_debt()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        var p = await PreviewAsync(owner, g, "weighted", me, gran, sam);

        Assert.Equal("weighted", p.Mode);
        var byId = p.Entries.ToDictionary(e => e.MemberId);
        Assert.Equal(1, byId[me].Tickets);
        Assert.Equal(4, byId[gran].Tickets);
        Assert.Equal(10, byId[sam].Tickets);
        Assert.InRange(p.Entries.Sum(e => e.Chance), 0.999, 1.001);
        Assert.Equal(["Owner", "Gran", "Sam"], new[] { byId[me], byId[gran], byId[sam] }.Select(e => e.DisplayName));
    }

    [Fact]
    public async Task Equal_preview_gives_one_each()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        var p = await PreviewAsync(owner, g, "equal", me, gran, sam);
        Assert.All(p.Entries, e => Assert.Equal(1, e.Tickets));
    }

    [Fact]
    public async Task Spin_records_one_activity_entry_and_picks_someone_in_it()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        var p = await PreviewAsync(owner, g, "weighted", me, gran, sam);

        var r = await owner.PostJsonAsync($"/groups/{g}/spins", Body(Guid.NewGuid(), "weighted", [me, gran, sam], p.Entries));
        Assert.Equal(HttpStatusCode.Created, r.StatusCode);
        var spin = await r.ReadAsync<SpinDto>();
        Assert.Contains(spin.WinnerMemberId, new[] { me, gran, sam });
        Assert.Equal(me, spin.SpunByMemberId);

        var entry = Assert.Single(await SpinActivityAsync(owner, g));
        Assert.Equal(spin.Id, entry.EntityId);
        Assert.Equal(spin.WinnerDisplayName, entry.After!.Value.GetProperty("winnerDisplayName").GetString());
    }

    [Fact]
    public async Task Stale_tickets_are_refused_and_nothing_is_recorded()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        var p = await PreviewAsync(owner, g, "weighted", me, gran, sam);
        await owner.AddEqualAsync(g, 3000, sam, [me, gran, sam]); // Sam is now owed; everyone's tickets move

        var r = await owner.PostJsonAsync($"/groups/{g}/spins", Body(Guid.NewGuid(), "weighted", [me, gran, sam], p.Entries));
        Assert.Equal(HttpStatusCode.Conflict, r.StatusCode);
        Assert.Equal("chances_changed", await r.ReadCodeAsync());
        Assert.Empty(await SpinActivityAsync(owner, g));
    }

    [Fact]
    public async Task Spin_needs_two_people()
    {
        var (owner, g, me, _, _) = await GroupAsync();
        var r = await owner.PostJsonAsync($"/groups/{g}/spins",
            Body(Guid.NewGuid(), "equal", [me], [new SpinEntryDto(me, "", 1, 1)]));
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Equal("validation_failed", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Spin_with_someone_outside_the_group_is_refused()
    {
        var (owner, g, me, _, _) = await GroupAsync();
        var stranger = Guid.NewGuid();
        var r = await owner.PostJsonAsync($"/groups/{g}/spins",
            Body(Guid.NewGuid(), "equal", [me, stranger], [new SpinEntryDto(me, "", 1, 0.5), new SpinEntryDto(stranger, "", 1, 0.5)]));
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Equal("member_not_in_group", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Same_spin_id_with_a_new_key_conflicts()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        var p = await PreviewAsync(owner, g, "equal", me, gran, sam);
        var id = Guid.NewGuid();
        Assert.Equal(HttpStatusCode.Created, (await owner.PostJsonAsync($"/groups/{g}/spins", Body(id, "equal", [me, gran, sam], p.Entries))).StatusCode);

        var again = await owner.PostJsonAsync($"/groups/{g}/spins", Body(id, "equal", [me, gran, sam], p.Entries));
        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal("already_exists", await again.ReadCodeAsync());
    }

    /// <summary>The repeat-spin check looks only at this group's activity (it filters on the indexed group id).</summary>
    [Fact]
    public async Task A_spin_id_used_in_another_group_is_not_a_repeat_here()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        var (other, g2, me2, gran2, sam2) = await GroupAsync();
        var id = Guid.NewGuid();
        var p1 = await PreviewAsync(owner, g, "equal", me, gran, sam);
        Assert.Equal(HttpStatusCode.Created, (await owner.PostJsonAsync($"/groups/{g}/spins", Body(id, "equal", [me, gran, sam], p1.Entries))).StatusCode);
        var p2 = await PreviewAsync(other, g2, "equal", me2, gran2, sam2);
        Assert.Equal(HttpStatusCode.Created, (await other.PostJsonAsync($"/groups/{g2}/spins", Body(id, "equal", [me2, gran2, sam2], p2.Entries))).StatusCode);
    }

    [Fact]
    public async Task Replaying_the_same_key_records_one_spin()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        var p = await PreviewAsync(owner, g, "weighted", me, gran, sam);
        var body = Body(Guid.NewGuid(), "weighted", [me, gran, sam], p.Entries);
        var key = Guid.NewGuid().ToString();

        var first = await (await owner.PostJsonAsync($"/groups/{g}/spins", body, key)).ReadAsync<SpinDto>();
        var second = await owner.PostJsonAsync($"/groups/{g}/spins", body, key);
        Assert.Equal(HttpStatusCode.Created, second.StatusCode);
        Assert.Equal(first.WinnerMemberId, (await second.ReadAsync<SpinDto>()).WinnerMemberId);
        Assert.Single(await SpinActivityAsync(owner, g));
    }

    [Fact]
    public async Task Weighted_ignores_a_foreign_expense_with_no_rate()
    {
        var (owner, g, me, gran, sam) = await GroupAsync();
        using (factory.Fx.GoDown())
            await owner.AddEqualAsync(g, 100000, me, [me, gran, sam], currency: "USD"); // saved with no rate

        var byId = (await PreviewAsync(owner, g, "weighted", me, gran, sam)).Entries.ToDictionary(e => e.MemberId, e => e.Tickets);
        Assert.Equal((1, 4, 10), (byId[me], byId[gran], byId[sam]));
    }

    [Fact]
    public async Task Non_member_cannot_preview_or_spin()
    {
        var (_, g, me, gran, _) = await GroupAsync();
        var outsider = factory.NewUser("Outsider");
        Assert.Equal(HttpStatusCode.NotFound, (await outsider.GetAsync(PreviewUrl(g, "equal", me, gran), Ct)).StatusCode);
        var r = await outsider.PostJsonAsync($"/groups/{g}/spins",
            Body(Guid.NewGuid(), "equal", [me, gran], [new SpinEntryDto(me, "", 1, 0.5), new SpinEntryDto(gran, "", 1, 0.5)]));
        Assert.Equal(HttpStatusCode.NotFound, r.StatusCode);
    }

    [Fact]
    public async Task Bad_mode_is_a_validation_error()
    {
        var (owner, g, me, gran, _) = await GroupAsync();
        var preview = await owner.GetAsync(PreviewUrl(g, "rigged", me, gran), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, preview.StatusCode);
        var r = await owner.PostJsonAsync($"/groups/{g}/spins",
            Body(Guid.NewGuid(), "rigged", [me, gran], [new SpinEntryDto(me, "", 1, 0.5), new SpinEntryDto(gran, "", 1, 0.5)]));
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Equal("validation_failed", await r.ReadCodeAsync());
    }
}
