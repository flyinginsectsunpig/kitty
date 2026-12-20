namespace Kitty.Ledger.Features.Planning;

public sealed record PlanDto(int Version, string Currency, string Month, bool Household, Guid? CoordinatorId,
    Guid MeId, bool Reminders, PlanItemDto[] Items, PlanEventDto[] Activity, Guid[] RemovedIds, int MissingRates);
public sealed record PlanItemDto(Guid Id, string Kind, string Title, string Category, long AmountMinor, long UsedMinor,
    long RemainingMinor, DateOnly? DueOn, bool Monthly, bool Estimated, Guid? ClaimedBy, Guid? HolderId, bool Closed,
    string? BudgetPeriod = null, DateOnly? BudgetEndsOn = null, long? AskPerMemberMinor = null);
public sealed record PlanEventDto(Guid Id, Guid? ItemId, string Action, Guid ActorId, long AmountMinor, DateOnly Date,
    Guid? SourceId, bool Reversed, string Note, Guid? MemberId);
public sealed record PlanCommand(Guid Id, int Version, string Month, string Action, Guid? ItemId = null,
    string? Title = null, string? Category = null, long AmountMinor = 0, DateOnly? DueOn = null,
    bool Monthly = false, bool Estimated = false, Guid? MemberId = null, Guid? SourceId = null,
    DateOnly? Date = null, string? Note = null, Dictionary<Guid, long>? Weights = null, bool Pooled = false,
    string? BudgetPeriod = null, DateOnly? BudgetEndsOn = null);
