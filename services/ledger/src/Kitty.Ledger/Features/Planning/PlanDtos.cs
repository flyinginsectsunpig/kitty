namespace Kitty.Ledger.Features.Planning;

public sealed record PlanDto(int Version, string Currency, string Month, bool Household, Guid? CoordinatorId,
    Guid MeId, bool Reminders, PlanItemDto[] Items, PlanEventDto[] Activity, Guid[] RemovedIds, int MissingRates);
public sealed record PlanItemDto(Guid Id, string Kind, string Title, string Category, long AmountMinor, long UsedMinor,
    long RemainingMinor, DateOnly? DueOn, bool Monthly, bool Estimated, Guid? ClaimedBy, Guid? HolderId, bool Closed,
    string? BudgetPeriod = null, DateOnly? BudgetEndsOn = null, long? AskPerMemberMinor = null);
public sealed record PlanEventDto(Guid Id, Guid? ItemId, string Action, Guid ActorId, long AmountMinor, DateOnly Date,
    Guid? SourceId, bool Reversed, string Note, Guid? MemberId, Guid? ListItemId = null);
public sealed record PlanCommand(Guid Id, int Version, string Month, string Action, Guid? ItemId = null,
    string? Title = null, string? Category = null, long AmountMinor = 0, DateOnly? DueOn = null,
    bool Monthly = false, bool Estimated = false, Guid? MemberId = null, Guid? SourceId = null,
    DateOnly? Date = null, string? Note = null, Dictionary<Guid, long>? Weights = null, bool Pooled = false,
    string? BudgetPeriod = null, DateOnly? BudgetEndsOn = null, long? AskPerMemberMinor = null)
{
    /// <summary>Set only by the typed list routes; internal, so no /planning body can carry one or reach a list.</summary>
    internal ListChange? List { get; init; }
    /// <summary>Set only by the typed checkout route, so neither /planning nor any other route can finish a shop.</summary>
    internal CheckoutChange? Checkout { get; init; }
}

/// <summary>What a list operation names: the item to set, a new item's details, or every item in its new order.</summary>
internal sealed record ListChange(Guid? ItemId = null, string? Text = null, int? Quantity = null,
    long? EstimatedPriceMinor = null, Guid[]? Order = null);

/// <summary>What finishing a shop names: how it is paid, every item ticked now, and the budget or pot it uses.</summary>
internal sealed record CheckoutChange(CheckoutMode Mode, Guid[] Ticked, Guid? BudgetId = null, Guid? PotId = null);

public enum PlanResourceKind { Bill, Budget, Pot, List }

/// <summary>How a finished shop is paid: split between members by weight, the shopper's own in a household, or from a pot.</summary>
public enum CheckoutMode { Split, Household, Pot }

/// <summary>Who keeps a pot's money: each member what they put in (savings), or one holder (a collection).</summary>
public enum PotCustody { Members, Holder }

/// <summary>
/// A plan as the typed resources show it. Savings and collections are both pots; a pot without a target has no target or
/// remaining. Pledges are promises, never money; AskLeftMinor is what the caller still owes the pot's ask in actual money.
/// A list holds no money either: no target or remaining, only ItemCount items of which ItemsLeft are still unticked.
/// </summary>
public sealed record PlanResourceDto(Guid Id, PlanResourceKind Kind, string Title, string Category, long? TargetMinor,
    long UsedMinor, long? RemainingMinor, DateOnly? DueOn, bool Monthly, bool Estimated, Guid? ClaimedBy, Guid? HolderId,
    bool Closed, PotCustody? Custody, long PledgedMinor, long? AskPerMemberMinor, long? AskLeftMinor, string? BudgetPeriod,
    DateOnly? BudgetEndsOn, int? ItemCount = null, int? ItemsLeft = null);
public sealed record PlanResourceListDto(int Version, string Currency, string Month, bool Household, Guid? CoordinatorId,
    Guid MeId, PlanResourceDto[] Plans, int MissingRates);
public sealed record PlanResourceDetailDto(int Version, string Currency, string Month, Guid MeId, PlanResourceDto Plan,
    PlanEventDto[] Activity, int MissingRates, ListItemDto[]? Items = null);
/// <summary>An item on a list, in list order; its price is an estimate and no money.</summary>
public sealed record ListItemDto(Guid Id, string Text, int? Quantity, long? EstimatedPriceMinor, Guid AddedById, int Position, bool Ticked);
/// <summary>One open plan across the caller's groups, in its own group's currency.</summary>
public sealed record MyPlanDto(Guid GroupId, string GroupName, string GroupKind, string Currency, PlanResourceDto Plan, bool NeedsYou);

/// <summary>Id names the new plan and is its operation ID. A pot may leave TargetMinor out; Month places a budget; a list takes only a title and category.</summary>
public sealed record CreatePlanRequest(Guid Id, int Version, PlanResourceKind? Kind, string? Title, string? Category = null,
    long? TargetMinor = null, DateOnly? DueOn = null, bool Monthly = false, bool Estimated = false, Guid? HolderId = null,
    long? AskPerMemberMinor = null, string? BudgetPeriod = null, DateOnly? BudgetEndsOn = null, string? Month = null);
/// <summary>Send a new title, or Closed true to close; a pot closes only once it holds nothing.</summary>
public sealed record UpdatePlanRequest(Guid Id, int Version, string? Title = null, bool? Closed = null);
public sealed record PlanContributionRequest(Guid Id, int Version, long AmountMinor, DateOnly? Date = null, string? Note = null);
public sealed record PlanPledgeRequest(Guid Id, int Version, long AmountMinor, string? Note = null);
/// <summary>A new payment (Pooled from a household's shared money, or split by Weights), or ExpenseId to link one already recorded.</summary>
public sealed record PlanPaymentRequest(Guid Id, int Version, long AmountMinor, DateOnly? Date = null, string? Note = null,
    Guid? ExpenseId = null, bool Pooled = false, Dictionary<Guid, long>? Weights = null);
/// <summary>Pooled confirms a new purchase from held money; ExpenseId links a purchase the spender already recorded.</summary>
public sealed record PlanSpendRequest(Guid Id, int Version, long AmountMinor, DateOnly? Date = null, string? Note = null,
    Guid? ExpenseId = null, bool Pooled = false);
public sealed record PlanRefundRequest(Guid Id, int Version, Guid MemberId, long AmountMinor, DateOnly? Date = null, string? Note = null);
public sealed record PlanWithdrawalRequest(Guid Id, int Version, long AmountMinor, DateOnly? Date = null, string? Note = null);
public sealed record PlanReversalRequest(Guid Id, int Version, Guid EntryId, string? Note = null);
/// <summary>Id names the new item and is its operation ID; quantity and estimated price are optional, and the price is no money.</summary>
public sealed record AddListItemRequest(Guid Id, int Version, string? Text, int? Quantity = null, long? EstimatedPriceMinor = null);
/// <summary>The tick state the item should end in, never a toggle: sending the state it already has leaves it there.</summary>
public sealed record SetListItemRequest(Guid Id, int Version, bool? Ticked);
/// <summary>Every item on the list exactly once, first to last.</summary>
public sealed record ReorderListItemsRequest(Guid Id, int Version, Guid[]? ItemIds);
/// <summary>
/// Finishes a shop. AmountMinor is the receipt total in the group's currency as the shopper confirms it, never the estimates
/// added up; TickedIds is every item ticked now, exactly. Split by Weights, the shopper's own in a household, or spent from
/// a pot the shopper holds; BudgetId tags the expense to an open budget covering Date.
/// </summary>
public sealed record CheckoutListRequest(Guid Id, int Version, CheckoutMode? Mode, long AmountMinor, DateOnly? Date, Guid[]? TickedIds,
    Guid? BudgetId = null, Guid? PotId = null, Dictionary<Guid, long>? Weights = null, string? Note = null);
