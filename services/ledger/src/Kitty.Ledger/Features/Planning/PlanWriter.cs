using Kitty.Contracts.Events.V1;
using Kitty.Ledger.Data;
using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Domain.Splits;
using Kitty.Ledger.Features.Balances;
using Kitty.Ledger.Features.Expenses;
using Kitty.Ledger.Features.Groups;
using Kitty.Ledger.Features.Notifications;
using Kitty.Ledger.Infrastructure;
using Kitty.Ledger.Infrastructure.Audit;
using Kitty.Ledger.Infrastructure.Messaging;
using Microsoft.EntityFrameworkCore;

namespace Kitty.Ledger.Features.Planning;

public sealed partial class PlanWriter(LedgerDbContext db, AuditWriter audit, Outbox outbox, Notifier notifier, TimeProvider clock)
{
    private static void Require(bool valid, string message)
    {
        if (!valid) throw new PlanProblem(message);
    }

    private static void Positive(long value) =>
        Require(value is > 0 and <= SplitCalculator.MaxTotalMinor, "Enter a positive amount within the expense limit.");

    public Task ApplyAsync(Group group, PlanBoard board, CallerContext caller, PlanCommand cmd,
        DateOnly month, DateOnly today, CancellationToken ct) => ApplyAsync(group, board, caller, cmd, month, today, false, ct);

    /// <summary>Only typed plan creation passes targetless, so the legacy route never makes a pot without a target.</summary>
    internal async Task ApplyAsync(Group group, PlanBoard board, CallerContext caller, PlanCommand cmd,
        DateOnly month, DateOnly today, bool targetless, CancellationToken ct)
    {
        var me = caller.Member.Id;
        var date = cmd.Date ?? today;
        Require(date <= today && date.Year >= 1900, "Choose an actual date on or before today.");
        var entry = new PlanEntry
        {
            Id = cmd.Id, GroupId = group.Id, Sequence = ++board.Version, Action = cmd.Action,
            ActorId = me, Date = date, Note = cmd.Note?.Trim() ?? ""
        };
        switch (cmd.Action)
        {
            case "household":
                Require(group.Kind == GroupKinds.Casual && group.CoordinatorMemberId == null && group.CreatedByUserId == caller.User.Id,
                    "Only the group creator can enable a household.");
                audit.Record(caller.User.Id, group.Id, GroupEndpoints.EntityType, group.Id, AuditActions.Updated,
                    new Dictionary<string, string?> { ["kind"] = group.Kind }, new Dictionary<string, string?> { ["kind"] = GroupKinds.Household });
                group.Kind = GroupKinds.Household;
                group.CoordinatorMemberId = me;
                await ExpireInvitesAsync(group.Id, ct);
                break;
            case "transfer":
            case "remove":
                Require(group.CoordinatorMemberId == me, "Only the household coordinator can change membership.");
                var member = group.Members.SingleOrDefault(m => m.Id == cmd.MemberId && m.UserId != null && m.Id != me)
                    ?? throw new PlanProblem("Choose another active member.");
                entry.MemberId = member.Id;
                if (cmd.Action == "transfer") group.CoordinatorMemberId = member.Id;
                else await RemoveAsync(board, member, ct);
                await ExpireInvitesAsync(group.Id, ct);
                break;
            case "reminders":
                var alert = board.Alerts.SingleOrDefault(a => a.MemberId == me);
                if (alert == null) board.Alerts.Add(new PlanAlert { MemberId = me, GroupId = group.Id });
                else board.Alerts.Remove(alert);
                break;
            case "bill":
            case "collection":
            case "budget":
            case "goal":
                Create(group, board, entry, cmd, month, targetless);
                break;
            case "list":
                // Only the typed list route marks a list, so /planning cannot make one.
                Require(cmd.List is not null, "Unknown planning operation.");
                CreateList(group, entry, cmd);
                break;
            default:
                var item = board.Items.SingleOrDefault(i => i.Id == cmd.ItemId)
                    ?? throw new PlanProblem("Choose an item in this group.");
                entry.ItemId = item.Id;
                await ChangeAsync(group, board, caller, cmd, item, entry, ct);
                break;
        }
        db.PlanEntries.Add(entry);
    }

    private Task ExpireInvitesAsync(Guid id, CancellationToken ct) =>
        db.Invites.Where(i => i.GroupId == id && i.UsedAt == null && i.ExpiresAt > clock.GetUtcNow())
            .ExecuteUpdateAsync(u => u.SetProperty(i => i.ExpiresAt, clock.GetUtcNow()), ct);

    private async Task RemoveAsync(PlanBoard board, Member target, CancellationToken ct)
    {
        var schedules = await db.RecurringSchedules.Where(s => s.GroupId == board.GroupId && s.DeletedAt == null && !s.Paused).ToListAsync(ct);
        foreach (var schedule in schedules.Where(s => s.CreatedByUserId == target.UserId ||
                     s.Template.Payers.Any(p => p.MemberId == target.Id) ||
                     s.Template.Split.Participants.Any(p => p.MemberId == target.Id)))
        {
            schedule.Paused = true;
            schedule.UpdatedAt = clock.NowMicros();
            schedule.Version++;
            outbox.RecurringScheduleChanged(schedule);
        }
        foreach (var i in board.Items)
        {
            var entries = board.Events.Where(e => e.ItemId == i.Id && !e.Reversed).ToList();
            Require(i.Kind != "collection" || i.HolderId != target.Id || i.Cancelled ||
                    PlanningEndpoints.Amounts(i, entries).Used == 0, "Resolve the member’s held collection funds first.");
            // What they put into someone else's pot is still theirs while the pot holds money to give back. Once it holds
            // none (all spent or refunded, or closed) no refund is possible, so it never keeps them in the group.
            Require(i.Kind != "collection" || i.Cancelled || PlanningEndpoints.Amounts(i, entries).Used == 0 ||
                    Credited(entries, target.Id) <= 0,
                $"The pot “{i.Title}” still holds money the member put in. Its holder must refund them or spend what it holds first.");
            Require(i.Kind != "goal" || HeldBy(entries, target.Id) == 0, "Resolve the member’s savings first.");
            if (i.ClaimedBy == target.Id) i.ClaimedBy = null;
            if (i.HolderId == target.Id && i.Kind == "collection") i.Cancelled = true;
        }
        // A former member can never settle, so whatever they owe or are owed is settled first, in every currency. Each
        // currency's balance is the truth: debts that only net out once converted to the group's currency still count.
        var open = (await BalanceQueries.LoadAsync(db, board.GroupId, ct)).NetByCurrency()
            .Where(n => n.Value.GetValueOrDefault(target.Id) != 0).Select(n => n.Key).Order(StringComparer.Ordinal).ToArray();
        Require(open.Length == 0, $"Settle up with the member first: they still owe or are owed in {string.Join(", ", open)}.");
        board.Alerts.RemoveAll(a => a.MemberId == target.Id);
        var user = target.UserId!.Value;
        target.FormerUserId = user;
        target.UserId = null;
        target.PaymentDetails = null;
    }

    private void Create(Group group, PlanBoard board, PlanEntry entry, PlanCommand cmd, DateOnly month, bool targetless)
    {
        // Only a new pot may leave its target out; it stores zero, which no record from before pots could hold.
        if (!targetless || cmd.Action != "collection" || cmd.AmountMinor != 0) Positive(cmd.AmountMinor);
        var title = cmd.Title?.Trim() ?? "";
        Require(title.Length is > 0 and <= 120, "Enter a title up to 120 characters.");
        var category = cmd.Category ?? "other";
        Require(Categories.All.Contains(category), "Choose an existing expense category.");
        Require(!cmd.Monthly || (cmd.Action == "bill" && cmd.DueOn != null), "Monthly bills need a first due date.");
        Require(cmd.DueOn is null || cmd.DueOn.Value.Year is >= 1900 and <= 9998, "Check the due date.");
        Require(!cmd.Estimated || cmd.Action == "bill", "Only bills can be estimates.");
        // A budget is monthly unless it runs until a date; only an until budget has an end, no earlier than this month.
        var period = cmd.Action == "budget" ? cmd.BudgetPeriod ?? BudgetPeriods.Monthly : cmd.BudgetPeriod;
        Require(period is null || (cmd.Action == "budget" && BudgetPeriods.All.Contains(period)),
            "Choose a monthly budget or one that runs until a date.");
        Require(period == BudgetPeriods.Until ? cmd.BudgetEndsOn is { } ends && ends >= month && ends.Year <= 9998 : cmd.BudgetEndsOn is null,
            "Only a budget that runs until a date takes an end date, on or after this month.");
        // A monthly budget recurs, so one started in an earlier month and still open already covers this one.
        if (period == BudgetPeriods.Monthly)
            Require(!board.Items.Any(i => i.Kind == "budget" && !i.Cancelled && i.BudgetPeriod != BudgetPeriods.Until &&
                i.Category == category && PlanningEndpoints.Shown(i, month, board)), "A budget for this category already exists this month.");
        var holder = cmd.Action == "collection" ? cmd.MemberId ?? entry.ActorId : (Guid?)null;
        Require(holder == null || group.Members.Any(m => m.Id == holder && m.UserId != null), "Choose an active collector.");
        Require(cmd.AskPerMemberMinor is null || cmd.Action == "collection" && cmd.AskPerMemberMinor is > 0 and <= SplitCalculator.MaxTotalMinor,
            "Only a collection asks each member for an amount, positive and within the expense limit.");
        var item = new PlanRecord
        {
            GroupId = group.Id, Id = cmd.Id, Title = title, Category = category, Kind = cmd.Action, CreatorId = entry.ActorId,
            AmountMinor = cmd.AmountMinor, DueOn = cmd.Action == "budget" ? month : cmd.DueOn, HolderId = holder,
            Estimated = cmd.Estimated, SeriesId = cmd.Monthly ? cmd.Id : null, BudgetPeriod = period, BudgetEndsOn = cmd.BudgetEndsOn,
            AskPerMemberMinor = cmd.AskPerMemberMinor
        };
        db.PlanRecords.Add(item);
        entry.ItemId = item.Id;
        entry.MemberId = holder;
    }

    /// <summary>A list holds no money: a title and category, nothing that could make it read as a bill, budget or pot.</summary>
    private void CreateList(Group group, PlanEntry entry, PlanCommand cmd)
    {
        Require(cmd is { AmountMinor: 0, DueOn: null, Monthly: false, Estimated: false, MemberId: null, AskPerMemberMinor: null,
            BudgetPeriod: null, BudgetEndsOn: null }, "A list has no target, due date, holder, ask or budget period.");
        var title = cmd.Title?.Trim() ?? "";
        Require(title.Length is > 0 and <= 120, "Enter a title up to 120 characters.");
        var category = cmd.Category ?? "other";
        Require(Categories.All.Contains(category), "Choose an existing expense category.");
        db.PlanRecords.Add(new PlanRecord
        {
            GroupId = group.Id, Id = cmd.Id, Title = title, Category = category, Kind = "list", CreatorId = entry.ActorId
        });
        entry.ItemId = cmd.Id;
    }

    private const int MaxListItems = 500;

    /// <summary>
    /// Every change to a list's items but finishing a shop (Shopping.cs), on the locked board. Only this list's items are
    /// found, so another list's or group's never change. Realtime delivery belongs here, in the same transaction as the change.
    /// </summary>
    private void ChangeItems(PlanBoard board, PlanRecord list, PlanEntry entry, ListChange change)
    {
        var items = board.ListItems.Where(i => i.PlanId == list.Id).OrderBy(i => i.Position).ThenBy(i => i.Id).ToList();
        switch (entry.Action)
        {
            case "add_item":
                var text = change.Text?.Trim() ?? "";
                Require(text.Length is > 0 and <= 120, "Enter an item up to 120 characters.");
                Require(change.Quantity is null or (> 0 and <= 9999), "Enter a quantity from 1 to 9999, or none.");
                Require(change.EstimatedPriceMinor is null or (>= 0 and <= SplitCalculator.MaxTotalMinor),
                    "Enter an estimated price of zero or more within the expense limit, or none.");
                Require(items.Count < MaxListItems, $"A list holds up to {MaxListItems} items.");
                // The operation ID names the item, last on the list.
                db.PlanListItems.Add(new PlanListItem
                {
                    Id = entry.Id, GroupId = list.GroupId, PlanId = list.Id, Text = text, Quantity = change.Quantity,
                    EstimatedPriceMinor = change.EstimatedPriceMinor, AddedById = entry.ActorId,
                    Position = items.Count == 0 ? 0 : items[^1].Position + 1
                });
                entry.ListItemId = entry.Id;
                return;
            case "tick_item":
            case "untick_item":
                var item = items.SingleOrDefault(i => i.Id == change.ItemId) ?? throw new PlanProblem("Choose an item on this list.");
                // The state asked for, never a toggle: a repeat or a crossed request leaves it as that request sent it.
                item.Ticked = entry.Action == "tick_item";
                entry.ListItemId = item.Id;
                return;
            case "reorder_items":
                var order = change.Order ?? throw new PlanProblem("Send every item on this list once, in the new order.");
                Require(order.Length == items.Count && order.ToHashSet().SetEquals(items.Select(i => i.Id)),
                    "Send every item on this list once, in the new order.");
                var byId = items.ToDictionary(i => i.Id);
                for (var position = 0; position < order.Length; position++) byId[order[position]].Position = position;
                return;
            default: throw new PlanProblem("Unknown planning operation.");
        }
    }

    /// <summary>The most a collection may take in or be pledged: its target, or the expense limit for a pot without one.</summary>
    private static long Cap(PlanRecord i) => i.Kind == "collection" && i.AmountMinor == 0 ? SplitCalculator.MaxTotalMinor : i.AmountMinor;

    private static long HeldBy(IEnumerable<PlanEntry> entries, Guid member) =>
        entries.Where(e => !e.Reversed && e.ActorId == member).Sum(e => e.Action switch
        {
            "contribute" => e.AmountMinor, "withdraw" or "spend" => -e.AmountMinor, _ => 0L
        });

    internal static long Credited(IEnumerable<PlanEntry> entries, Guid member) =>
        entries.Where(e => !e.Reversed).Sum(e => e.Action switch
        {
            "deposit" when e.ActorId == member => e.AmountMinor,
            "refund" when e.MemberId == member => -e.AmountMinor, _ => 0L
        });

    private async Task ChangeAsync(Group group, PlanBoard board, CallerContext caller, PlanCommand cmd,
        PlanRecord item, PlanEntry entry, CancellationToken ct)
    {
        var me = caller.Member.Id;
        var manager = me == item.CreatorId || me == group.CoordinatorMemberId;
        var entries = board.Events.Where(e => e.ItemId == item.Id && !e.Reversed).ToList();
        var (used, remaining) = PlanningEndpoints.Amounts(item, entries);
        Require(!item.Cancelled || cmd.Action == "stop", "This record is closed.");
        if (item.Kind == "list" || cmd.List is not null)
        {
            // A list holds no money: only its own typed routes reach it, to rename or close it under the usual manager rules
            // or to change its items, finishing a shop included. Other money operations, and anything /planning sends, never apply to it.
            Require(item.Kind == "list", "Only a list has items.");
            Require(cmd.List is not null && cmd.Action is "rename" or "cancel" or "add_item" or "tick_item" or "untick_item" or "reorder_items"
                or "checkout", "A list holds no money.");
            // Finishing a shop is the one list change that moves money, and only its typed route carries what it needs.
            if (cmd.Action == "checkout")
            {
                await CheckoutAsync(group, board, caller, cmd, item, entry, ct);
                return;
            }
            if (cmd.Action is not ("rename" or "cancel"))
            {
                ChangeItems(board, item, entry, cmd.List!);
                return;
            }
        }
        switch (cmd.Action)
        {
            case "claim":
                Require(item.Kind == "bill" && item.ClaimedBy == null && (item.Estimated || remaining > 0), "This bill is paid or already claimed.");
                item.ClaimedBy = me;
                return;
            case "release":
                Require(item.ClaimedBy == me || manager && item.ClaimedBy != null, "Only the owner of this claim or a coordinator can release it.");
                item.ClaimedBy = null;
                return;
            case "stop":
                Require(manager && item.SeriesId != null, "Only the creator or coordinator can stop a series.");
                foreach (var row in board.Items.Where(i => i.SeriesId == item.SeriesId).ToArray()) row.SeriesId = null;
                return;
            case "cancel":
                Require(manager && (used == 0 || item.Kind is "bill" or "budget"), "Return or allocate funds before closing.");
                item.Cancelled = true;
                return;
            case "finalise":
                Positive(cmd.AmountMinor);
                Require(item.Estimated && cmd.AmountMinor >= used && (manager || item.ClaimedBy == me), "Confirm a bill total that covers payments to date.");
                // A series' first record seeds every later month, so it keeps the estimate this total replaces.
                if (item.Id == item.SeriesId) item.SeriesEstimateMinor ??= item.AmountMinor;
                item.AmountMinor = cmd.AmountMinor;
                item.Estimated = false;
                return;
            case "rename":
                var title = cmd.Title?.Trim() ?? "";
                Require(manager && title.Length is > 0 and <= 120, "Only the creator or coordinator can rename it, up to 120 characters.");
                item.Title = title;
                return;
            case "reverse":
                await ReverseAsync(group, item, entries, entry, caller, cmd, ct);
                return;
        }
        Positive(cmd.AmountMinor);
        entry.AmountMinor = cmd.AmountMinor;
        switch (cmd.Action)
        {
            case "pay":
            case "link":
                Require(item.Kind == "bill" && (item.Estimated || cmd.AmountMinor <= remaining), "This payment exceeds the unpaid bill.");
                if (cmd.Action == "link") await LinkAsync(group, entry, cmd, ct);
                else if (cmd.Pooled)
                    Require(group.Kind == GroupKinds.Household && cmd.Weights is not { Count: > 0 }, "Pooled spending requires a household and no split.");
                else await ExpenseAsync(group, item, caller, entry, cmd, ct);
                break;
            case "deposit":
                // Remaining is the target less what is in; against the cap it is the room left, uncapped pots included.
                Require(item.Kind == "collection" && cmd.AmountMinor <= Cap(item) - item.AmountMinor + remaining, "The collection would exceed its target.");
                entry.MemberId = item.HolderId;
                break;
            case "refund":
                var beneficiary = cmd.MemberId ?? me;
                Require(item.Kind == "collection" && item.HolderId == me && cmd.AmountMinor <= used &&
                    cmd.AmountMinor <= Credited(entries, beneficiary), "The collector can refund only available contributor credit.");
                entry.MemberId = beneficiary;
                break;
            case "contribute":
                Require(item.Kind == "goal" && cmd.AmountMinor <= remaining, "Check the savings target and remaining amount.");
                break;
            case "pledge":
                Require(item.Kind is "goal" or "collection" && cmd.AmountMinor <= Cap(item), "Pledge up to the target.");
                foreach (var old in entries.Where(e => e.Action == "pledge" && e.ActorId == me))
                {
                    old.Reversed = true;
                    entry.ReversesId = old.Id;
                }
                break;
            case "withdraw":
                Require(item.Kind == "goal" && cmd.AmountMinor <= HeldBy(entries, me), "Only withdraw funds you hold.");
                break;
            case "spend":
                Require((item.Kind == "collection" && item.HolderId == me && cmd.AmountMinor <= used) ||
                        (item.Kind == "goal" && cmd.AmountMinor <= HeldBy(entries, me)), "Only allocate funds you hold.");
                if (cmd.SourceId != null) await LinkAsync(group, entry, cmd, ct);
                else Require(cmd.Pooled, "Confirm a new purchase from held money or link an existing expense.");
                break;
            default: throw new PlanProblem("Unknown planning operation.");
        }
    }

    private async Task ExpenseAsync(Group group, PlanRecord item, CallerContext caller, PlanEntry entry, PlanCommand cmd, CancellationToken ct) =>
        entry.ExpenseId = await NewExpenseAsync(group, item.Title, item.Category, null, caller, entry.Date, cmd.AmountMinor, cmd.Weights, ct);

    /// <summary>One ordinary expense the caller paid, split by weights or theirs alone, and tagged to a budget when one is given.</summary>
    private async Task<Guid> NewExpenseAsync(Group group, string title, string category, Guid? budget, CallerContext caller,
        DateOnly date, long amount, Dictionary<Guid, long>? split, CancellationToken ct)
    {
        var me = caller.Member.Id;
        var weights = split is { Count: > 0 } ? split : new Dictionary<Guid, long> { [me] = 1 };
        var body = new ExpenseWriteDto(Guid.NewGuid(), title, category, group.BaseCurrency.Trim(),
            amount, date, [new PayerDto(me, amount)],
            new SplitDto(SplitMethod.Shares, weights.Select(w => new ParticipantDto(w.Key, w.Value)).ToArray()), null, PlanId: budget);
        if (ExpenseValidator.Validate(body, group.Members.Where(m => m.FormerUserId == null).Select(m => m.Id).ToHashSet())
            is not ExpenseValidation.Valid valid) throw new PlanProblem("Check the participants and positive share weights.");
        var expense = ExpenseEndpoints.NewExpense(group.Id, body, valid.Shares, caller.User.Id, clock.NowMicros());
        // On the entity as well, so the tag holds however the factory reads a body's.
        expense.PlanId = budget;
        db.Expenses.Add(expense);
        audit.Record(caller.User.Id, group.Id, ExpenseEndpoints.EntityType, expense.Id, AuditActions.Created, null, expense.ToDto());
        outbox.ExpenseChanged(group.Id, expense.Id, ExpenseChanged.Types.Change.Created);
        await notifier.ExpenseAddedAsync(expense, caller.User.Id, ct);
        return expense.Id;
    }

    private async Task LinkAsync(Group group, PlanEntry entry, PlanCommand cmd, CancellationToken ct)
    {
        var source = await db.Expenses.SingleOrDefaultAsync(e => e.GroupId == group.Id && e.Id == cmd.SourceId &&
            e.DeletedAt == null, ct) ?? throw new PlanProblem("Choose an existing group purchase.");
        Require(source.AmountMinor == entry.AmountMinor && source.Currency.Trim() == group.BaseCurrency.Trim() &&
            source.Payers.Any(p => p.MemberId == entry.ActorId) &&
            !await db.PlanEntries.AnyAsync(e => e.ExpenseId == source.Id && !e.Reversed, ct),
            "Link an unallocated purchase you paid, for the same full amount and currency.");
        if (entry.Action == "spend")
            Require(source.Shares.All(s => s.MemberId == entry.ActorId || s.AmountMinor == 0) && source.Payers.Count == 1,
                "Held funds cannot also create member debts. Choose a purchase with no reimbursement.");
        source.Version++;
        entry.ExpenseId = source.Id;
        entry.Date = source.OccurredOn;
    }

    private async Task ReverseAsync(Group group, PlanRecord item, List<PlanEntry> entries, PlanEntry reversal,
        CallerContext caller, PlanCommand cmd, CancellationToken ct)
    {
        var original = entries.SingleOrDefault(e => e.Id == cmd.SourceId && e.AmountMinor > 0 && e.ActorId == caller.Member.Id)
            ?? throw new PlanProblem("Only the recorder can reverse an active payment.");
        // Nothing done for or with a former member is undone: a refund to them, or a payment whose expense names them.
        // The recorder is the caller, so still a member; removal runs under this same group lock.
        var former = FormerMemberGuard.Former(group.Members);
        if (original is { Action: "refund", MemberId: { } beneficiary } && former.ContainsKey(beneficiary))
            throw new PlanProblem(FormerMemberGuard.RefundReverse([beneficiary], former), FormerMemberGuard.Code);
        var paid = original is { Action: "pay", ExpenseId: { } paidId }
            ? await db.Expenses.SingleAsync(e => e.Id == paidId && e.GroupId == group.Id, ct)
            : null;
        if (paid is not null && FormerMemberGuard.In(paid, former) is { Count: > 0 } leavers)
            throw new PlanProblem(FormerMemberGuard.PlanPaymentReverse(leavers, former), FormerMemberGuard.Code);
        original.Reversed = true;
        reversal.ReversesId = original.Id;
        if (item.Kind == "goal")
            Require(HeldBy(entries, original.ActorId) >= 0 && entries.Select(e => e.ActorId).Distinct().Sum(m => HeldBy(entries, m)) <= item.AmountMinor,
                "Reverse dependent transactions first.");
        if (item.Kind == "collection")
        {
            var net = entries.Where(e => !e.Reversed).Sum(e => e.Action == "deposit" ? e.AmountMinor : e.Action == "refund" ? -e.AmountMinor : 0);
            Require(net <= Cap(item) && Credited(entries, original.ActorId) >= 0 &&
                net >= entries.Where(e => e.Action == "spend" && !e.Reversed).Sum(e => e.AmountMinor), "Reverse dependent transactions first.");
        }
        if (paid is not { } expense) return;
        Require(!await db.Settlements.AnyAsync(s => s.GroupId == group.Id && s.DeletedAt == null &&
            s.Covers.Any(c => c.ExpenseId == expense.Id), ct), "This payment has reimbursements. Resolve them first.");
        var before = expense.ToDto();
        expense.Version++;
        expense.DeletedAt = clock.NowMicros();
        audit.Record(caller.User.Id, group.Id, ExpenseEndpoints.EntityType, expense.Id, AuditActions.Deleted, before, null);
        outbox.ExpenseChanged(group.Id, expense.Id, ExpenseChanged.Types.Change.Deleted);
    }
}
