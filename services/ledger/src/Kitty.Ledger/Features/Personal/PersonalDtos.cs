namespace Kitty.Ledger.Features.Personal;

public sealed record PayDto(long PayMinor, string Currency, int Payday);

public sealed record PeriodDto(DateOnly Start, DateOnly End);

/// <summary>
/// A bill as it stands in one pay period: when it's due there, and whether it was paid (and for how much). Repeat is
/// "monthly" or "once". PaidDueOn is the date the tick is stored under (it can differ from DueOn after the bill's day
/// was changed): untick with it. Removed is a bill deleted after it was paid this period: shown, counted, read-only.
/// </summary>
public sealed record BillLineDto(Guid Id, string Name, long ExpectedMinor, string Currency, bool Varies, string Repeat,
    int? DayOfMonth, DateOnly? OnDate, DateOnly DueOn, bool Paid, long? ActualMinor, DateOnly? PaidDueOn, bool Removed);

/// <summary>The current pay period: the bills in it (unpaid first, by due date), and one-off bills dated after it.</summary>
public sealed record PersonalDto(PayDto? Pay, PeriodDto Period, IReadOnlyList<BillLineDto> Bills, IReadOnlyList<BillLineDto> Later);

/// <summary>A new bill. The app picks the id and sends its main currency and the phone's date.</summary>
public sealed record CreateBillDto(Guid Id, string Name, long ExpectedMinor, string Currency, bool Varies, string Repeat,
    int? DayOfMonth, DateOnly? OnDate, DateOnly Today);

public sealed record UpdateBillDto(string Name, long ExpectedMinor, string Currency, bool Varies, string Repeat,
    int? DayOfMonth, DateOnly? OnDate, DateOnly Today);

public sealed record PayBillDto(long ActualMinor);
