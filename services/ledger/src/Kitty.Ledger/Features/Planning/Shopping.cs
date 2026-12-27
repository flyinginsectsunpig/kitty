using Kitty.Ledger.Data.Entities;
using Kitty.Ledger.Features.Groups;

namespace Kitty.Ledger.Features.Planning;

/// <summary>
/// Finishing a shop, on the locked board: one ordinary expense for the confirmed total, the ticked items taken off the list,
/// and for a pot one normal spend of that same expense, so it counts once and owes nobody. Everything is checked before
/// anything changes, so a refused shop leaves the list, the money and the activity as they were.
/// </summary>
public sealed partial class PlanWriter
{
    private async Task CheckoutAsync(Group group, PlanBoard board, CallerContext caller, PlanCommand cmd, PlanRecord list,
        PlanEntry entry, CancellationToken ct)
    {
        var shop = cmd.Checkout ?? throw new PlanProblem("A list holds no money.");
        var me = caller.Member.Id;
        // The receipt total the shopper confirmed, in the group's currency; the items' estimates are never added up.
        Positive(cmd.AmountMinor);
        // Exactly what is ticked now, each once: anything else means the shopper saw another list.
        var ticked = board.ListItems.Where(i => i.PlanId == list.Id && i.Ticked).ToList();
        Require(ticked.Count > 0 && shop.Ticked.Length == ticked.Count && shop.Ticked.ToHashSet().SetEquals(ticked.Select(i => i.Id)),
            "Send every ticked item on this list once, with at least one ticked.");
        var weights = cmd.Weights is { Count: > 0 } ? cmd.Weights : null;
        switch (shop.Mode)
        {
            case CheckoutMode.Split:
                Require(weights is not null && weights.Values.All(w => w > 0) && shop.PotId is null,
                    "Split a shop by positive weights, with no pot.");
                break;
            case CheckoutMode.Household:
                Require(group.Kind == GroupKinds.Household && weights is null && shop.PotId is null,
                    "Only a household records a shop as the shopper's own, with no split or pot.");
                break;
            case CheckoutMode.Pot:
                Require(weights is null && shop.PotId is not null, "Pay a shop from one pot, with no split.");
                break;
            default: throw new PlanProblem("Choose how the shop is paid: split, household or pot.");
        }
        var pot = shop.PotId is { } potId
            ? (board.Items.SingleOrDefault(i => i.Id == potId && i.Kind is "collection" or "goal" && !i.Cancelled)
               ?? throw new PlanProblem("Choose an open pot in this group."))
            : null;
        if (pot is not null)
        {
            var entries = board.Events.Where(e => e.ItemId == pot.Id && !e.Reversed).ToList();
            // The rule of any spend: a collection's holder up to what it holds, a saver up to what they put in.
            Require(pot.Kind == "collection" ? pot.HolderId == me && cmd.AmountMinor <= PlanningEndpoints.Amounts(pot, entries).Used
                : cmd.AmountMinor <= HeldBy(entries, me), "Only the pot's holder can pay from it, up to what it holds.");
        }
        var budget = shop.BudgetId is { } budgetId
            ? (board.Items.SingleOrDefault(i => i.Id == budgetId && i.Kind == "budget" && !i.Cancelled)
               ?? throw new PlanProblem("Choose an open budget in this group."))
            : null;
        // A monthly budget takes the shops of every month it recurs in; an until budget those from its first month to its
        // end, inclusive.
        Require(budget is null || (budget.BudgetPeriod == BudgetPeriods.Until
                ? budget.DueOn <= entry.Date && entry.Date <= budget.BudgetEndsOn
                : PlanningEndpoints.Covers(budget, board.Items, board.Events, entry.Date)),
            "Choose a budget that covers the date of the shop.");

        // One ordinary expense: split as confirmed, or the shopper's alone, which owes nobody. A budget gives it its category.
        var expense = await NewExpenseAsync(group, list.Title, budget?.Category ?? list.Category, budget?.Id, caller, entry.Date,
            cmd.AmountMinor, weights, ct);
        entry.AmountMinor = cmd.AmountMinor;
        if (pot is null) entry.ExpenseId = expense;
        else
            // The pot's own spend is the expense's one link; a linked spend is no outflow, so budgets count it once.
            db.PlanEntries.Add(new PlanEntry
            {
                Id = Guid.NewGuid(), GroupId = group.Id, Sequence = ++board.Version, ItemId = pot.Id, Action = "spend", ActorId = me,
                AmountMinor = cmd.AmountMinor, Date = entry.Date, ExpenseId = expense, Note = entry.Note
            });
        // Only the ticked items leave; the rest keep their places, so the list stays in order.
        foreach (var item in ticked)
        {
            db.PlanListItems.Remove(item);
            board.ListItems.Remove(item);
        }
    }
}
