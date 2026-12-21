namespace Kitty.Ledger.Data.Entities;

public sealed class PlanBoard
{
    public Guid GroupId { get; set; }
    public int Version { get; set; }
    public List<PlanRecord> Items { get; } = [];
    public List<PlanEntry> Events { get; } = [];
    public List<PlanAlert> Alerts { get; } = [];
    public List<PlanListItem> ListItems { get; } = [];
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
    /// <summary>
    /// The estimate a monthly bill's first record carried before it was finalised, so later months keep estimating it; null on
    /// every other record, and on series finalised before this was kept.
    /// </summary>
    public long? SeriesEstimateMinor { get; set; }
    public bool Estimated { get; set; }
    public bool Cancelled { get; set; }
    /// <summary>What each member is asked to put in; stored ahead of pots, which will write it.</summary>
    public long? AskPerMemberMinor { get; set; }
    /// <summary>One of <see cref="BudgetPeriods.All"/> on a budget; null on budgets from before periods existed, which are monthly.</summary>
    public string? BudgetPeriod { get; set; }
    /// <summary>The last day, inclusive, an until budget counts tagged spending; null for every other record.</summary>
    public DateOnly? BudgetEndsOn { get; set; }
}

public static class BudgetPeriods
{
    public const string Monthly = "monthly";
    public const string Until = "until";
    public static readonly IReadOnlySet<string> All = new HashSet<string>([Monthly, Until], StringComparer.Ordinal);
}

public sealed class PlanEntry
{
    public Guid Id { get; set; }
    public Guid GroupId { get; set; }
    public int Sequence { get; set; }
    public Guid? ItemId { get; set; }
    /// <summary>The list item a list entry changed; a plain id, null on every other entry.</summary>
    public Guid? ListItemId { get; set; }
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

/// <summary>
/// One thing to get on a shared list, a plan record of kind 'list' in the same group. Its price is only an estimate:
/// nothing is spent or owed for it until a shop is finished.
/// </summary>
public sealed class PlanListItem
{
    public Guid Id { get; set; }
    public Guid GroupId { get; set; }
    public Guid PlanId { get; set; }
    public required string Text { get; set; }
    public int? Quantity { get; set; }
    public long? EstimatedPriceMinor { get; set; }
    /// <summary>The member who added it; a plain id, kept after they leave.</summary>
    public Guid AddedById { get; set; }
    /// <summary>Its place on the list from 0; the writer keeps one list's positions distinct.</summary>
    public int Position { get; set; }
    public bool Ticked { get; set; }
}
