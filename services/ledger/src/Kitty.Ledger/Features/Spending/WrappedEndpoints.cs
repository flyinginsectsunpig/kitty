using Kitty.Ledger.Data;
using Kitty.Ledger.Domain.Wrapped;
using Kitty.Ledger.Features.Common;
using Kitty.Ledger.Features.Groups;
using Kitty.Ledger.Infrastructure.Errors;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Spending;

public sealed record WrappedBigOneDto(string Description, MoneyDto Amount, string PaidBy, DateOnly Date);
public sealed record WrappedBankerDto(string Name, int Percent);
public sealed record WrappedCategoryDto(string Category, MoneyDto Total);
public sealed record WrappedDayDto(DateOnly Date, int Count);

/// <summary>The moments everyone in the group sees. Amounts are in the group's currency, except the big one's own.</summary>
public sealed record WrappedGroupDto(MoneyDto Total, int Count, int MemberCount, MoneyDto? PerPerson, WrappedBigOneDto? BigOne,
    WrappedBankerDto? Banker, WrappedCategoryDto? TopCategory, WrappedDayDto? BusiestDay);

/// <summary>The viewer's own part: never sent to the AI.</summary>
public sealed record WrappedYouDto(MoneyDto Share, int Count);

/// <summary>FirstOn/LastOn: the first and last expense dates counted. ExcludedCount: foreign rows with no rate yet.</summary>
public sealed record WrappedDto(string GroupName, DateOnly? From, DateOnly? To, DateOnly? FirstOn, DateOnly? LastOn, bool Empty,
    int ExcludedCount, WrappedGroupDto Group, WrappedYouDto You);

/// <summary>Kitty Wrapped (phase 6c): the facts of a group's story for a date range. Read-only; the apps add the words.</summary>
public static class WrappedEndpoints
{
    public static void MapWrapped(this RouteGroupBuilder group) =>
        group.MapGet("/wrapped", GetAsync).WithTags("Spending").WithName("GetWrapped").Produces<WrappedDto>();

    private static async Task<IResult> GetAsync(Guid groupId, [FromQuery(Name = "from")] DateOnly? fromDate,
        [FromQuery(Name = "to")] DateOnly? toDate, HttpContext http, LedgerDbContext db, CancellationToken ct)
    {
        if (fromDate > toDate) return ApiError.Validation("from must not be after to.");

        var query = db.Expenses.AsNoTracking().Where(e => e.GroupId == groupId && e.DeletedAt == null);
        if (fromDate is { } from) query = query.Where(e => e.OccurredOn >= from);
        if (toDate is { } to) query = query.Where(e => e.OccurredOn <= to);
        var rows = await query.ToListAsync(ct);
        rows.AddRange(await SharedPurchases.ReadAsync(db, groupId, fromDate, toDate, null, null, ct));
        var names = await db.Members.Where(m => m.GroupId == groupId).ToDictionaryAsync(m => m.Id, m => m.DisplayName, ct);
        var group = await db.Groups.Where(g => g.Id == groupId).Select(g => new { g.Name, g.BaseCurrency }).SingleAsync(ct);
        var currency = group.BaseCurrency.Trim();

        var me = GroupMemberFilter.CallerMember(http).Member.Id;
        var w = WrappedFacts.Compute(currency, rows, me, names);
        MoneyDto M(long minor) => MoneyDto.Of(minor, currency);
        var facts = new WrappedGroupDto(M(w.Total), w.Count, w.MemberCount, w.PerPerson is { } p ? M(p) : null,
            w.BigOne is { } b ? new WrappedBigOneDto(b.Description, MoneyDto.Of(b.Minor, b.Currency), b.PaidBy, b.Date) : null,
            w.Banker is { } k ? new WrappedBankerDto(k.Name, k.Percent) : null,
            w.TopCategory is { } c ? new WrappedCategoryDto(c.Category, M(c.Minor)) : null,
            w.BusiestDay is { } d ? new WrappedDayDto(d.Date, d.Count) : null);
        return Results.Ok(new WrappedDto(group.Name, fromDate, toDate, w.FirstOn, w.LastOn, w.Empty, w.ExcludedCount, facts,
            new WrappedYouDto(M(w.MyShare), w.MyCount)));
    }
}
