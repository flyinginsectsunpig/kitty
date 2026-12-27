using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain.Fx;
using Kitty.Ledger.Domain.Splits;

namespace Kitty.Ledger.Domain.Wrapped;

/// <summary>The biggest expense, in its own currency (it was picked by its amount in the group's currency).</summary>
public sealed record WrappedBigOne(string Description, long Minor, string Currency, string PaidBy, DateOnly Date);

public sealed record WrappedBanker(string Name, int Percent);

public sealed record WrappedCategory(string Category, long Minor);

public sealed record WrappedDay(DateOnly Date, int Count);

/// <summary>
/// A group's story for a date range, in the group's currency. Moments with nothing to say are null. MyShare and
/// MyCount are the viewer's own and never leave the ledger except to that viewer.
/// </summary>
public sealed record WrappedSummary(long Total, int Count, int MemberCount, long? PerPerson, WrappedBigOne? BigOne, WrappedBanker? Banker,
    WrappedCategory? TopCategory, WrappedDay? BusiestDay, long MyShare, int MyCount, DateOnly? FirstOn, DateOnly? LastOn, int ExcludedCount)
{
    public bool Empty => Count == 0;
}

/// <summary>
/// Kitty Wrapped's facts (phase 6c design). Each row counts at its amount in the group's currency: its own amount, or
/// the amount converted at its saved rate. Foreign rows with no saved rate are left out and counted.
/// </summary>
public static class WrappedFacts
{
    private sealed record Counted(Expense Row, long Minor, IReadOnlyList<Share> Payers, IReadOnlyList<Share> Shares);

    public static WrappedSummary Compute(string groupCurrency, IReadOnlyList<Expense> rows, Guid me, IReadOnlyDictionary<Guid, string> names)
    {
        var counted = new List<Counted>();
        var excluded = 0;
        foreach (var e in rows)
        {
            var currency = e.Currency.Trim();
            var payers = e.Payers.Select(p => new Share(p.MemberId, p.AmountMinor)).ToList();
            var shares = e.Shares.Select(s => new Share(s.MemberId, s.AmountMinor)).ToList();
            if (currency == groupCurrency)
                counted.Add(new Counted(e, e.AmountMinor, payers, shares));
            else if (e.FxRate is { } rate && e.ConvertedAmountMinor is { } converted)
                counted.Add(new Counted(e, converted, FxConverter.Spread(payers, rate, currency, groupCurrency),
                    FxConverter.Spread(shares, rate, currency, groupCurrency)));
            else
                excluded++;
        }

        string Name(Guid id) => names.GetValueOrDefault(id) ?? "someone";
        var total = counted.Sum(c => c.Minor);
        var memberCount = counted.SelectMany(c => c.Shares).Where(s => s.Minor > 0).Select(s => s.MemberId).Distinct().Count();

        var big = counted.OrderByDescending(c => c.Minor).ThenByDescending(c => c.Row.OccurredOn).ThenBy(c => c.Row.Id).FirstOrDefault();
        var bigOne = big is null ? null : new WrappedBigOne(big.Row.Description, big.Row.AmountMinor, big.Row.Currency.Trim(),
            big.Row.Payers.Count == 0 ? "Shared funds" : big.Row.Payers.Count == 1 ? Name(big.Row.Payers[0].MemberId) : $"{big.Row.Payers.Count} people", big.Row.OccurredOn);

        var banker = total == 0 ? null : counted.SelectMany(c => c.Payers).GroupBy(p => p.MemberId)
            .Select(g => (Name: Name(g.Key), Paid: g.Sum(p => p.Minor)))
            .OrderByDescending(p => p.Paid).ThenBy(p => p.Name, StringComparer.Ordinal)
            .Select(p => new WrappedBanker(p.Name, (int)Math.Round(100m * p.Paid / total, MidpointRounding.AwayFromZero)))
            .FirstOrDefault();

        var topCategory = counted.GroupBy(c => c.Row.Category).Select(g => new WrappedCategory(g.Key, g.Sum(c => c.Minor)))
            .OrderByDescending(c => c.Minor).ThenBy(c => c.Category, StringComparer.Ordinal).FirstOrDefault();

        var busiest = counted.GroupBy(c => c.Row.OccurredOn).Select(g => new WrappedDay(g.Key, g.Count()))
            .OrderByDescending(d => d.Count).ThenBy(d => d.Date).FirstOrDefault();

        var mine = counted.Select(c => c.Shares.Where(s => s.MemberId == me).Sum(s => s.Minor)).ToList();
        return new WrappedSummary(total, counted.Count, memberCount,
            memberCount == 0 || counted.Any(c => c.Shares.Count == 0) ? null : (total + memberCount / 2) / memberCount,
            bigOne, banker, topCategory, busiest is { Count: >= 2 } ? busiest : null,
            mine.Sum(), mine.Count(m => m > 0),
            counted.Count == 0 ? null : counted.Min(c => c.Row.OccurredOn), counted.Count == 0 ? null : counted.Max(c => c.Row.OccurredOn),
            excluded);
    }
}
