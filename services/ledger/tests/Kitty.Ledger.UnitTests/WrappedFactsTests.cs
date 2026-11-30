using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain.Wrapped;

namespace Kitty.Ledger.UnitTests;

public class WrappedFactsTests
{
    private static readonly Guid A = Guid.Parse("00000000-0000-0000-0000-00000000000a");
    private static readonly Guid B = Guid.Parse("00000000-0000-0000-0000-00000000000b");
    private static readonly Guid C = Guid.Parse("00000000-0000-0000-0000-00000000000c");
    private static readonly Dictionary<Guid, string> Names = new() { [A] = "Ama", [B] = "Bongi", [C] = "Cara" };
    private static readonly DateOnly Nov1 = new(2026, 11, 1);

    /// <summary>An equal split in ZAR (or another currency, with an optional saved rate).</summary>
    private static Expense Row(string description, long minor, Guid payer, Guid[] sharers, DateOnly? on = null, string currency = "ZAR",
        string category = "food", decimal? rate = null, long? converted = null)
    {
        var each = minor / sharers.Length;
        var shares = sharers.Select((m, i) => new ExpenseShare { MemberId = m, AmountMinor = each + (i < minor % sharers.Length ? 1 : 0) }).ToList();
        return new Expense
        {
            Id = Guid.NewGuid(), Description = description, Category = category, Currency = currency, AmountMinor = minor,
            OccurredOn = on ?? Nov1, FxRate = rate, ConvertedAmountMinor = converted,
            Payers = [new ExpensePayer { MemberId = payer, AmountMinor = minor }], Shares = shares,
        };
    }

    private static WrappedSummary Compute(params Expense[] rows) => WrappedFacts.Compute("ZAR", rows, A, Names);

    [Fact]
    public void Totals_and_per_person()
    {
        var w = Compute(Row("Petrol", 30000, A, [A, B, C]), Row("Snacks", 10000, B, [A, B]));
        Assert.Equal(40000, w.Total);
        Assert.Equal(2, w.Count);
        Assert.Equal(3, w.MemberCount);
        Assert.Equal(13333, w.PerPerson);
        Assert.False(w.Empty);
    }

    [Fact]
    public void Big_one_is_largest_in_group_currency_shown_in_its_own()
    {
        var w = Compute(Row("Petrol", 30000, A, [A, B]), Row("Hotel", 5000, B, [A, B], currency: "USD", rate: 18m, converted: 90000));
        Assert.Equal(new WrappedBigOne("Hotel", 5000, "USD", "Bongi", Nov1), w.BigOne);
        Assert.Equal(120000, w.Total);
    }

    [Fact]
    public void Big_one_paid_by_several_says_how_many()
    {
        var row = Row("Braai", 30000, A, [A, B]);
        row.Payers = [new ExpensePayer { MemberId = A, AmountMinor = 20000 }, new ExpensePayer { MemberId = B, AmountMinor = 10000 }];
        Assert.Equal("2 people", Compute(row).BigOne!.PaidBy);
    }

    [Fact]
    public void Banker_has_the_largest_share_of_payments() =>
        Assert.Equal(new WrappedBanker("Ama", 75), Compute(Row("Petrol", 30000, A, [A, B]), Row("Snacks", 10000, B, [A, B])).Banker);

    [Fact]
    public void Busiest_day_needs_two()
    {
        Assert.Null(Compute(Row("a", 100, A, [A, B], Nov1), Row("b", 100, A, [A, B], Nov1.AddDays(1))).BusiestDay);
        var w = Compute(Row("a", 100, A, [A, B], Nov1.AddDays(2)), Row("b", 100, A, [A, B], Nov1.AddDays(2)),
            Row("c", 100, A, [A, B], Nov1), Row("d", 100, A, [A, B], Nov1));
        Assert.Equal(new WrappedDay(Nov1, 2), w.BusiestDay);
        Assert.Equal((Nov1, Nov1.AddDays(2)), (w.FirstOn, w.LastOn));
    }

    [Fact]
    public void Top_category_by_group_currency_total() =>
        Assert.Equal(new WrappedCategory("accommodation", 90000),
            Compute(Row("Petrol", 30000, A, [A, B], category: "transport"), Row("Hotel", 5000, B, [A, B], currency: "USD",
                category: "accommodation", rate: 18m, converted: 90000)).TopCategory);

    [Fact]
    public void Only_unconverted_rows_is_empty_with_excluded_count()
    {
        var w = Compute(Row("Hotel", 5000, B, [A, B], currency: "USD"));
        Assert.True(w.Empty);
        Assert.Equal(1, w.ExcludedCount);
        Assert.Equal((0L, 0, 0), (w.Total, w.Count, w.MemberCount));
        Assert.Null(w.PerPerson);
        Assert.Null(w.BigOne);
        Assert.Null(w.Banker);
        Assert.Null(w.TopCategory);
        Assert.Null(w.BusiestDay);
        Assert.Null(w.FirstOn);
    }

    [Fact]
    public void You_is_my_share_and_count()
    {
        var w = Compute(Row("Petrol", 30000, A, [A, B, C]), Row("Snacks", 10000, B, [B, C]));
        Assert.Equal((10000L, 1), (w.MyShare, w.MyCount));
    }

    [Fact]
    public void Foreign_payers_and_shares_are_spread_at_the_saved_rate()
    {
        // USD 10.00 at 18: R180,00, paid by Bongi, half each.
        var w = Compute(Row("Hotel", 1000, B, [A, B], currency: "USD", rate: 18m, converted: 18000));
        Assert.Equal(new WrappedBanker("Bongi", 100), w.Banker);
        Assert.Equal(9000, w.MyShare);
    }
}
