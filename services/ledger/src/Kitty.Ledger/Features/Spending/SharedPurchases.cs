using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Spending;

// Reporting projections only. No fabricated payer or share enters the balance ledger.
internal static class SharedPurchases
{
    internal static async Task<List<Expense>> ReadAsync(LedgerDbContext db, Guid groupId, DateOnly? start,
        DateOnly? to, string? category, string? text, CancellationToken ct)
    {
        var purchases = from e in db.PlanEntries.AsNoTracking()
                        join item in db.PlanRecords on e.ItemId equals item.Id
                        join g in db.Groups on e.GroupId equals g.Id
                        where e.GroupId == groupId && item.GroupId == groupId && !e.Reversed && e.ExpenseId == null &&
                            (e.Action == "pay" || e.Action == "spend") &&
                            (!start.HasValue || e.Date >= start) && (!to.HasValue || e.Date <= to) &&
                            (category == null || category == item.Category)
                        select new { e.Id, e.Date, e.AmountMinor, item.Title, item.Category, g.BaseCurrency };
        var values = await purchases.ToListAsync(ct);
        return values.Where(p => text == null || p.Title.Contains(text, StringComparison.OrdinalIgnoreCase))
            .Select(p => new Expense
            {
                Id = p.Id, GroupId = groupId, Category = p.Category, Currency = p.BaseCurrency.Trim(),
                Description = p.Title, AmountMinor = p.AmountMinor, OccurredOn = p.Date,
                CreatedAt = new DateTimeOffset(p.Date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc))
            }).ToList();
    }
}
