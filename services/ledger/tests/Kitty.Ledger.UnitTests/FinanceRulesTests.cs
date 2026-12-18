using Kitty.Ledger.Domain.Planning;

namespace Kitty.Ledger.UnitTests;

public class FinanceRulesTests
{
    [Fact]
    public void A_budget_can_be_exceeded_but_a_bill_or_savings_balance_cannot_be_overdrawn()
    {
        Assert.Equal(150000, FinanceRules.Remaining(500000, 200000 + 150000));
        Assert.Equal(-15000, FinanceRules.BudgetLeft(400000, 265000 + 150000));
        Assert.Equal(20000, FinanceRules.Available(50000, 0, 30000));
        Assert.Throws<ArgumentOutOfRangeException>(() => FinanceRules.Remaining(10, 11));
        Assert.Throws<ArgumentOutOfRangeException>(() => FinanceRules.Available(long.MaxValue, 1, long.MaxValue));
        Assert.Throws<ArgumentOutOfRangeException>(() => FinanceRules.BudgetLeft(50, -1));
    }

    [Fact]
    public void Calendar_uses_original_day_after_short_month()
    {
        var january = new DateOnly(2028, 1, 31);
        Assert.Equal(new DateOnly(2028, 2, 29), FinanceRules.MonthlyDue(january, 1));
        Assert.Equal(new DateOnly(2028, 3, 31), FinanceRules.MonthlyDue(january, 2));
    }
}
