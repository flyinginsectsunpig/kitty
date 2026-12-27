using System.Globalization;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain.Planning;
using Kitty.Ledger.Features.Groups;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Kitty.Ledger.Features.Planning;

public static class PlanningEndpoints
{
    public static void MapPlanning(this RouteGroupBuilder group)
    {
        group.MapGet("/planning", ReadAsync).WithTags("Planning").WithName("ReadGroupPlan").Produces<PlanDto>();
        group.MapPost("/planning", WriteAsync).WithTags("Planning").WithName("ChangeGroupPlan").Produces<PlanDto>();
    }

    internal static DateOnly Today(TimeProvider clock) => DateOnly.FromDateTime(clock.GetUtcNow().ToOffset(TimeSpan.FromHours(2)).DateTime);

    internal static IQueryable<PlanBoard> Boards(LedgerDbContext db) =>
        db.PlanBoards.Include(b => b.Items).Include(b => b.Events).Include(b => b.Alerts).Include(b => b.ListItems).AsSplitQuery();

    internal static bool Month(string? value, DateOnly today, out DateOnly first) =>
        DateOnly.TryParseExact((value ?? today.ToString("yyyy-MM", CultureInfo.InvariantCulture)) + "-01",
            "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out first) && first.Year is >= 1900 and <= 9998;

    private static async Task<IResult> ReadAsync(Guid groupId, string? month, LedgerDbContext db,
        HttpContext http, TimeProvider clock, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        if (!Month(month, Today(clock), out var first)) return ApiError.Validation("Use a calendar month like 2026-12.");
        var caller = GroupMemberFilter.CallerMember(http);
        await using var transaction = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        var group = await db.Groups.AsNoTracking().Include(g => g.Members).SingleAsync(g => g.Id == groupId, ct);
        if (!group.Members.Any(m => m.UserId == caller.User.Id)) return ApiError.NotFound();
        var board = await Boards(db).AsNoTracking().SingleOrDefaultAsync(b => b.GroupId == groupId, ct)
            ?? new PlanBoard { GroupId = groupId };
        var snapshot = await ViewAsync(db, group, board, caller.Member.Id, first, ct);
        await transaction.CommitAsync(ct);
        return Results.Ok(snapshot);
    }

    private static async Task<IResult> WriteAsync(Guid groupId, PlanCommand body, LedgerDbContext db,
        HttpContext http, TimeProvider clock, PlanWriter writer, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        var today = Today(clock);
        if (!Month(body.Month, today, out var first) || body.Id == Guid.Empty || body.Note?.Length > 200)
            return ApiError.Validation("Check month, operation ID and note length.");
        var caller = GroupMemberFilter.CallerMember(http);
        return await CommitAsync(groupId, caller, first, today, db, writer, _ => body, false,
            async (group, board) => Results.Ok(await ViewAsync(db, group, board, caller.Member.Id, first, ct)), ct);
    }

    /// <summary>
    /// Applies one plan operation under the group lock: membership rechecked, the operation resolved on the locked board
    /// (null when its plan is not there), then the board version and operation ID matched before the writer runs. Once it
    /// commits, the group's current members hear the new version.
    /// </summary>
    internal static async Task<IResult> CommitAsync(Guid groupId, CallerContext caller, DateOnly first, DateOnly today,
        LedgerDbContext db, PlanWriter writer, Func<PlanBoard, PlanCommand?> resolve, bool targetless,
        Func<Group, PlanBoard, Task<IResult>> respond, CancellationToken ct)
    {
        try
        {
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            await LockAsync(db, groupId, ct);
            if (!await db.Members.AsNoTracking().AnyAsync(m => m.GroupId == groupId && m.Id == caller.Member.Id &&
                m.UserId == caller.User.Id && m.FormerUserId == null, ct)) return ApiError.NotFound();
            var group = await db.Groups.Include(g => g.Members).SingleAsync(g => g.Id == groupId, ct);
            if (!group.Members.Any(m => m.UserId == caller.User.Id)) return ApiError.NotFound();
            var board = await Boards(db).SingleOrDefaultAsync(b => b.GroupId == groupId, ct);
            if (board is null)
            {
                board = new PlanBoard { GroupId = groupId };
                db.PlanBoards.Add(board);
            }
            if (resolve(board) is not { } body) return ApiError.NotFound();
            if (board.Version != body.Version || board.Events.Any(e => e.Id == body.Id))
                return ApiError.Conflict("plan_changed", "Refresh the plan before trying again.");
            await writer.ApplyAsync(group, board, caller, body, first, today, targetless, ct);
            await db.SaveChangesAsync(ct);
            var result = await respond(group, board);
            await tx.CommitAsync(ct);
            // Only once committed, and never failing it: the change stands whether or not anyone hears of it.
            await PlanNotifier.AfterCommitAsync(db, groupId, board.Version);
            return result;
        }
        catch (PlanProblem ex) { return ex.Code is { } code ? ApiError.Conflict(code, ex.Message) : ApiError.Validation(ex.Message); }
        catch (DbUpdateConcurrencyException) { return ApiError.Conflict("plan_changed"); }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            return ApiError.Conflict("plan_changed");
        }
    }

    internal static Task LockAsync(LedgerDbContext db, Guid groupId, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"SELECT 1 FROM \"Groups\" WHERE \"Id\" = {groupId} FOR UPDATE", ct);

    internal static Task<PlanDto> ViewAsync(LedgerDbContext db, Group group, PlanBoard board, Guid me, DateOnly first, CancellationToken ct) =>
        ViewAsync(db, group, board, me, first, false, ct);

    /// <summary>The month's plan; lists, which hold no money, and what was done to them only when the typed routes ask.</summary>
    internal static async Task<PlanDto> ViewAsync(LedgerDbContext db, Group group, PlanBoard board, Guid me, DateOnly first,
        bool lists, CancellationToken ct)
    {
        var currency = group.BaseCurrency.Trim();
        // /planning never shows a list or its activity, so an old client cannot take one for a bill, budget or pot.
        var hidden = board.Items.Where(i => !lists && i.Kind == "list").Select(i => (Guid?)i.Id).ToHashSet();
        var end = first.AddMonths(1);
        // A tag to one of this board's budgets counts toward that budget alone; everything else counts by category.
        var budgets = board.Items.Where(i => i.Kind == "budget").Select(i => i.Id).ToHashSet();
        var month = await db.Expenses.AsNoTracking().Where(e => e.GroupId == group.Id && e.DeletedAt == null &&
            e.OccurredOn >= first && e.OccurredOn < end).GroupBy(e => new { e.Category, e.PlanId })
            .Select(g => new { g.Key.Category, g.Key.PlanId, Amount = g.Sum(e => e.Currency == currency ? e.AmountMinor : (e.ConvertedAmountMinor ?? 0)),
                Missing = g.Count(e => e.Currency != currency && e.ConvertedAmountMinor == null) })
            .ToListAsync(ct);
        var totals = month.Where(t => t.PlanId is not { } id || !budgets.Contains(id)).GroupBy(t => t.Category)
            .ToDictionary(g => g.Key, g => g.Sum(t => t.Amount));
        var tagged = month.Where(t => t.PlanId is { } id && budgets.Contains(id)).GroupBy(t => t.PlanId!.Value)
            .ToDictionary(g => g.Key, g => g.Sum(t => t.Amount));
        // An until budget counts its tagged spending on every date up to and including its end, whatever the month.
        var until = board.Items.Where(i => i.Kind == "budget" && i.BudgetPeriod == BudgetPeriods.Until && Shown(i, first, board))
            .ToDictionary(i => i.Id, i => i.BudgetEndsOn!.Value);
        var spent = new Dictionary<Guid, long>();
        var missing = month.Sum(t => t.Missing);
        if (until.Count > 0)
        {
            var ids = until.Keys.Select(id => (Guid?)id).ToList();
            var days = await db.Expenses.AsNoTracking().Where(e => e.GroupId == group.Id && e.DeletedAt == null && ids.Contains(e.PlanId))
                .GroupBy(e => new { e.PlanId, e.OccurredOn })
                .Select(g => new { g.Key.PlanId, g.Key.OccurredOn, Amount = g.Sum(e => e.Currency == currency ? e.AmountMinor : (e.ConvertedAmountMinor ?? 0)),
                    Missing = g.Count(e => e.Currency != currency && e.ConvertedAmountMinor == null) })
                .ToListAsync(ct);
            foreach (var day in days.Where(d => d.OccurredOn <= until[d.PlanId!.Value]))
            {
                spent[day.PlanId!.Value] = spent.GetValueOrDefault(day.PlanId!.Value) + day.Amount;
                // Its total reaches outside the month, so its missing rates do too; the month's own are already counted.
                if (day.OccurredOn < first || day.OccurredOn >= end) missing += day.Missing;
            }
        }
        var categories = board.Items.ToDictionary(i => i.Id, i => i.Category);
        var active = board.Events.Where(e => !e.Reversed).ToLookup(e => e.ItemId);
        var outflows = board.Events.Where(e => !e.Reversed && e.Action is "pay" or "spend" && e.ExpenseId == null &&
            e.Date >= first && e.Date < end).GroupBy(e => categories[e.ItemId!.Value]).ToDictionary(g => g.Key, g => g.Sum(e => e.AmountMinor));
        var items = board.Items.Where(i => Shown(i, first, board) && !hidden.Contains(i.Id))
            .OrderBy(i => i.DueOn ?? DateOnly.MaxValue).ThenBy(i => i.Id).Select(i =>
        {
            var (used, remaining) = Amounts(i, active[i.Id]);
            if (i.Kind == "budget")
            {
                // Monthly: the shown month's untagged category spending, pooled outflows and anything tagged to it, so every
                // month it recurs starts again from nothing. Until: its tagged spending.
                used = i.BudgetPeriod == BudgetPeriods.Until ? spent.GetValueOrDefault(i.Id)
                    : totals.GetValueOrDefault(i.Category) + outflows.GetValueOrDefault(i.Category) + tagged.GetValueOrDefault(i.Id);
                remaining = FinanceRules.BudgetLeft(i.AmountMinor, used);
            }
            return new PlanItemDto(i.Id, i.Kind, i.Title, i.Category, i.AmountMinor, used, remaining, i.DueOn,
                i.SeriesId != null, i.Estimated, i.ClaimedBy, i.HolderId,
                i.Cancelled || (i.Kind == "bill" && !i.Estimated && remaining == 0),
                i.Kind == "budget" ? i.BudgetPeriod ?? BudgetPeriods.Monthly : null, i.BudgetEndsOn, i.AskPerMemberMinor);
        }).ToArray();
        var events = board.Events.Where(e => !hidden.Contains(e.ItemId)).OrderByDescending(e => e.Sequence).Select(e => new PlanEventDto(e.Id, e.ItemId,
            e.Action, e.ActorId, e.AmountMinor, e.Date, e.ExpenseId ?? e.ReversesId, e.Reversed, e.Note, e.MemberId, e.ListItemId)).ToArray();
        return new PlanDto(board.Version, currency, first.ToString("yyyy-MM", CultureInfo.InvariantCulture),
            group.Kind == GroupKinds.Household, group.CoordinatorMemberId, me, board.Alerts.Any(a => a.MemberId == me), items, events,
            group.Members.Where(m => m.FormerUserId != null).Select(m => m.Id).ToArray(), missing);
    }

    /// <summary>Only a budget belongs to some months and not others: those <see cref="Months"/> gives it.</summary>
    internal static bool Shown(PlanRecord i, DateOnly first, PlanBoard board) =>
        i.Kind != "budget" || Covers(i, board.Items, board.Events, first);

    /// <summary>Whether a budget's months include the one <paramref name="day"/> falls in.</summary>
    internal static bool Covers(PlanRecord budget, IEnumerable<PlanRecord> items, IEnumerable<PlanEntry> events, DateOnly day)
    {
        var (start, end) = Months(budget, items, events);
        var month = new DateOnly(day.Year, day.Month, 1);
        return start <= month && (end is not { } e || month < e);
    }

    /// <summary>
    /// The first month of a budget and the month it stops before (null: it keeps going). An until budget runs through the
    /// month it ends. A monthly one recurs, each month's spending its own, until a later monthly budget for its category
    /// takes over (so groups that made one each month keep them apart) or, once closed, through the month it was closed.
    /// <paramref name="items"/> are its board's plans and <paramref name="events"/> its board's entries.
    /// </summary>
    internal static (DateOnly Start, DateOnly? End) Months(PlanRecord budget, IEnumerable<PlanRecord> items, IEnumerable<PlanEntry> events)
    {
        var start = budget.DueOn!.Value;
        if (budget.BudgetPeriod == BudgetPeriods.Until)
            return (start, new DateOnly(budget.BudgetEndsOn!.Value.Year, budget.BudgetEndsOn.Value.Month, 1).AddMonths(1));
        var end = items.Where(o => o.Kind == "budget" && o.BudgetPeriod != BudgetPeriods.Until && o.Category == budget.Category &&
            o.DueOn > start).Min(o => o.DueOn);
        if (budget.Cancelled && events.Where(e => e.ItemId == budget.Id && e.Action == "cancel" && !e.Reversed)
                .Select(e => (DateOnly?)new DateOnly(e.Date.Year, e.Date.Month, 1).AddMonths(1)).Min() is { } closed)
        {
            // Closed before its first month came, it still keeps that one month.
            var after = closed > start ? closed : start.AddMonths(1);
            if (end is null || after < end) end = after;
        }
        return (start, end);
    }

    internal static (long Used, long Remaining) Amounts(PlanRecord i, IEnumerable<PlanEntry> entries)
    {
        long Total(string action) => entries.Where(e => e.Action == action && !e.Reversed).Sum(e => e.AmountMinor);
        if (i.Kind == "bill")
        {
            var paid = Total("pay") + Total("link");
            return (paid, i.Estimated ? i.AmountMinor - paid : FinanceRules.Remaining(i.AmountMinor, paid));
        }
        var deposited = Total("deposit") + Total("contribute");
        var returned = Total("refund") + Total("withdraw");
        var held = FinanceRules.Available(deposited, returned, Total("spend"));
        return (held, i.AmountMinor - (i.Kind == "collection" ? deposited - returned : held));
    }
}

/// <summary>A refused plan operation: a validation failure, or a conflict when it carries a code.</summary>
internal sealed class PlanProblem(string message, string? code = null) : Exception(message)
{
    public string? Code { get; } = code;
}
