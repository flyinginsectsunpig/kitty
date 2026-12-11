using FsCheck.Xunit;
using Kitty.Ledger.Domain.Personal;

namespace Kitty.Ledger.UnitTests;

public class PayPeriodTests
{
    private static DateOnly D(string iso) => DateOnly.Parse(iso);

    [Theory]
    [InlineData(1, "2026-12-11", "2026-12-01", "2026-12-31")]
    [InlineData(25, "2026-12-11", "2026-11-25", "2026-12-24")]
    [InlineData(25, "2026-12-25", "2026-12-25", "2027-01-24")]
    [InlineData(31, "2027-02-15", "2027-01-31", "2027-02-27")]
    [InlineData(31, "2027-02-28", "2027-02-28", "2027-03-30")]
    public void A_period_runs_from_payday_to_the_day_before_the_next(int payday, string today, string start, string end)
    {
        Assert.Equal(new Period(D(start), D(end)), PayPeriods.For(payday, D(today)));
    }

    [Theory]
    [InlineData(1, "2026-11-25", "2026-12-24", "2026-12-01")]
    [InlineData(30, "2026-11-25", "2026-12-24", "2026-11-30")]
    [InlineData(31, "2027-02-01", "2027-02-28", "2027-02-28")]
    [InlineData(28, "2027-01-31", "2027-02-27", "2027-02-27")] // the 28th would fall after the period: clamped to its end
    public void A_monthly_bill_is_due_once_in_each_period(int day, string start, string end, string due)
    {
        Assert.Equal(D(due), PayPeriods.MonthlyDue(day, new Period(D(start), D(end))));
    }

    [Property(MaxTest = 500)]
    public bool Periods_tile_and_every_monthly_bill_falls_inside(byte paydayRaw, ushort dayOffset, byte billDayRaw)
    {
        var payday = paydayRaw % 31 + 1;
        var billDay = billDayRaw % 31 + 1;
        var today = new DateOnly(2026, 1, 1).AddDays(dayOffset % (3 * 366));
        var p = PayPeriods.For(payday, today);
        var next = PayPeriods.For(payday, p.End.AddDays(1));
        var due = PayPeriods.MonthlyDue(billDay, p);
        return p.Start <= today && today <= p.End && next.Start == p.End.AddDays(1) && p.Start <= due && due <= p.End;
    }

    [Fact]
    public void DayIn_clamps_to_the_month()
    {
        Assert.Equal(D("2027-02-28"), PayPeriods.DayIn(31, 2027, 2));
        Assert.Equal(D("2028-02-29"), PayPeriods.DayIn(30, 2028, 2));
        Assert.Equal(D("2026-12-15"), PayPeriods.DayIn(15, 2026, 12));
    }
}
