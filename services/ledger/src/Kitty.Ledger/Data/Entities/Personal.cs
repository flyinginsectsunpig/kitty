namespace Kitty.Ledger.Data.Entities;

/// <summary>Someone's monthly pay and payday (1–31; 29–31 mean the last day of shorter months). Private to them.</summary>
public sealed class PaySettings
{
    public Guid UserId { get; set; }
    public long PayMinor { get; set; }
    public required string Currency { get; set; }
    public int Payday { get; set; }
}

public enum BillRepeat { Monthly, Once }

/// <summary>
/// A bill someone pays on their own (rent, electricity, a car service): monthly on a day, or once on a date. Private to
/// them, never split with a group. Deleting it sets <see cref="DeletedAt"/> so past paid records stay consistent.
/// </summary>
public sealed class Bill
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public required string Name { get; set; }
    /// <summary>What it usually costs; for a bill that varies, an estimate confirmed when it's ticked paid.</summary>
    public long ExpectedMinor { get; set; }
    public required string Currency { get; set; }
    public bool Varies { get; set; }
    public BillRepeat Repeat { get; set; }
    public int? DayOfMonth { get; set; }
    public DateOnly? OnDate { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
}

/// <summary>A bill was paid for the occurrence due on <see cref="DueOn"/>, for <see cref="ActualMinor"/>. One per occurrence.</summary>
public sealed class BillPayment
{
    public Guid BillId { get; set; }
    public DateOnly DueOn { get; set; }
    public long ActualMinor { get; set; }
    public DateTimeOffset PaidAt { get; set; }
}
