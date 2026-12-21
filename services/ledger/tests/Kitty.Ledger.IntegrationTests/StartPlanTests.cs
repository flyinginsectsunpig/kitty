using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Kitty.Ledger.Data;
using Kitty.Ledger.Features.Planning;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Started = Kitty.Ledger.Features.Groups.GroupWithPlanDto;

namespace Kitty.Ledger.IntegrationTests;

/// <summary>POST /groups/with-plan: a new group and its first typed plan, made together or not at all.</summary>
[Collection(ApiCollection.Name)]
public class StartPlanTests(LedgerApiFactory factory)
{
    private const string Url = "/groups/with-plan";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    // The ledger's planning day runs at UTC+2.
    private static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow.AddHours(2));
    // The shared client options read enums as numbers; the ledger writes them as camelCase names.
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };

    private static async Task<T> Body<T>(HttpResponseMessage r) => (await r.Content.ReadFromJsonAsync<T>(Wire, Ct))!;

    private static async Task<Started> Expect(HttpResponseMessage r)
    {
        Assert.True(r.StatusCode == HttpStatusCode.Created, r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));
        return await Body<Started>(r);
    }

    /// <summary>A first plan of the kind asked for, with what that kind needs; keys are as the wire spells them.</summary>
    private static Dictionary<string, object?> Plan(Guid id, string kind)
    {
        var plan = new Dictionary<string, object?> { ["id"] = id, ["version"] = 0, ["kind"] = kind, ["title"] = "First", ["category"] = "other" };
        switch (kind)
        {
            case "bill": plan["targetMinor"] = 120000L; plan["dueOn"] = Today.AddDays(5); break;
            case "budget": plan["targetMinor"] = 300000L; break;
            case "pot": plan["askPerMemberMinor"] = 5000L; break;
        }
        return plan;
    }

    private static object Request(Guid group, Dictionary<string, object?> plan, string groupKind = "casual", string currency = "ZAR") =>
        new { group = new { id = group, name = "Flat 4B", baseCurrency = currency, kind = groupKind }, plan };

    /// <summary>Every row a new group and its plan make: group, members, audit entries, board, plans, plan operations.</summary>
    private async Task<int[]> Rows(Guid group, Guid? plan = null)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
        return
        [
            await db.Groups.CountAsync(g => g.Id == group, Ct),
            await db.Members.CountAsync(m => m.GroupId == group, Ct),
            await db.AuditEntries.CountAsync(a => a.GroupId == group, Ct),
            await db.PlanBoards.CountAsync(b => b.GroupId == group, Ct),
            await db.PlanRecords.CountAsync(p => p.GroupId == group || p.Id == plan, Ct),
            await db.PlanEntries.CountAsync(e => e.GroupId == group || e.Id == plan, Ct),
        ];
    }

    private static readonly int[] Made = [1, 1, 2, 1, 1, 1];
    private static readonly int[] Nothing = [0, 0, 0, 0, 0, 0];

    [Theory]
    [InlineData("bill", PlanResourceKind.Bill, "bill")]
    [InlineData("budget", PlanResourceKind.Budget, "budget")]
    [InlineData("pot", PlanResourceKind.Pot, "collection")]
    [InlineData("list", PlanResourceKind.List, "list")]
    public async Task Each_kind_starts_with_its_new_group_in_one_request(string kind, PlanResourceKind expected, string action)
    {
        var c = factory.NewUser("Starter");
        var me = await c.MeAsync();
        var (g, p) = (Guid.NewGuid(), Guid.NewGuid());

        var r = await c.PostJsonAsync(Url, Request(g, Plan(p, kind)));
        var started = await Expect(r);
        Assert.Equal($"/groups/{g}", r.Headers.Location?.OriginalString);
        Assert.Contains("no-store", r.Headers.CacheControl?.ToString());

        Assert.Equal((g, "Flat 4B", "ZAR", "casual"), (started.Group.Id, started.Group.Name, started.Group.BaseCurrency, started.Group.Kind));
        Assert.Null(started.Group.CoordinatorMemberId);
        var member = Assert.Single(started.Group.Members);
        Assert.Equal((Guid?)me.Id, member.UserId);

        Assert.Equal((1, member.Id, p, expected), (started.Plan.Version, started.Plan.MeId, started.Plan.Plan.Id, started.Plan.Plan.Kind));
        // The creator holds a new pot; nothing else has a holder.
        Assert.Equal(kind == "pot" ? member.Id : (Guid?)null, started.Plan.Plan.HolderId);
        var created = Assert.Single(started.Plan.Activity);
        Assert.Equal((action, member.Id, (Guid?)p), (created.Action, created.ActorId, created.ItemId));

        // The group and its plan read back as any other.
        var plans = await Body<PlanResourceListDto>(await c.GetAsync($"/groups/{g}/plans", Ct));
        Assert.Equal(1, plans.Version);
        Assert.Equal(p, Assert.Single(plans.Plans).Id);
        Assert.Equal(HttpStatusCode.OK, (await c.GetAsync($"/groups/{g}", Ct)).StatusCode);
        Assert.Equal(Made, await Rows(g, p));

        using var scope = factory.Services.CreateScope();
        var audit = await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().AuditEntries.AsNoTracking()
            .Where(a => a.GroupId == g).OrderBy(a => a.EntityType).Select(a => new { a.EntityType, a.EntityId, a.Action, a.ActorUserId })
            .ToListAsync(Ct);
        Assert.Equal(new[] { ("group", g, "created", me.Id), ("member", member.Id, "created", me.Id) },
            audit.Select(a => (a.EntityType, a.EntityId, a.Action, a.ActorUserId)).ToArray());
    }

    [Fact]
    public async Task A_household_starts_with_its_creator_as_coordinator_and_pot_holder()
    {
        var c = factory.NewUser("Coordinator");
        var me = await c.MeAsync();
        var (g, p) = (Guid.NewGuid(), Guid.NewGuid());
        var plan = Plan(p, "pot");
        plan["targetMinor"] = 50000L;

        var started = await Expect(await c.PostJsonAsync(Url, Request(g, plan, "household")));
        var member = Assert.Single(started.Group.Members);
        Assert.Equal(("household", (Guid?)member.Id), (started.Group.Kind, started.Group.CoordinatorMemberId));
        Assert.Equal(((Guid?)member.Id, (PotCustody?)PotCustody.Holder, (long?)50000),
            (started.Plan.Plan.HolderId, started.Plan.Plan.Custody, started.Plan.Plan.TargetMinor));

        var plans = await Body<PlanResourceListDto>(await c.GetAsync($"/groups/{g}/plans", Ct));
        Assert.True(plans.Household);
        Assert.Equal((Guid?)member.Id, plans.CoordinatorId);
        Assert.Equal(Made, await Rows(g, p));

        // Only the coordinator edits a household, and the creator is that coordinator. The rename is audited like any other.
        var renamed = await c.PatchJsonAsync($"/groups/{g}", new { name = "Flat 5C" });
        Assert.Equal(HttpStatusCode.OK, renamed.StatusCode);
        Assert.Equal("Flat 5C", (await Body<Kitty.Ledger.Features.Groups.GroupDto>(renamed)).Name);
        Assert.Equal(new[] { 1, 1, 3, 1, 1, 1 }, await Rows(g, p));

        using var scope = factory.Services.CreateScope();
        var audit = await scope.ServiceProvider.GetRequiredService<LedgerDbContext>().AuditEntries.AsNoTracking()
            .Where(a => a.GroupId == g).OrderBy(a => a.EntityType).ThenBy(a => a.Action)
            .Select(a => new { a.EntityType, a.EntityId, a.Action, a.ActorUserId })
            .ToListAsync(Ct);
        Assert.Equal(new[] { ("group", g, "created", me.Id), ("group", g, "updated", me.Id), ("member", member.Id, "created", me.Id) },
            audit.Select(a => (a.EntityType, a.EntityId, a.Action, a.ActorUserId)).ToArray());
    }

    [Fact]
    public async Task Without_a_token_nothing_is_made()
    {
        var (g, p) = (Guid.NewGuid(), Guid.NewGuid());
        var r = await factory.CreateClient().PostJsonAsync(Url, Request(g, Plan(p, "bill")));
        Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);
        Assert.Equal(Nothing, await Rows(g, p));
    }

    public static TheoryData<string> Refusals => new()
    {
        "no kind", "holder", "version", "list with target", "zero target", "blank title", "unknown category",
        "monthly without due date", "until without end", "ends before month", "negative ask", "unsupported currency", "no plan",
    };

    [Theory]
    [MemberData(nameof(Refusals))]
    public async Task A_refused_request_leaves_no_group_or_residue(string refusal)
    {
        var c = factory.NewUser("Refused");
        var (g, p) = (Guid.NewGuid(), Guid.NewGuid());
        var plan = Plan(p, refusal switch
        {
            "holder" or "negative ask" => "pot", "list with target" => "list", "until without end" or "ends before month" => "budget",
            _ => "bill"
        });
        var currency = "ZAR";
        switch (refusal)
        {
            case "no kind": plan["kind"] = null; break;
            // The creator's member ID is made by the request, so any holder sent is someone else.
            case "holder": plan["holderId"] = (await c.MeAsync()).Id; break;
            case "version": plan["version"] = 1; break;
            case "list with target": plan["targetMinor"] = 100L; break;
            case "zero target": plan["targetMinor"] = 0L; break;
            // These pass the route's own checks and are refused by the plan writer, after the group is staged.
            case "blank title": plan["title"] = "   "; break;
            case "unknown category": plan["category"] = "nope"; break;
            case "monthly without due date": plan.Remove("dueOn"); plan["monthly"] = true; break;
            case "until without end": plan["budgetPeriod"] = "until"; break;
            case "ends before month": plan["budgetPeriod"] = "until"; plan["budgetEndsOn"] = Today.AddMonths(-2); break;
            case "negative ask": plan["askPerMemberMinor"] = -1L; break;
            case "unsupported currency": currency = "XXX"; break;
        }
        object body = refusal == "no plan"
            ? new { group = new { id = g, name = "Flat 4B", baseCurrency = currency } }
            : Request(g, plan, currency: currency);

        var r = await c.PostJsonAsync(Url, body);
        Assert.True(r.StatusCode == HttpStatusCode.BadRequest, refusal + ": " + r.StatusCode + " " + await r.Content.ReadAsStringAsync(Ct));
        Assert.Equal(Nothing, await Rows(g, p));
        Assert.Equal(HttpStatusCode.NotFound, (await c.GetAsync($"/groups/{g}", Ct)).StatusCode);
        Assert.Empty(await c.GetFromJsonAsync<List<GroupSummaryDto>>("/groups", Ct) ?? []);

        // Nothing was held back either: the same IDs, put right, make the group and plan.
        await Expect(await c.PostJsonAsync(Url, Request(g, Plan(p, "bill"))));
        Assert.Equal(Made, await Rows(g, p));
    }

    [Fact]
    public async Task A_replay_returns_the_first_reply_and_makes_nothing_more()
    {
        var c = factory.NewUser("Retrier");
        var (g, p) = (Guid.NewGuid(), Guid.NewGuid());
        var key = Guid.NewGuid().ToString();
        var body = Request(g, Plan(p, "pot"));

        var first = await c.PostJsonAsync(Url, body, key);
        await Expect(first);
        var text = await first.Content.ReadAsStringAsync(Ct);

        var replay = await c.PostJsonAsync(Url, body, key);
        Assert.Equal(HttpStatusCode.Created, replay.StatusCode);
        Assert.Equal("true", replay.Headers.GetValues("Idempotent-Replayed").Single());
        Assert.Equal(text, await replay.Content.ReadAsStringAsync(Ct));
        Assert.Equal(Made, await Rows(g, p));
    }

    [Fact]
    public async Task A_changed_request_under_the_same_key_or_the_same_request_under_a_new_key_is_refused()
    {
        var c = factory.NewUser("Changer");
        var (g, p) = (Guid.NewGuid(), Guid.NewGuid());
        var key = Guid.NewGuid().ToString();
        var body = Request(g, Plan(p, "budget"));
        await Expect(await c.PostJsonAsync(Url, body, key));

        var changed = Plan(p, "budget");
        changed["title"] = "Second";
        var reused = await c.PostJsonAsync(Url, Request(g, changed), key);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, reused.StatusCode);
        Assert.Equal("idempotency_key_reused", await reused.ReadCodeAsync());

        var again = await c.PostJsonAsync(Url, body);
        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal("already_exists", await again.ReadCodeAsync());

        Assert.Equal(Made, await Rows(g, p));
        Assert.Equal("First", Assert.Single((await Body<PlanResourceListDto>(await c.GetAsync($"/groups/{g}/plans", Ct))).Plans).Title);
    }

    [Fact]
    public async Task Another_groups_or_plans_IDs_are_refused_and_nothing_is_made()
    {
        var owner = factory.NewUser("Owner");
        var intruder = factory.NewUser("Intruder");
        var (theirs, theirPlan) = (Guid.NewGuid(), Guid.NewGuid());
        var started = await Expect(await owner.PostJsonAsync(Url, Request(theirs, Plan(theirPlan, "pot"))));
        // An operation on their plan: its ID is a plan operation's, not a plan's.
        var operation = Guid.NewGuid();
        var r = await owner.PostJsonAsync($"/groups/{theirs}/plans/{theirPlan}/contributions",
            new PlanContributionRequest(operation, started.Plan.Version, 1000));
        Assert.True(r.IsSuccessStatusCode, await r.Content.ReadAsStringAsync(Ct));
        var before = await Rows(theirs, theirPlan);

        var mine = Guid.NewGuid();
        foreach (var (group, plan) in new[] { (theirs, Guid.NewGuid()), (mine, theirPlan), (mine, operation) })
        {
            var refused = await intruder.PostJsonAsync(Url, Request(group, Plan(plan, "bill")));
            Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
            Assert.Equal("already_exists", await refused.ReadCodeAsync());
        }

        Assert.Equal(before, await Rows(theirs, theirPlan));
        Assert.Equal(Nothing, await Rows(mine));
        Assert.Equal(HttpStatusCode.NotFound, (await intruder.GetAsync($"/groups/{theirs}", Ct)).StatusCode);
        Assert.Empty(await intruder.GetFromJsonAsync<List<GroupSummaryDto>>("/groups", Ct) ?? []);
    }

    [Fact]
    public async Task The_separate_group_and_plan_routes_work_as_before()
    {
        var c = factory.NewUser("Separate");
        var g = Guid.NewGuid();
        var r = await c.PostJsonAsync("/groups", new { id = g, name = "Flat 4B", baseCurrency = "ZAR", kind = "household" });
        Assert.Equal(HttpStatusCode.Created, r.StatusCode);
        var group = await Body<Kitty.Ledger.Features.Groups.GroupDto>(r);
        Assert.Equal((Guid?)Assert.Single(group.Members).Id, group.CoordinatorMemberId);
        Assert.Equal(new[] { 1, 1, 2, 0, 0, 0 }, await Rows(g));
        Assert.Equal(HttpStatusCode.Conflict, (await c.PostJsonAsync("/groups", new { id = g, name = "Again", baseCurrency = "ZAR" })).StatusCode);

        var plans = $"/groups/{g}/plans";
        Assert.Equal(HttpStatusCode.BadRequest, (await c.PostJsonAsync(plans, new { id = Guid.NewGuid(), version = 0, title = "No kind" })).StatusCode);
        var behind = Plan(Guid.NewGuid(), "bill");
        behind["version"] = 4;
        var stale = await c.PostJsonAsync(plans, behind);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal("plan_changed", await stale.ReadCodeAsync());
        var p = Guid.NewGuid();
        var made = await c.PostJsonAsync(plans, Plan(p, "pot"));
        Assert.Equal(HttpStatusCode.Created, made.StatusCode);
        var detail = await Body<PlanResourceDetailDto>(made);
        Assert.Equal((1, p, (Guid?)detail.MeId), (detail.Version, detail.Plan.Id, detail.Plan.HolderId));
    }
}
