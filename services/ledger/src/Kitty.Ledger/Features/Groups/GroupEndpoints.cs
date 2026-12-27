using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain;
using Kitty.Ledger.Features.Planning;
using Kitty.Ledger.Infrastructure.Audit;
using Kitty.Ledger.Infrastructure.Auth;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Kitty.Ledger.Features.Groups;

/// <summary>
/// A new group with its first plan. The plan is a typed plan as POST /groups/{groupId}/plans takes it, at version 0; a pot
/// is held by the creator, so it takes no holder.
/// </summary>
public sealed record CreateGroupWithPlanRequest(CreateGroupDto Group, CreatePlanRequest Plan);
/// <summary>The new group as GET /groups/{groupId} shows it, and its first plan as GET /groups/{groupId}/plans/{planId} does.</summary>
public sealed record GroupWithPlanDto(GroupDto Group, PlanResourceDetailDto Plan);

public static class GroupEndpoints
{
    public const string EntityType = "group";

    /// <summary>Maps /groups and returns the member-guarded /groups/{groupId} route group for other features.</summary>
    public static RouteGroupBuilder MapGroups(this IEndpointRouteBuilder app)
    {
        var groups = app.MapGroup("/groups").WithTags("Groups");

        groups.MapPost("/", CreateAsync).WithName("CreateGroup").Produces<GroupDto>(StatusCodes.Status201Created);
        groups.MapPost("/with-plan", CreateWithPlanAsync).WithName("CreateGroupWithPlan")
            .Produces<GroupWithPlanDto>(StatusCodes.Status201Created);
        groups.MapGet("/", ListAsync).WithName("ListGroups").Produces<IReadOnlyList<GroupSummaryDto>>();

        var group = groups.MapGroup("/{groupId:guid}").AddEndpointFilter<GroupMemberFilter>();
        group.MapGet("/", GetAsync).WithName("GetGroup").Produces<GroupDto>();
        group.MapPatch("/", UpdateAsync).WithName("UpdateGroup").Produces<GroupDto>();
        return group;
    }

    private static async Task<IResult> CreateAsync(CreateGroupDto body, ICurrentUser currentUser, LedgerDbContext db,
        AuditWriter audit, TimeProvider clock, CancellationToken ct)
    {
        if (CreateRefused(body) is { } refused) return refused;
        if (await db.Groups.AnyAsync(g => g.Id == body.Id, ct)) return ApiError.Conflict(ErrorCodes.AlreadyExists);

        var user = await currentUser.GetAsync(ct);
        var (group, member) = Start(body, user, clock.GetUtcNow(), db, audit);
        await db.SaveChangesAsync(ct);
        return Results.Created($"/groups/{group.Id}", group.ToDto([member]));
    }

    /// <summary>
    /// A new group and its first typed plan, made together or not at all: the group, its creator's member row and both audit
    /// entries, a household's coordinator, and the plan on a new board, in one transaction. The plan passes the same checks
    /// and accounting as POST /groups/{groupId}/plans; any refusal saves nothing.
    /// </summary>
    private static async Task<IResult> CreateWithPlanAsync(CreateGroupWithPlanRequest body, ICurrentUser currentUser,
        LedgerDbContext db, AuditWriter audit, PlanWriter writer, HttpContext http, TimeProvider clock, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        if (body.Group is null || body.Plan is null) return ApiError.Validation("Send the new group and its first plan.");
        if (CreateRefused(body.Group) is { } refused) return refused;
        var today = PlanningEndpoints.Today(clock);
        if (PlanResources.CreateRefused(body.Plan, today, out var first) is { } planRefused) return planRefused;
        // A new board is at version 0, and the creator is the only member to hold a pot; their member ID is made here.
        if (body.Plan.Version != 0) return ApiError.Validation("A new group's first plan is at version 0.");
        if (body.Plan.HolderId is not null) return ApiError.Validation("A new group's pot is held by its creator: leave the holder out.");

        var user = await currentUser.GetAsync(ct);
        try
        {
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            // IDs already used anywhere, another user's included, refuse the whole request rather than reach what they name.
            if (await db.Groups.AnyAsync(g => g.Id == body.Group.Id, ct) || await db.PlanRecords.AnyAsync(p => p.Id == body.Plan.Id, ct) ||
                await db.PlanEntries.AnyAsync(e => e.Id == body.Plan.Id, ct))
                return ApiError.Conflict(ErrorCodes.AlreadyExists);
            var (group, member) = Start(body.Group, user, clock.GetUtcNow(), db, audit);
            var board = db.PlanBoards.Add(new PlanBoard { GroupId = group.Id }).Entity;
            await writer.ApplyAsync(group, board, new CallerContext(user, member), PlanResources.CreateCommand(body.Plan, first),
                first, today, true, ct);
            await db.SaveChangesAsync(ct);
            var plan = await PlanResources.DetailAsync(db, group, board, member.Id, body.Plan.Id, first, ct)
                ?? throw new InvalidOperationException("The new plan was not on its board.");
            await tx.CommitAsync(ct);
            await PlanNotifier.AfterCommitAsync(db, group.Id, board.Version);
            return Results.Created($"/groups/{group.Id}", new GroupWithPlanDto(group.ToDto([member]), plan));
        }
        catch (PlanProblem ex) { return ApiError.Validation(ex.Message); }
        // The same IDs sent at the same moment: only one request makes them.
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            return ApiError.Conflict(ErrorCodes.AlreadyExists);
        }
    }

    private static IResult? CreateRefused(CreateGroupDto body)
    {
        var name = body.Name?.Trim() ?? "";
        if (body.Id == Guid.Empty) return ApiError.Validation("id must be a client-generated UUID.");
        if (name.Length is < 1 or > 60) return ApiError.Validation("name must be 1–60 characters.");
        if (!Currencies.IsSupported(body.BaseCurrency ?? ""))
            return ApiError.BadRequest(ErrorCodes.CurrencyUnsupported, $"'{body.BaseCurrency}' is not a supported currency.");
        if (body.Colour is not null && !GroupColours.All.Contains(body.Colour)) return ColourRefused();
        if (body.Kind is not null && !GroupKinds.All.Contains(body.Kind)) return KindRefused();
        return null;
    }

    /// <summary>Adds a group that <see cref="CreateRefused"/> let through, its creator as first member, and both audit entries; the caller saves.</summary>
    private static (Group Group, Member Member) Start(CreateGroupDto body, User user, DateTimeOffset now, LedgerDbContext db, AuditWriter audit)
    {
        var group = new Group
        {
            Id = body.Id, Name = body.Name.Trim(), BaseCurrency = body.BaseCurrency, Colour = body.Colour, Kind = body.Kind ?? GroupKinds.Casual,
            CreatedByUserId = user.Id, CreatedAt = now,
        };
        var member = new Member
        {
            Id = Guid.NewGuid(), GroupId = group.Id, UserId = user.Id, JoinedAt = now,
            DisplayName = user.DisplayName.Length > 40 ? user.DisplayName[..40] : user.DisplayName,
        };
        // A household starts out run by whoever made it.
        if (group.Kind == GroupKinds.Household) group.CoordinatorMemberId = member.Id;
        // On the group as well, so a plan made in the same request finds its creator among the members.
        group.Members.Add(member);
        db.AddRange(group, member);

        audit.Record(user.Id, group.Id, EntityType, group.Id, AuditActions.Created, null, new { group.Name, group.BaseCurrency });
        audit.Record(user.Id, group.Id, MemberEndpoints.EntityType, member.Id, AuditActions.Created, null, member.ToDto());
        return (group, member);
    }

    private static async Task<IResult> ListAsync(ICurrentUser currentUser, LedgerDbContext db, CancellationToken ct)
    {
        var user = await currentUser.GetAsync(ct);
        var groups = await db.Groups
            .Where(g => g.Members.Any(m => m.UserId == user.Id))
            .OrderBy(g => g.Name)
            .Select(g => new { g.Id, g.Name, g.BaseCurrency, g.Colour, g.Kind, g.CoordinatorMemberId, g.CreatedAt, MemberCount = g.Members.Count })
            .ToListAsync(ct);

        var myMembers = await db.Members.Where(m => m.UserId == user.Id).ToDictionaryAsync(m => m.GroupId, m => m.Id, ct);
        var summaries = new List<GroupSummaryDto>(groups.Count);
        foreach (var g in groups)
        {
            var nets = await Balances.BalanceQueries.NetByCurrencyAsync(db, g.Id, ct);
            var myNet = nets.OrderBy(kv => kv.Key, StringComparer.Ordinal)
                .Select(kv => new NetDto(kv.Key, kv.Value.GetValueOrDefault(myMembers[g.Id])))
                .Where(n => n.NetMinor != 0)
                .ToList();
            summaries.Add(new GroupSummaryDto(g.Id, g.Name, g.BaseCurrency.Trim(), g.MemberCount, myNet, g.CreatedAt, g.Colour,
                g.Kind, g.CoordinatorMemberId));
        }
        return Results.Ok(summaries);
    }

    private static async Task<IResult> GetAsync(Guid groupId, LedgerDbContext db, CancellationToken ct)
    {
        var group = await db.Groups.Include(g => g.Members).SingleAsync(g => g.Id == groupId, ct);
        return Results.Ok(group.ToDto(group.Members));
    }

    private static async Task<IResult> UpdateAsync(Guid groupId, UpdateGroupDto body, HttpContext http, LedgerDbContext db,
        AuditWriter audit, TimeProvider clock, CancellationToken ct)
    {
        if (body.Name is null && body.Colour is null && body.Kind is null) return ApiError.Validation("Send a name, a colour or a kind.");
        var name = body.Name?.Trim();
        if (name is not null && name.Length is < 1 or > 60) return ApiError.Validation("name must be 1–60 characters.");
        if (body.Colour is not null && !GroupColours.All.Contains(body.Colour)) return ColourRefused();
        if (body.Kind is not null && !GroupKinds.All.Contains(body.Kind)) return KindRefused();

        var caller = GroupMemberFilter.CallerMember(http);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await Planning.PlanningEndpoints.LockAsync(db, groupId, ct);
        // The filter looked before the lock; a removal may have landed since.
        if (!await db.Members.AsNoTracking().AnyAsync(m => m.GroupId == groupId && m.Id == caller.Member.Id &&
            m.UserId == caller.User.Id && m.FormerUserId == null, ct)) return ApiError.NotFound();
        var group = await db.Groups.Include(g => g.Members).SingleAsync(g => g.Id == groupId, ct);
        // In a household only the coordinator edits the group, switching it back included.
        if (group.CoordinatorMemberId is { } coordinator && coordinator != caller.Member.Id) return ApiError.NotFound();
        var kindChanged = body.Kind is not null && body.Kind != group.Kind;
        PlanBoard? board = null;
        if (kindChanged)
        {
            if (body.Kind == GroupKinds.Household && group.CreatedByUserId != caller.User.Id)
                return ApiError.Validation("Only the group creator can make this a household.");
            board = await Planning.PlanningEndpoints.Boards(db).SingleOrDefaultAsync(b => b.GroupId == groupId, ct);
            // Savings and collections, closed ones too, must hold nothing before the household goes; pledges hold no money.
            if (body.Kind == GroupKinds.Casual && board is not null && board.Items.Any(i => (i.Kind is "goal" or "collection") &&
                    Planning.PlanningEndpoints.Amounts(i, board.Events.Where(e => e.ItemId == i.Id && !e.Reversed)).Used != 0))
                return ApiError.Validation("Return or spend the money held in savings and collections first.");
        }
        var nameChanged = name is not null && name != group.Name;
        var colourChanged = body.Colour is not null && body.Colour != group.Colour;
        // Same values as before: nothing to save, nothing to tell Activity.
        if (nameChanged || colourChanged || kindChanged)
        {
            // Only what was sent and changed goes in the snapshots, so Activity can say just that.
            var before = new Dictionary<string, string?>();
            var after = new Dictionary<string, string?>();
            if (nameChanged) { before["name"] = group.Name; after["name"] = name; group.Name = name!; }
            if (colourChanged) { before["colour"] = group.Colour; after["colour"] = body.Colour; group.Colour = body.Colour; }
            if (kindChanged)
            {
                before["kind"] = group.Kind; after["kind"] = body.Kind; group.Kind = body.Kind!;
                group.CoordinatorMemberId = group.Kind == GroupKinds.Household ? caller.Member.Id : null;
                // Links issued and plans read under the old type stop working; nothing is deleted.
                var now = clock.GetUtcNow();
                await db.Invites.Where(i => i.GroupId == groupId && i.UsedAt == null && i.ExpiresAt > now)
                    .ExecuteUpdateAsync(u => u.SetProperty(i => i.ExpiresAt, now), ct);
                board ??= db.PlanBoards.Add(new PlanBoard { GroupId = groupId }).Entity;
                board.Version++;
            }
            audit.Record(caller.User.Id, group.Id, EntityType, group.Id, AuditActions.Updated, before, after);
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
        }
        return Results.Ok(group.ToDto(group.Members));
    }

    private static IResult ColourRefused() => ApiError.Validation($"colour must be one of: {string.Join(", ", GroupColours.All.Order())}.");
    private static IResult KindRefused() => ApiError.Validation($"kind must be one of: {string.Join(", ", GroupKinds.All.Order())}.");
}
