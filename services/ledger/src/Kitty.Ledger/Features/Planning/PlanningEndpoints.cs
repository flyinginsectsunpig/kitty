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
        db.PlanBoards.Include(b => b.Items).Include(b => b.Events).Include(b => b.Alerts).AsSplitQuery();

    private static bool Month(string? value, DateOnly today, out DateOnly first) =>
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
            if (board.Version != body.Version || board.Events.Any(e => e.Id == body.Id))
                return ApiError.Conflict("plan_changed", "Refresh the plan before trying again.");
            await writer.ApplyAsync(group, board, caller, body, first, today, ct);
            await db.SaveChangesAsync(ct);
            var result = await ViewAsync(db, group, board, caller.Member.Id, first, ct);
            await tx.CommitAsync(ct);
            return Results.Ok(result);
        }
        catch (PlanProblem ex) { return ApiError.Validation(ex.Message); }
        catch (DbUpdateConcurrencyException) { return ApiError.Conflict("plan_changed"); }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            return ApiError.Conflict("plan_changed");
        }
    }

    internal static Task LockAsync(LedgerDbContext db, Guid groupId, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"SELECT 1 FROM \"Groups\" WHERE \"Id\" = {groupId} FOR UPDATE", ct);

    private static async Task<PlanDto> ViewAsync(LedgerDbContext db, Group group, PlanBoard board, Guid me, DateOnly first, CancellationToken ct)
    {
        var currency = group.BaseCurrency.Trim();
        var end = first.AddMonths(1);
        var totals = await db.Expenses.AsNoTracking().Where(e => e.GroupId == group.Id && e.DeletedAt == null &&
            e.OccurredOn >= first && e.OccurredOn < end).GroupBy(e => e.Category)
            .Select(g => new { Category = g.Key, Amount = g.Sum(e => e.Currency == currency ? e.AmountMinor : (e.ConvertedAmountMinor ?? 0)),
                Missing = g.Count(e => e.Currency != currency && e.ConvertedAmountMinor == null) })
            .ToDictionaryAsync(x => x.Category, ct);
        var categories = board.Items.ToDictionary(i => i.Id, i => i.Category);
        var active = board.Events.Where(e => !e.Reversed).ToLookup(e => e.ItemId);
        var outflows = board.Events.Where(e => !e.Reversed && e.Action is "pay" or "spend" && e.ExpenseId == null &&
            e.Date >= first && e.Date < end).GroupBy(e => categories[e.ItemId!.Value]).ToDictionary(g => g.Key, g => g.Sum(e => e.AmountMinor));
        var items = board.Items.Where(i => i.Kind != "budget" || i.DueOn == first)
            .OrderBy(i => i.DueOn ?? DateOnly.MaxValue).ThenBy(i => i.Id).Select(i =>
        {
            var (used, remaining) = Amounts(i, active[i.Id]);
            if (i.Kind == "budget")
            {
                used = (totals.GetValueOrDefault(i.Category)?.Amount ?? 0) + outflows.GetValueOrDefault(i.Category);
                remaining = FinanceRules.BudgetLeft(i.AmountMinor, used);
            }
            return new PlanItemDto(i.Id, i.Kind, i.Title, i.Category, i.AmountMinor, used, remaining, i.DueOn,
                i.SeriesId != null, i.Estimated, i.ClaimedBy, i.HolderId,
                i.Cancelled || (i.Kind == "bill" && !i.Estimated && remaining == 0));
        }).ToArray();
        var events = board.Events.OrderByDescending(e => e.Sequence).Select(e => new PlanEventDto(e.Id, e.ItemId,
            e.Action, e.ActorId, e.AmountMinor, e.Date, e.ExpenseId ?? e.ReversesId, e.Reversed, e.Note, e.MemberId)).ToArray();
        return new PlanDto(board.Version, currency, first.ToString("yyyy-MM", CultureInfo.InvariantCulture),
            group.Kind == GroupKinds.Household, group.CoordinatorMemberId, me, board.Alerts.Any(a => a.MemberId == me), items, events,
            group.Members.Where(m => m.FormerUserId != null).Select(m => m.Id).ToArray(), totals.Values.Sum(t => t.Missing));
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

internal sealed class PlanProblem(string message) : Exception(message);
