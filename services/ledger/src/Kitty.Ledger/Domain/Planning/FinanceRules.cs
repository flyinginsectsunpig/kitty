namespace Kitty.Ledger.Domain.Planning;

public static class FinanceRules
{
    public static long Remaining(long target, long paid)
    {
        if (target <= 0 || paid < 0 || paid > target) throw new ArgumentOutOfRangeException(nameof(paid));
        return target - paid;
    }

    public static long Available(long deposits, long withdrawals, long spending)
    {
        if (deposits < 0 || withdrawals < 0 || spending < 0 || withdrawals > deposits || spending > deposits - withdrawals)
            throw new ArgumentOutOfRangeException(nameof(spending));
        return deposits - withdrawals - spending;
    }

    public static long BudgetLeft(long cap, long spending)
    {
        if (cap <= 0 || spending < 0) throw new ArgumentOutOfRangeException(nameof(spending));
        return cap - spending;
    }

    public static DateOnly MonthlyDue(DateOnly firstDue, int offset)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(offset);
        return firstDue.AddMonths(offset);
    }
}
