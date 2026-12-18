using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain;
using Kitty.Ledger.Infrastructure.Audit;
using Kitty.Ledger.Infrastructure.Auth;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Groups;

public static class GroupEndpoints
{
    public const string EntityType = "group";

    /// <summary>Maps /groups and returns the member-guarded /groups/{groupId} route group for other features.</summary>
    public static RouteGroupBuilder MapGroups(this IEndpointRouteBuilder app)
    {
        var groups = app.MapGroup("/groups").WithTags("Groups");

        groups.MapPost("/", CreateAsync).WithName("CreateGroup").Produces<GroupDto>(StatusCodes.Status201Created);
        groups.MapGet("/", ListAsync).WithName("ListGroups").Produces<IReadOnlyList<GroupSummaryDto>>();

        var group = groups.MapGroup("/{groupId:guid}").AddEndpointFilter<GroupMemberFilter>();
        group.MapGet("/", GetAsync).WithName("GetGroup").Produces<GroupDto>();
        group.MapPatch("/", UpdateAsync).WithName("UpdateGroup").Produces<GroupDto>();
        return group;
    }

    private static async Task<IResult> CreateAsync(CreateGroupDto body, ICurrentUser currentUser, LedgerDbContext db,
        AuditWriter audit, TimeProvider clock, CancellationToken ct)
    {
        var name = body.Name?.Trim() ?? "";
        if (body.Id == Guid.Empty) return ApiError.Validation("id must be a client-generated UUID.");
        if (name.Length is < 1 or > 60) return ApiError.Validation("name must be 1–60 characters.");
        if (!Currencies.IsSupported(body.BaseCurrency ?? ""))
            return ApiError.BadRequest(ErrorCodes.CurrencyUnsupported, $"'{body.BaseCurrency}' is not a supported currency.");
        if (body.Colour is not null && !GroupColours.All.Contains(body.Colour)) return ColourRefused();
        if (await db.Groups.AnyAsync(g => g.Id == body.Id, ct)) return ApiError.Conflict(ErrorCodes.AlreadyExists);

        var user = await currentUser.GetAsync(ct);
        var now = clock.GetUtcNow();
        var group = new Group { Id = body.Id, Name = name, BaseCurrency = body.BaseCurrency!, Colour = body.Colour, CreatedByUserId = user.Id, CreatedAt = now };
        var member = new Member
        {
            Id = Guid.NewGuid(), GroupId = group.Id, UserId = user.Id, JoinedAt = now,
            DisplayName = user.DisplayName.Length > 40 ? user.DisplayName[..40] : user.DisplayName,
        };
        db.AddRange(group, member);

        var dto = group.ToDto([member]);
        audit.Record(user.Id, group.Id, EntityType, group.Id, AuditActions.Created, null, new { group.Name, group.BaseCurrency });
        audit.Record(user.Id, group.Id, MemberEndpoints.EntityType, member.Id, AuditActions.Created, null, member.ToDto());
        await db.SaveChangesAsync(ct);
        return Results.Created($"/groups/{group.Id}", dto);
    }

    private static async Task<IResult> ListAsync(ICurrentUser currentUser, LedgerDbContext db, CancellationToken ct)
    {
        var user = await currentUser.GetAsync(ct);
        var groups = await db.Groups
            .Where(g => g.Members.Any(m => m.UserId == user.Id))
            .OrderBy(g => g.Name)
            .Select(g => new { g.Id, g.Name, g.BaseCurrency, g.Colour, g.CreatedAt, MemberCount = g.Members.Count })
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
            summaries.Add(new GroupSummaryDto(g.Id, g.Name, g.BaseCurrency.Trim(), g.MemberCount, myNet, g.CreatedAt, g.Colour));
        }
        return Results.Ok(summaries);
    }

    private static async Task<IResult> GetAsync(Guid groupId, LedgerDbContext db, CancellationToken ct)
    {
        var group = await db.Groups.Include(g => g.Members).SingleAsync(g => g.Id == groupId, ct);
        return Results.Ok(group.ToDto(group.Members));
    }

    private static async Task<IResult> UpdateAsync(Guid groupId, UpdateGroupDto body, HttpContext http, LedgerDbContext db,
        AuditWriter audit, CancellationToken ct)
    {
        if (body.Name is null && body.Colour is null) return ApiError.Validation("Send a name, a colour, or both.");
        var name = body.Name?.Trim();
        if (name is not null && name.Length is < 1 or > 60) return ApiError.Validation("name must be 1–60 characters.");
        if (body.Colour is not null && !GroupColours.All.Contains(body.Colour)) return ColourRefused();

        var caller = GroupMemberFilter.CallerMember(http);
        if (await db.PlanBoards.AnyAsync(b => b.GroupId == groupId && b.CoordinatorId != null && b.CoordinatorId != caller.Member.Id, ct))
            return ApiError.NotFound();
        var group = await db.Groups.Include(g => g.Members).SingleAsync(g => g.Id == groupId, ct);
        var nameChanged = name is not null && name != group.Name;
        var colourChanged = body.Colour is not null && body.Colour != group.Colour;
        // Same values as before: nothing to save, nothing to tell Activity.
        if (nameChanged || colourChanged)
        {
            // Only what was sent and changed goes in the snapshots, so Activity can say just that.
            var before = new Dictionary<string, string?>();
            var after = new Dictionary<string, string?>();
            if (nameChanged) { before["name"] = group.Name; after["name"] = name; group.Name = name!; }
            if (colourChanged) { before["colour"] = group.Colour; after["colour"] = body.Colour; group.Colour = body.Colour; }
            audit.Record(caller.User.Id, group.Id, EntityType, group.Id, AuditActions.Updated, before, after);
            await db.SaveChangesAsync(ct);
        }
        return Results.Ok(group.ToDto(group.Members));
    }

    private static IResult ColourRefused() => ApiError.Validation($"colour must be one of: {string.Join(", ", GroupColours.All.Order())}.");
}
