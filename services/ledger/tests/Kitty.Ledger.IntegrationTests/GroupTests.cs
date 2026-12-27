using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Kitty.Ledger.Data;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Kitty.Ledger.IntegrationTests;

[Collection(ApiCollection.Name)]
public class GroupTests(LedgerApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Create_group_makes_creator_a_member()
    {
        var c = factory.NewUser("Thandi");
        var me = await c.MeAsync();
        var g = await c.CreateGroupAsync("Flat 4B");

        var member = Assert.Single(g.Members);
        Assert.Equal(me.Id, member.UserId);
        Assert.Equal("Thandi", member.DisplayName);
        Assert.False(member.IsPlaceholder);
        Assert.Equal("ZAR", g.BaseCurrency);
    }

    [Fact]
    public async Task Create_group_with_existing_id_returns_409()
    {
        var c = factory.NewUser();
        var id = Guid.NewGuid();
        (await c.PostJsonAsync("/groups", new { id, name = "One", baseCurrency = "ZAR" })).EnsureSuccessStatusCode();
        var r = await c.PostJsonAsync("/groups", new { id, name = "Two", baseCurrency = "ZAR" });
        Assert.Equal(HttpStatusCode.Conflict, r.StatusCode);
        Assert.Equal("already_exists", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Unsupported_base_currency_returns_400()
    {
        var r = await factory.NewUser().PostJsonAsync("/groups", new { id = Guid.NewGuid(), name = "X", baseCurrency = "XXX" });
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Equal("currency_unsupported", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Non_member_gets_404()
    {
        var owner = factory.NewUser();
        var g = await owner.CreateGroupAsync();
        var stranger = factory.NewUser("Eve");

        var get = await stranger.GetAsync($"/groups/{g.Id}", Ct);
        Assert.Equal(HttpStatusCode.NotFound, get.StatusCode);
        Assert.Equal("not_found", await get.ReadCodeAsync());

        var add = await stranger.PostJsonAsync($"/groups/{g.Id}/members", new { displayName = "Sneaky" });
        Assert.Equal(HttpStatusCode.NotFound, add.StatusCode);
    }

    [Fact]
    public async Task Group_list_only_shows_my_groups()
    {
        var a = factory.NewUser();
        var b = factory.NewUser();
        var mine = await a.CreateGroupAsync("Mine");
        await b.CreateGroupAsync("Theirs");

        var list = (await a.GetFromJsonAsync<List<GroupSummaryDto>>("/groups", Ct))!;
        Assert.Equal([mine.Id], list.Select(g => g.Id));
        Assert.Equal(1, list[0].MemberCount);
        Assert.InRange(list[0].CreatedAt, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddMinutes(1));
    }

    [Fact]
    public async Task Rename_group()
    {
        var c = factory.NewUser();
        var g = await c.CreateGroupAsync("Old");
        var r = await c.PatchJsonAsync($"/groups/{g.Id}", new { name = "  New name  " });
        Assert.Equal("New name", (await r.ReadAsync<GroupDto>()).Name);
    }

    [Fact]
    public async Task Edit_placeholder_and_own_payment_details_but_not_other_users()
    {
        var owner = factory.NewUser("Owner");
        var g = await owner.CreateGroupAsync();
        var gran = await owner.AddPlaceholderAsync(g.Id, "Gran");
        var friend = factory.NewUser("Friend");
        var joined = await friend.JoinAsync(owner, g.Id);
        var friendMember = joined.Members.Single(m => m.DisplayName == "Friend");
        var ownerMember = joined.Members.Single(m => m.DisplayName == "Owner");

        var editGran = await owner.PatchJsonAsync($"/groups/{g.Id}/members/{gran.Id}", new { displayName = "Granny" });
        Assert.Equal("Granny", (await editGran.ReadAsync<MemberDto>()).DisplayName);

        var editOwn = await friend.PatchJsonAsync($"/groups/{g.Id}/members/{friendMember.Id}", new { paymentDetails = "PayShap 082 000 0000" });
        Assert.Equal("PayShap 082 000 0000", (await editOwn.ReadAsync<MemberDto>()).PaymentDetails);

        var editOther = await friend.PatchJsonAsync($"/groups/{g.Id}/members/{ownerMember.Id}", new { displayName = "Hacked" });
        Assert.Equal(HttpStatusCode.NotFound, editOther.StatusCode);
    }

    [Fact]
    public async Task Nobody_can_set_payment_details_for_a_placeholder()
    {
        // Otherwise a member could put their own bank details on "Gran" and redirect settle-ups.
        var owner = factory.NewUser("Owner");
        var g = await owner.CreateGroupAsync();
        var gran = await owner.AddPlaceholderAsync(g.Id, "Gran");

        var r = await owner.PatchJsonAsync($"/groups/{g.Id}/members/{gran.Id}", new { paymentDetails = "Owner's account 123" });
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Equal("validation_failed", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Every_mutation_writes_an_audit_entry()
    {
        var c = factory.NewUser();
        var g = await c.CreateGroupAsync();
        await c.AddPlaceholderAsync(g.Id, "Gran");
        (await c.PatchJsonAsync($"/groups/{g.Id}", new { name = "Renamed" })).EnsureSuccessStatusCode();

        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var actions = await db.AuditEntries.Where(a => a.GroupId == g.Id).OrderBy(a => a.At)
            .Select(a => a.EntityType + ":" + a.Action).ToListAsync(Ct);
        Assert.Equal(["group:created", "member:created", "member:created", "group:updated"], actions);
    }

    private static async Task<GroupDto> CreateWithColourAsync(HttpClient c, string? colour)
    {
        var r = await c.PostJsonAsync("/groups", new { id = Guid.NewGuid(), name = "Flat", baseCurrency = "ZAR", colour });
        r.EnsureSuccessStatusCode();
        return await r.ReadAsync<GroupDto>();
    }

    private async Task<List<GroupSummaryDto>> ListAsync(HttpClient c) => (await c.GetFromJsonAsync<List<GroupSummaryDto>>("/groups", Ct))!;

    [Fact]
    public async Task A_group_keeps_the_colour_it_was_made_with()
    {
        var c = factory.NewUser();
        var made = await CreateWithColourAsync(c, "teal");
        Assert.Equal("teal", made.Colour);
        Assert.Equal("teal", (await c.GetFromJsonAsync<GroupDto>($"/groups/{made.Id}", Ct))!.Colour);
        Assert.Equal("teal", Assert.Single(await ListAsync(c)).Colour);
    }

    [Fact]
    public async Task A_group_made_without_a_colour_has_none()
    {
        var c = factory.NewUser();
        var g = await c.CreateGroupAsync(); // the old app's request: id, name, baseCurrency
        Assert.Null(g.Colour);
        Assert.Null((await c.GetFromJsonAsync<GroupDto>($"/groups/{g.Id}", Ct))!.Colour);
        Assert.Null(Assert.Single(await ListAsync(c)).Colour);
    }

    [Fact]
    public async Task The_colour_changes_without_the_name()
    {
        var c = factory.NewUser();
        var g = await CreateWithColourAsync(c, "teal");
        var r = await c.PatchJsonAsync($"/groups/{g.Id}", new { colour = "pink" });
        r.EnsureSuccessStatusCode();
        var updated = await r.ReadAsync<GroupDto>();
        Assert.Equal("Flat", updated.Name);
        Assert.Equal("pink", updated.Colour);
        Assert.Equal("pink", Assert.Single(await ListAsync(c)).Colour);
    }

    [Fact]
    public async Task Renaming_keeps_the_colour()
    {
        var c = factory.NewUser();
        var g = await CreateWithColourAsync(c, "teal");
        var r = await c.PatchJsonAsync($"/groups/{g.Id}", new { name = "New" }); // the old app sends only the name
        var updated = await r.ReadAsync<GroupDto>();
        Assert.Equal("New", updated.Name);
        Assert.Equal("teal", updated.Colour);
    }

    [Theory, InlineData("red"), InlineData("SKY"), InlineData("")]
    public async Task Any_other_colour_is_refused(string colour)
    {
        var c = factory.NewUser();
        var post = await c.PostJsonAsync("/groups", new { id = Guid.NewGuid(), name = "X", baseCurrency = "ZAR", colour });
        Assert.Equal(HttpStatusCode.BadRequest, post.StatusCode);
        Assert.Equal("validation_failed", await post.ReadCodeAsync());
        Assert.Empty(await ListAsync(c));

        var g = await CreateWithColourAsync(c, "teal");
        var patch = await c.PatchJsonAsync($"/groups/{g.Id}", new { name = "Changed", colour });
        Assert.Equal(HttpStatusCode.BadRequest, patch.StatusCode);
        Assert.Equal("validation_failed", await patch.ReadCodeAsync());
        var after = (await c.GetFromJsonAsync<GroupDto>($"/groups/{g.Id}", Ct))!;
        Assert.Equal(("Flat", "teal"), (after.Name, after.Colour));
    }

    [Fact]
    public async Task Changing_nothing_is_refused()
    {
        var c = factory.NewUser();
        var g = await c.CreateGroupAsync();
        var r = await c.PatchJsonAsync($"/groups/{g.Id}", new { });
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Equal("validation_failed", await r.ReadCodeAsync());
    }

    [Fact]
    public async Task Sending_the_values_it_already_has_changes_nothing_and_writes_no_activity()
    {
        var c = factory.NewUser();
        var g = await CreateWithColourAsync(c, "teal");
        var r = await c.PatchJsonAsync($"/groups/{g.Id}", new { name = "Flat", colour = "teal" });
        r.EnsureSuccessStatusCode();
        Assert.Equal("teal", (await r.ReadAsync<GroupDto>()).Colour);

        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        Assert.Empty(await db.AuditEntries.Where(a => a.GroupId == g.Id && a.EntityType == "group" && a.Action == "updated").ToListAsync(Ct));
    }

    // The column is jsonb, which adds spaces.
    private static string Compact(string? json) => System.Text.Json.JsonSerializer.Serialize(System.Text.Json.JsonDocument.Parse(json!).RootElement);

    [Fact]
    public async Task The_activity_says_only_what_changed()
    {
        var c = factory.NewUser();
        var g = await CreateWithColourAsync(c, "teal");
        (await c.PatchJsonAsync($"/groups/{g.Id}", new { colour = "pink" })).EnsureSuccessStatusCode();

        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        var entry = await db.AuditEntries.Where(a => a.GroupId == g.Id && a.EntityType == "group").OrderByDescending(a => a.At).FirstAsync(Ct);
        Assert.Equal("updated", entry.Action);
        Assert.Equal("""{"colour":"teal"}""", Compact(entry.Before));
        Assert.Equal("""{"colour":"pink"}""", Compact(entry.After));
    }

    private const string PlanMonth = "2026-12";
    private static string PlanPath(Guid g) => $"/groups/{g}/planning";

    private static async Task<PlanDto> ReadPlanAsync(HttpClient c, Guid g) =>
        await (await c.GetAsync(PlanPath(g) + "?month=" + PlanMonth, Ct)).ReadAsync<PlanDto>();

    private static PlanCommand Plan(PlanDto p, string action, Guid? item = null, long minor = 0, Guid? member = null) =>
        new(Guid.NewGuid(), p.Version, PlanMonth, action, item, "Holiday", "other", minor, MemberId: member, Date: new(2026, 12, 1));

    private static async Task<PlanDto> RunPlanAsync(HttpClient c, Guid g, string action, Guid? item = null, long minor = 0, Guid? member = null)
    {
        var r = await c.PostJsonAsync(PlanPath(g), Plan(await ReadPlanAsync(c, g), action, item, minor, member));
        Assert.True(r.IsSuccessStatusCode, action + " " + r.StatusCode + " " + (r.IsSuccessStatusCode ? "" : await r.Content.ReadAsStringAsync(Ct)));
        return await r.ReadAsync<PlanDto>();
    }

    // Read from the JSON itself, so these checks don't depend on the shape of the test DTOs.
    private static (string Kind, Guid? Coordinator) KindOf(JsonElement g) =>
        (g.GetProperty("kind").GetString()!,
            g.TryGetProperty("coordinatorMemberId", out var id) && id.ValueKind != JsonValueKind.Null ? id.GetGuid() : (Guid?)null);

    private static async Task<(string Kind, Guid? Coordinator)> KindAsync(HttpResponseMessage r)
    {
        var body = await r.Content.ReadAsStringAsync(Ct);
        Assert.True(r.IsSuccessStatusCode, r.StatusCode + " " + body);
        using var json = JsonDocument.Parse(body);
        return KindOf(json.RootElement);
    }

    private static async Task<(string Kind, Guid? Coordinator)> GetKindAsync(HttpClient c, Guid g) =>
        await KindAsync(await c.GetAsync($"/groups/{g}", Ct));

    private static async Task<(Guid Id, Guid Me)> CreateKindAsync(HttpClient c, string kind)
    {
        var r = await c.PostJsonAsync("/groups", new { id = Guid.NewGuid(), name = "Flat", baseCurrency = "ZAR", kind });
        Assert.Equal(HttpStatusCode.Created, r.StatusCode);
        var g = await r.ReadAsync<GroupDto>();
        return (g.Id, Assert.Single(g.Members).Id);
    }

    [Fact]
    public async Task A_group_made_without_a_kind_is_casual_with_no_coordinator()
    {
        var c = factory.NewUser();
        var g = await c.CreateGroupAsync(); // the old app's request: no kind
        Assert.Equal(("casual", (Guid?)null), await GetKindAsync(c, g.Id));
        using var list = JsonDocument.Parse(await c.GetStringAsync("/groups", Ct));
        Assert.Equal(("casual", (Guid?)null), KindOf(Assert.Single(list.RootElement.EnumerateArray())));
        Assert.False((await ReadPlanAsync(c, g.Id)).Household);
    }

    [Fact]
    public async Task A_group_made_as_a_household_is_run_by_its_creator()
    {
        var c = factory.NewUser();
        var (g, me) = await CreateKindAsync(c, "household");
        Assert.Equal(("household", (Guid?)me), await GetKindAsync(c, g));
        using var list = JsonDocument.Parse(await c.GetStringAsync("/groups", Ct));
        Assert.Equal(("household", (Guid?)me), KindOf(Assert.Single(list.RootElement.EnumerateArray())));
        var plan = await ReadPlanAsync(c, g);
        Assert.True(plan.Household);
        Assert.Equal(me, plan.CoordinatorId);
    }

    [Theory, InlineData("party"), InlineData("Household"), InlineData("")]
    public async Task Any_other_kind_is_refused(string kind)
    {
        var c = factory.NewUser();
        var post = await c.PostJsonAsync("/groups", new { id = Guid.NewGuid(), name = "X", baseCurrency = "ZAR", kind });
        Assert.Equal(HttpStatusCode.BadRequest, post.StatusCode);
        Assert.Equal("validation_failed", await post.ReadCodeAsync());
        Assert.Empty(await ListAsync(c));

        var g = await CreateWithColourAsync(c, "teal");
        var patch = await c.PatchJsonAsync($"/groups/{g.Id}", new { name = "Changed", kind });
        Assert.Equal(HttpStatusCode.BadRequest, patch.StatusCode);
        Assert.Equal("validation_failed", await patch.ReadCodeAsync());
        Assert.Equal("Flat", (await c.GetFromJsonAsync<GroupDto>($"/groups/{g.Id}", Ct))!.Name);
        Assert.Equal(("casual", (Guid?)null), await GetKindAsync(c, g.Id));
    }

    [Fact]
    public async Task Only_the_creator_can_make_a_household_and_becomes_its_coordinator()
    {
        var owner = factory.NewUser("Owner");
        var friend = factory.NewUser("Friend");
        var g = await owner.CreateGroupAsync();
        var ownerMember = (await friend.JoinAsync(owner, g.Id)).Members.Single(m => m.DisplayName == "Owner").Id;

        var refused = await friend.PatchJsonAsync($"/groups/{g.Id}", new { kind = "household" });
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.Equal("validation_failed", await refused.ReadCodeAsync());
        Assert.Equal(("casual", (Guid?)null), await GetKindAsync(owner, g.Id));

        Assert.Equal(("household", (Guid?)ownerMember), await KindAsync(await owner.PatchJsonAsync($"/groups/{g.Id}", new { kind = "household" })));
        var plan = await ReadPlanAsync(friend, g.Id);
        Assert.True(plan.Household);
        Assert.Equal(ownerMember, plan.CoordinatorId);
    }

    [Fact]
    public async Task Only_the_coordinator_can_switch_a_household_back_or_edit_it()
    {
        var owner = factory.NewUser("Owner");
        var friend = factory.NewUser("Friend");
        var g = await owner.CreateGroupAsync();
        var friendMember = (await friend.JoinAsync(owner, g.Id)).Members.Single(m => m.DisplayName == "Friend").Id;
        (await owner.PatchJsonAsync($"/groups/{g.Id}", new { kind = "household" })).EnsureSuccessStatusCode();

        Assert.Equal(HttpStatusCode.NotFound, (await friend.PatchJsonAsync($"/groups/{g.Id}", new { kind = "casual" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await friend.PatchJsonAsync($"/groups/{g.Id}", new { name = "Mine" })).StatusCode);

        await RunPlanAsync(owner, g.Id, "transfer", member: friendMember);
        Assert.Equal(("household", (Guid?)friendMember), await GetKindAsync(owner, g.Id));
        // The creator handed the household over, so switching back is no longer theirs to do.
        Assert.Equal(HttpStatusCode.NotFound, (await owner.PatchJsonAsync($"/groups/{g.Id}", new { kind = "casual" })).StatusCode);
        Assert.Equal(("casual", (Guid?)null), await KindAsync(await friend.PatchJsonAsync($"/groups/{g.Id}", new { kind = "casual" })));

        // Casual again: anyone edits, but only the creator makes a household.
        (await owner.PatchJsonAsync($"/groups/{g.Id}", new { name = "Ours" })).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.BadRequest, (await friend.PatchJsonAsync($"/groups/{g.Id}", new { kind = "household" })).StatusCode);
    }

    [Theory]
    [InlineData("goal", "contribute", "withdraw")]
    [InlineData("collection", "deposit", "refund")]
    public async Task Leaving_a_household_is_refused_while_any_fund_holds_money_even_a_closed_one(string kind, string deposit, string withdrawal)
    {
        var c = factory.NewUser("Coordinator");
        var (g, me) = await CreateKindAsync(c, "household");
        var item = (await RunPlanAsync(c, g, kind, minor: 500)).Items.Single().Id;
        await RunPlanAsync(c, g, deposit, item, 200);

        await RefusedAsync();
        await CloseAsync(true);
        await RefusedAsync();
        await CloseAsync(false);

        await RunPlanAsync(c, g, withdrawal, item, 200, me);
        Assert.Equal(("casual", (Guid?)null), await KindAsync(await c.PatchJsonAsync($"/groups/{g}", new { kind = "casual" })));

        async Task RefusedAsync()
        {
            var r = await c.PatchJsonAsync($"/groups/{g}", new { name = "Renamed", kind = "casual" });
            Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
            Assert.Equal("validation_failed", await r.ReadCodeAsync());
            Assert.Equal("Flat", (await c.GetFromJsonAsync<GroupDto>($"/groups/{g}", Ct))!.Name);
            Assert.Equal(("household", (Guid?)me), await GetKindAsync(c, g));
        }

        // No command closes a fund that still holds money, so set the flag directly to cover that boundary.
        async Task CloseAsync(bool closed)
        {
            await using var scope = factory.Services.CreateAsyncScope();
            await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().PlanRecords.Where(i => i.Id == item)
                .ExecuteUpdateAsync(u => u.SetProperty(i => i.Cancelled, closed), Ct);
        }
    }

    [Fact]
    public async Task Pledges_alone_do_not_block_leaving_a_household()
    {
        var c = factory.NewUser();
        var (g, _) = await CreateKindAsync(c, "household");
        var goal = (await RunPlanAsync(c, g, "goal", minor: 500)).Items.Single().Id;
        await RunPlanAsync(c, g, "pledge", goal, 300);
        Assert.Equal(("casual", (Guid?)null), await KindAsync(await c.PatchJsonAsync($"/groups/{g}", new { kind = "casual" })));
    }

    [Fact]
    public async Task Switching_back_and_forth_keeps_everything_and_retires_stale_plans_and_invites()
    {
        var owner = factory.NewUser("Owner");
        var g = await CreateWithColourAsync(owner, "teal");
        var p = await RunPlanAsync(owner, g.Id, "bill", minor: 9000);
        var invite = await owner.CreateInviteAsync(g.Id);
        var stale = await ReadPlanAsync(owner, g.Id);

        foreach (var kind in new[] { "household", "casual", "household" })
            (await owner.PatchJsonAsync($"/groups/{g.Id}", new { kind })).EnsureSuccessStatusCode();

        Assert.Equal(HttpStatusCode.Conflict, (await owner.PostJsonAsync(PlanPath(g.Id), Plan(stale, "bill", minor: 100))).StatusCode);
        var accept = await factory.NewUser("Outsider").PostJsonAsync($"/invites/{invite.Token}/accept", new { });
        Assert.Equal(HttpStatusCode.Conflict, accept.StatusCode);
        Assert.Equal("invite_expired", await accept.ReadCodeAsync());

        var after = await ReadPlanAsync(owner, g.Id);
        Assert.Equal(stale.Version + 3, after.Version);
        Assert.Equal(p.Items.Select(i => (i.Id, i.AmountMinor)), after.Items.Select(i => (i.Id, i.AmountMinor)));
        Assert.Equal(p.Activity.Select(e => e.Id), after.Activity.Select(e => e.Id));
        var group = (await owner.GetFromJsonAsync<GroupDto>($"/groups/{g.Id}", Ct))!;
        Assert.Equal(("Flat", "teal"), (group.Name, group.Colour));
        Assert.Equal(g.Members.Select(m => m.Id), group.Members.Select(m => m.Id));
        Assert.Equal(("household", (Guid?)Assert.Single(g.Members).Id), await GetKindAsync(owner, g.Id));
    }

    [Fact]
    public async Task The_activity_records_the_kind_before_and_after_each_switch()
    {
        var c = factory.NewUser();
        var g = await c.CreateGroupAsync();
        foreach (var kind in new[] { "household", "household", "casual" }) // the repeat changes nothing
            (await c.PatchJsonAsync($"/groups/{g.Id}", new { kind })).EnsureSuccessStatusCode();

        using var scope = factory.Services.CreateScope();
        var entries = await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().AuditEntries
            .Where(a => a.GroupId == g.Id && a.EntityType == "group" && a.Action == "updated").OrderBy(a => a.At).ToListAsync(Ct);
        Assert.Equal(new[]
        {
            ("""{"kind":"casual"}""", """{"kind":"household"}"""),
            ("""{"kind":"household"}""", """{"kind":"casual"}"""),
        }, entries.Select(e => (Compact(e.Before), Compact(e.After))));
    }

    [Fact]
    public async Task The_planning_household_command_still_makes_the_group_a_household()
    {
        var c = factory.NewUser();
        var g = await c.CreateGroupAsync();
        var p = await RunPlanAsync(c, g.Id, "household");
        Assert.True(p.Household);
        Assert.Equal(p.MeId, p.CoordinatorId);
        Assert.Equal(("household", (Guid?)p.MeId), await GetKindAsync(c, g.Id));
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(PlanPath(g.Id), Plan(p, "household"))).StatusCode);

        using var scope = factory.Services.CreateScope();
        var entry = await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().AuditEntries
            .SingleAsync(a => a.GroupId == g.Id && a.EntityType == "group" && a.Action == "updated", Ct);
        Assert.Equal(("""{"kind":"casual"}""", """{"kind":"household"}"""), (Compact(entry.Before), Compact(entry.After)));
    }
}
