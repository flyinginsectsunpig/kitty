using System.Globalization;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Features.Groups;
using Kitty.Ledger.Infrastructure.Auth;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Planning;

/// <summary>
/// Typed plans over the same writer, group lock, board version and operation IDs as /planning, which stays for existing
/// clients. Savings and collections both read as pots; every entry keeps the action it was recorded with.
/// </summary>
public static class PlanResources
{
    public static void MapPlans(this RouteGroupBuilder group)
    {
        group.MapGet("/plans", ListAsync).WithTags("Plans").WithName("ListPlans").Produces<PlanResourceListDto>();
        group.MapPost("/plans", CreateAsync).WithTags("Plans").WithName("CreatePlan")
            .Produces<PlanResourceDetailDto>(StatusCodes.Status201Created);
        group.MapGet("/plans/{planId:guid}", GetAsync).WithTags("Plans").WithName("GetPlan").Produces<PlanResourceDetailDto>();
        group.MapPatch("/plans/{planId:guid}", UpdateAsync).WithTags("Plans").WithName("UpdatePlan").Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/contributions", ContributeAsync).WithTags("Plans").WithName("AddPlanContribution")
            .Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/pledges", PledgeAsync).WithTags("Plans").WithName("AddPlanPledge")
            .Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/payments", PayAsync).WithTags("Plans").WithName("AddPlanPayment")
            .Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/spends", SpendAsync).WithTags("Plans").WithName("AddPlanSpend")
            .Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/refunds", RefundAsync).WithTags("Plans").WithName("AddPlanRefund")
            .Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/withdrawals", WithdrawAsync).WithTags("Plans").WithName("AddPlanWithdrawal")
            .Produces<PlanResourceDetailDto>();
        group.MapPost("/plans/{planId:guid}/reversals", ReverseAsync).WithTags("Plans").WithName("AddPlanReversal")
            .Produces<PlanResourceDetailDto>();
        // A list's items, on the same plan routes.
        group.MapListItems();
    }

    public static void MapMyPlans(this IEndpointRouteBuilder app) =>
        app.MapGet("/me/plans", MineAsync).WithTags("Plans").WithName("ListMyPlans").Produces<MyPlanDto[]>();

    private sealed record Loaded(Group Group, PlanBoard Board);

    /// <summary>The group and its board, or null once the caller is no longer the member the filter found.</summary>
    private static async Task<Loaded?> LoadAsync(LedgerDbContext db, Guid groupId, CallerContext caller, CancellationToken ct)
    {
        var group = await db.Groups.AsNoTracking().Include(g => g.Members).SingleAsync(g => g.Id == groupId, ct);
        if (!group.Members.Any(m => m.Id == caller.Member.Id && m.UserId == caller.User.Id)) return null;
        var board = await PlanningEndpoints.Boards(db).AsNoTracking().SingleOrDefaultAsync(b => b.GroupId == groupId, ct)
            ?? new PlanBoard { GroupId = groupId };
        return new Loaded(group, board);
    }

    private static async Task<IResult> ListAsync(Guid groupId, string? month, LedgerDbContext db, HttpContext http,
        TimeProvider clock, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        if (!PlanningEndpoints.Month(month, PlanningEndpoints.Today(clock), out var first))
            return ApiError.Validation("Use a calendar month like 2026-12.");
        var caller = GroupMemberFilter.CallerMember(http);
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        if (await LoadAsync(db, groupId, caller, ct) is not { } loaded) return ApiError.NotFound();
        var view = await PlanningEndpoints.ViewAsync(db, loaded.Group, loaded.Board, caller.Member.Id, first, true, ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new PlanResourceListDto(view.Version, view.Currency, view.Month, view.Household, view.CoordinatorId,
            view.MeId, view.Items.Select(i => Resource(i, loaded.Board, view)).ToArray(), view.MissingRates));
    }

    private static async Task<IResult> GetAsync(Guid groupId, Guid planId, string? month, LedgerDbContext db, HttpContext http,
        TimeProvider clock, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        if (!PlanningEndpoints.Month(month, PlanningEndpoints.Today(clock), out var first))
            return ApiError.Validation("Use a calendar month like 2026-12.");
        var caller = GroupMemberFilter.CallerMember(http);
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        if (await LoadAsync(db, groupId, caller, ct) is not { } loaded) return ApiError.NotFound();
        var detail = await DetailAsync(db, loaded.Group, loaded.Board, caller.Member.Id, planId, first, ct);
        await tx.CommitAsync(ct);
        return detail is null ? ApiError.NotFound() : Results.Ok(detail);
    }

    private static async Task<IResult> CreateAsync(Guid groupId, CreatePlanRequest body, LedgerDbContext db, HttpContext http,
        TimeProvider clock, PlanWriter writer, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        var today = PlanningEndpoints.Today(clock);
        if (CreateRefused(body, today, out var first) is { } refused) return refused;
        var command = CreateCommand(body, first);
        var caller = GroupMemberFilter.CallerMember(http);
        return await PlanningEndpoints.CommitAsync(groupId, caller, first, today, db, writer, _ => command, true,
            async (group, board) => Results.Created($"/groups/{groupId}/plans/{body.Id}",
                await DetailAsync(db, group, board, caller.Member.Id, body.Id, first, ct)), ct);
    }

    /// <summary>
    /// What a new typed plan is refused for before the writer sees it, or null; first is the month it is placed in. Shared
    /// by POST /plans and POST /groups/with-plan, so a first plan passes the same checks as any other.
    /// </summary>
    internal static IResult? CreateRefused(CreatePlanRequest body, DateOnly today, out DateOnly first)
    {
        if (!PlanningEndpoints.Month(body.Month, today, out first) || body.Id == Guid.Empty || body.Kind is not { } kind ||
            body.TargetMinor <= 0 || kind != PlanResourceKind.Pot && body.HolderId != null ||
            kind == PlanResourceKind.Budget && body.DueOn != null)
            return ApiError.Validation("Check the month, plan ID and kind. A target is positive when given, only pots have holders, and budgets take a month, not a due date.");
        // A list holds no money and keeps no dates: a title and category only.
        if (kind == PlanResourceKind.List && (body.TargetMinor != null || body.DueOn != null || body.Monthly || body.Estimated ||
            body.AskPerMemberMinor != null || body.BudgetPeriod != null || body.BudgetEndsOn != null))
            return ApiError.Validation("A list takes a title and category only: no target, due date, estimate, ask or budget period.");
        return null;
    }

    /// <summary>The writer's command for a new plan that <see cref="CreateRefused"/> let through. New pots use collection accounting: one holder keeps the money.</summary>
    internal static PlanCommand CreateCommand(CreatePlanRequest body, DateOnly first) =>
        new(body.Id, body.Version, first.ToString("yyyy-MM", CultureInfo.InvariantCulture),
            body.Kind switch { PlanResourceKind.Bill => "bill", PlanResourceKind.Budget => "budget", PlanResourceKind.List => "list", _ => "collection" },
            Title: body.Title, Category: body.Category, AmountMinor: body.TargetMinor ?? 0, DueOn: body.DueOn, Monthly: body.Monthly,
            Estimated: body.Estimated, MemberId: body.HolderId, BudgetPeriod: body.BudgetPeriod, BudgetEndsOn: body.BudgetEndsOn,
            AskPerMemberMinor: body.AskPerMemberMinor) { List = body.Kind == PlanResourceKind.List ? new ListChange() : null };

    private static Task<IResult> UpdateAsync(Guid groupId, Guid planId, UpdatePlanRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        // A list renames and closes under the same manager rules; the mark tells the writer a list route sent it.
        OperateAsync(groupId, planId, body.Id, body.Version, null, (item, cmd) => ((body.Title, body.Closed) switch
        {
            ({ } title, null) => cmd with { Action = "rename", Title = title },
            (null, true) => cmd with { Action = "cancel" },
            _ => throw new PlanProblem("Send a new title, or closed as true to close the plan.")
        }) with { List = item.Kind == "list" ? new ListChange() : null }, db, http, clock, writer, ct);

    private static Task<IResult> ContributeAsync(Guid groupId, Guid planId, PlanContributionRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        OperateAsync(groupId, planId, body.Id, body.Version, body.Note, (item, cmd) => cmd with
        {
            // Savings keep what each member puts in; a collection's holder takes it in.
            Action = item.Kind switch
            {
                "goal" => "contribute", "collection" => "deposit", _ => throw new PlanProblem("Only pots take contributions.")
            },
            AmountMinor = body.AmountMinor, Date = body.Date
        }, db, http, clock, writer, ct);

    private static Task<IResult> PledgeAsync(Guid groupId, Guid planId, PlanPledgeRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        OperateAsync(groupId, planId, body.Id, body.Version, body.Note,
            (_, cmd) => cmd with { Action = "pledge", AmountMinor = body.AmountMinor }, db, http, clock, writer, ct);

    private static Task<IResult> PayAsync(Guid groupId, Guid planId, PlanPaymentRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        OperateAsync(groupId, planId, body.Id, body.Version, body.Note, (_, cmd) =>
        {
            if (body.ExpenseId is null)
                return cmd with { Action = "pay", AmountMinor = body.AmountMinor, Date = body.Date, Pooled = body.Pooled, Weights = body.Weights };
            if (body.Pooled || body.Weights is not null) throw new PlanProblem("Link an existing purchase or record a new payment, not both.");
            return cmd with { Action = "link", AmountMinor = body.AmountMinor, Date = body.Date, SourceId = body.ExpenseId };
        }, db, http, clock, writer, ct);

    private static Task<IResult> SpendAsync(Guid groupId, Guid planId, PlanSpendRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        OperateAsync(groupId, planId, body.Id, body.Version, body.Note, (_, cmd) =>
        {
            if (body.ExpenseId is not null && body.Pooled) throw new PlanProblem("Link an existing purchase or confirm a new one, not both.");
            return cmd with { Action = "spend", AmountMinor = body.AmountMinor, Date = body.Date, Pooled = body.Pooled, SourceId = body.ExpenseId };
        }, db, http, clock, writer, ct);

    private static Task<IResult> RefundAsync(Guid groupId, Guid planId, PlanRefundRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        OperateAsync(groupId, planId, body.Id, body.Version, body.Note, (_, cmd) =>
            cmd with { Action = "refund", AmountMinor = body.AmountMinor, Date = body.Date, MemberId = body.MemberId },
            db, http, clock, writer, ct);

    private static Task<IResult> WithdrawAsync(Guid groupId, Guid planId, PlanWithdrawalRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        OperateAsync(groupId, planId, body.Id, body.Version, body.Note,
            (_, cmd) => cmd with { Action = "withdraw", AmountMinor = body.AmountMinor, Date = body.Date }, db, http, clock, writer, ct);

    private static Task<IResult> ReverseAsync(Guid groupId, Guid planId, PlanReversalRequest body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct) =>
        OperateAsync(groupId, planId, body.Id, body.Version, body.Note,
            (_, cmd) => cmd with { Action = "reverse", SourceId = body.EntryId }, db, http, clock, writer, ct);

    /// <summary>One operation on the route's plan; shape turns it into the writer's command for that plan's kind.</summary>
    internal static async Task<IResult> OperateAsync(Guid groupId, Guid planId, Guid id, int version, string? note,
        Func<PlanRecord, PlanCommand, PlanCommand> shape, LedgerDbContext db, HttpContext http, TimeProvider clock,
        PlanWriter writer, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        if (id == Guid.Empty || note?.Length > 200) return ApiError.Validation("Check the operation ID and note length.");
        var today = PlanningEndpoints.Today(clock);
        var first = new DateOnly(today.Year, today.Month, 1);
        var caller = GroupMemberFilter.CallerMember(http);
        var command = new PlanCommand(id, version, first.ToString("yyyy-MM", CultureInfo.InvariantCulture), "", planId, Note: note);
        return await PlanningEndpoints.CommitAsync(groupId, caller, first, today, db, writer,
            // Only this route's plan, looked up on the locked board: another plan's or group's ID is simply not here.
            board => board.Items.SingleOrDefault(i => i.Id == planId) is { } item ? shape(item, command) : null, false,
            async (group, board) => Results.Ok(await DetailAsync(db, group, board, caller.Member.Id, planId, first, ct)), ct);
    }

    internal static async Task<PlanResourceDetailDto?> DetailAsync(LedgerDbContext db, Group group, PlanBoard board, Guid me,
        Guid planId, DateOnly first, CancellationToken ct)
    {
        if (board.Items.SingleOrDefault(i => i.Id == planId) is not { } item) return null;
        // A budget has figures only for the months it covers: before them show its first month, after them its last.
        if (!PlanningEndpoints.Shown(item, first, board))
        {
            var (start, end) = PlanningEndpoints.Months(item, board.Items, board.Events);
            first = first < start ? start : end!.Value.AddMonths(-1);
        }
        var view = await PlanningEndpoints.ViewAsync(db, group, board, me, first, true, ct);
        var plan = view.Items.Single(i => i.Id == planId);
        // A list shows its items in list order; no other plan has any.
        var items = item.Kind == "list"
            ? board.ListItems.Where(i => i.PlanId == planId).OrderBy(i => i.Position).ThenBy(i => i.Id)
                .Select(i => new ListItemDto(i.Id, i.Text, i.Quantity, i.EstimatedPriceMinor, i.AddedById, i.Position, i.Ticked)).ToArray()
            : null;
        return new PlanResourceDetailDto(view.Version, view.Currency, view.Month, view.MeId, Resource(plan, board, view),
            view.Activity.Where(e => e.ItemId == planId).ToArray(), view.MissingRates, items);
    }

    /// <summary>One plan of <paramref name="view"/>, for its caller; former members' pledges no longer count, their money still does.</summary>
    private static PlanResourceDto Resource(PlanItemDto i, PlanBoard board, PlanDto view)
    {
        var me = view.MeId;
        var entries = board.Events.Where(e => e.ItemId == i.Id && !e.Reversed).ToList();
        var targetless = i.Kind == "list" || i.Kind == "collection" && i.AmountMinor == 0;
        // Only a list has items: how many, and how many are still to get.
        var items = i.Kind == "list" ? board.ListItems.Where(x => x.PlanId == i.Id).ToList() : null;
        return new PlanResourceDto(i.Id,
            i.Kind switch
            {
                "bill" => PlanResourceKind.Bill, "budget" => PlanResourceKind.Budget, "list" => PlanResourceKind.List, _ => PlanResourceKind.Pot
            },
            i.Title, i.Category, targetless ? null : i.AmountMinor, i.UsedMinor, targetless ? null : i.RemainingMinor, i.DueOn,
            i.Monthly, i.Estimated, i.ClaimedBy, i.HolderId, i.Closed,
            i.Kind switch { "goal" => PotCustody.Members, "collection" => PotCustody.Holder, _ => null },
            entries.Where(e => e.Action == "pledge" && !view.RemovedIds.Contains(e.ActorId)).Sum(e => e.AmountMinor), i.AskPerMemberMinor,
            // Only money the caller actually put in, less what came back to them, meets an ask; pledges never do.
            i.AskPerMemberMinor is { } ask ? Math.Max(0, ask - PlanWriter.Credited(entries, me)) : null,
            i.BudgetPeriod, i.BudgetEndsOn, items?.Count, items?.Count(x => !x.Ticked));
    }

    /// <summary>
    /// An unpaid bill claimed by me or due within a week, overdue included, a pot still short of what it asks of me, or an open
    /// list with anything left to get.
    /// </summary>
    private static bool NeedsYou(PlanResourceDto plan, Guid me, DateOnly today) => !plan.Closed && plan.Kind switch
    {
        PlanResourceKind.Bill => (plan.Estimated || plan.RemainingMinor > 0) && (plan.ClaimedBy == me || plan.DueOn <= today.AddDays(7)),
        PlanResourceKind.Pot => plan.AskLeftMinor > 0,
        PlanResourceKind.List => plan.ItemsLeft > 0,
        _ => false
    };

    private static async Task<IResult> MineAsync(ICurrentUser currentUser, LedgerDbContext db, HttpContext http,
        TimeProvider clock, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        var user = await currentUser.GetAsync(ct);
        var today = PlanningEndpoints.Today(clock);
        var first = new DateOnly(today.Year, today.Month, 1);
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        // Only groups the caller is in now; a removed member's row no longer carries their user.
        var groups = await db.Groups.AsNoTracking().Include(g => g.Members)
            .Where(g => g.Members.Any(m => m.UserId == user.Id && m.FormerUserId == null)).ToListAsync(ct);
        var ids = groups.Select(g => g.Id).ToList();
        var boards = await PlanningEndpoints.Boards(db).AsNoTracking().Where(b => ids.Contains(b.GroupId))
            .ToDictionaryAsync(b => b.GroupId, ct);
        var mine = new List<MyPlanDto>();
        foreach (var group in groups.OrderBy(g => g.Name, StringComparer.Ordinal).ThenBy(g => g.Id))
        {
            if (!boards.TryGetValue(group.Id, out var board)) continue;
            var me = group.Members.Single(m => m.UserId == user.Id && m.FormerUserId == null).Id;
            // Each group in its own currency: nothing is converted or added up across groups.
            var view = await PlanningEndpoints.ViewAsync(db, group, board, me, first, true, ct);
            foreach (var item in view.Items.Where(i => !i.Closed))
            {
                var plan = Resource(item, board, view);
                mine.Add(new MyPlanDto(group.Id, group.Name, group.Kind, view.Currency, plan, NeedsYou(plan, me, today)));
            }
        }
        await tx.CommitAsync(ct);
        return Results.Ok(mine.OrderByDescending(p => p.NeedsYou).ThenBy(p => p.Plan.DueOn ?? DateOnly.MaxValue).ToArray());
    }
}
