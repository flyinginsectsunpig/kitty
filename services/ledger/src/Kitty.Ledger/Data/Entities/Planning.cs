namespace Kitty.Ledger.Data.Entities;

public sealed class PlanBoard
{
    public Guid GroupId { get; set; }
    public int Version { get; set; }
    public Guid? CoordinatorId { get; set; }
    public List<PlanRecord> Items { get; } = [];
    public List<PlanEntry> Events { get; } = [];
    public List<PlanAlert> Alerts { get; } = [];
}

public sealed class PlanRecord
{
    public Guid Id { get; set; }
    public Guid GroupId { get; set; }
    public required string Kind { get; set; }
    public required string Title { get; set; }
    public required string Category { get; set; }
    public Guid CreatorId { get; set; }
    public Guid? HolderId { get; set; }
    public Guid? ClaimedBy { get; set; }
    public long AmountMinor { get; set; }
    public DateOnly? DueOn { get; set; }
    public Guid? SeriesId { get; set; }
    public bool Estimated { get; set; }
    public bool Cancelled { get; set; }
}

public sealed class PlanEntry
{
    public Guid Id { get; set; }
    public Guid GroupId { get; set; }
    public int Sequence { get; set; }
    public Guid? ItemId { get; set; }
    public Guid ActorId { get; set; }
    public Guid? MemberId { get; set; }
    public required string Action { get; set; }
    public long AmountMinor { get; set; }
    public DateOnly Date { get; set; }
    public Guid? ExpenseId { get; set; }
    public Guid? ReversesId { get; set; }
    public bool Reversed { get; set; }
    public required string Note { get; set; }
}

public sealed class PlanAlert
{
    public Guid GroupId { get; set; }
    public Guid MemberId { get; set; }
    public DateOnly? LastSent { get; set; }
}
