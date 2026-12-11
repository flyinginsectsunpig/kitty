namespace Kitty.Ledger.Domain.Personal;

/// <summary>A pay period: payday up to the day before the next payday, both ends included.</summary>
public readonly record struct Period(DateOnly Start, DateOnly End);

/// <summary>
/// Pay periods and when bills fall in them, worked out on read (nothing is scheduled). A payday or bill day of 29–31
/// means the last day of a shorter month, as for recurring expenses. "Today" always comes from the person's phone.
/// </summary>
public static class PayPeriods
{
    /// <summary>The given day of a month, or the month's last day when the month is shorter.</summary>
    public static DateOnly DayIn(int day, int year, int month) => new(year, month, Math.Min(day, DateTime.DaysInMonth(year, month)));

    /// <summary>The period containing <paramref name="today"/> for someone paid on <paramref name="payday"/> (1–31).</summary>
    public static Period For(int payday, DateOnly today)
    {
        var thisMonth = DayIn(payday, today.Year, today.Month);
        var previous = new DateOnly(today.Year, today.Month, 1).AddMonths(-1);
        var start = thisMonth <= today ? thisMonth : DayIn(payday, previous.Year, previous.Month);
        var next = InMonthAfter(payday, start);
        return new Period(start, next.AddDays(-1));
    }

    /// <summary>
    /// When a monthly bill on <paramref name="dayOfMonth"/> is due in a period: the first such day on or after the start,
    /// or the period's last day if that would fall after it. So it is due exactly once in every period.
    /// </summary>
    public static DateOnly MonthlyDue(int dayOfMonth, Period p)
    {
        var due = DayIn(dayOfMonth, p.Start.Year, p.Start.Month);
        if (due < p.Start) due = InMonthAfter(dayOfMonth, p.Start);
        return due > p.End ? p.End : due;
    }

    /// <summary>The given day in the month after <paramref name="date"/>'s month.</summary>
    private static DateOnly InMonthAfter(int day, DateOnly date)
    {
        var m = new DateOnly(date.Year, date.Month, 1).AddMonths(1);
        return DayIn(day, m.Year, m.Month);
    }
}
